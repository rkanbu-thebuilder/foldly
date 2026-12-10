"""End-to-end tests: every tool is run through the HTTP API on real files and its output is verified."""
import io
import os
import tempfile
import zipfile

os.environ.setdefault("FOLDLY_STORAGE", tempfile.mkdtemp(prefix="foldly_test_"))

import numpy as np
import pymupdf
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFont

from app.core import TOOLS, find_libreoffice
from app.main import OUTPUTS, app

client = TestClient(app)
SECRET = "Contact jane.doe@example.com or call +91 98765 43210 today."


# ----------------------------------------------------------------------------- fixtures


def make_text_pdf(pages=5, rotate_second=False) -> bytes:
    doc = pymupdf.open()
    for i in range(pages):
        p = doc.new_page()
        p.insert_text((72, 80), f"Page {i + 1} heading", fontsize=20)
        p.insert_text((72, 120), f"The quick brown fox jumps over the lazy dog number {i + 1}.", fontsize=11)
        if i == 0:
            p.insert_text((72, 150), SECRET, fontsize=11)
            # a ruled table
            x0, y0, cw, rh = 72, 200, 120, 22
            data = [["Item", "Qty", "Price"], ["Apple", "3", "1,200.50"], ["Banana", "12", "80"], ["Cherry", "7", "45.5%"]]
            for r, row in enumerate(data):
                for c, val in enumerate(row):
                    rect = pymupdf.Rect(x0 + c * cw, y0 + r * rh, x0 + (c + 1) * cw, y0 + (r + 1) * rh)
                    p.draw_rect(rect, color=(0, 0, 0), width=0.7)
                    p.insert_text((rect.x0 + 4, rect.y1 - 6), val, fontsize=10)
        if i == 1 and rotate_second:
            p.set_rotation(90)
    doc.set_metadata({"title": "Secret Report", "author": "Agent Smith"})
    return doc.tobytes()


def make_photo(w=3000, h=2000, seed=1) -> bytes:
    rng = np.random.default_rng(seed)
    base = np.linspace(0, 255, w, dtype=np.uint8)[None, :, None].repeat(h, 0).repeat(3, 2)
    noise = rng.integers(0, 40, (h, w, 3), dtype=np.uint8)
    im = Image.fromarray(base // 2 + noise)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=95)
    return buf.getvalue()


def make_image_pdf() -> bytes:
    doc = pymupdf.open()
    for s in range(2):
        p = doc.new_page()
        p.insert_image(pymupdf.Rect(36, 36, 559, 400), stream=make_photo(seed=s))
        p.insert_text((40, 450), "Photo page", fontsize=14)
    return doc.tobytes()


def make_scanned_pdf() -> bytes:
    im = Image.new("RGB", (1700, 2200), "white")
    d = ImageDraw.Draw(im)
    try:
        font = ImageFont.truetype("arial.ttf", 64)
    except OSError:
        font = ImageFont.load_default(size=64)
    d.text((150, 200), "INVOICE NUMBER 4821", fill="black", font=font)
    d.text((150, 360), "Total amount due 950", fill="black", font=font)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    doc = pymupdf.open()
    p = doc.new_page(width=612, height=792)
    p.insert_image(p.rect, stream=buf.getvalue())
    return doc.tobytes()


def make_form_pdf() -> bytes:
    doc = pymupdf.open()
    p = doc.new_page()
    w = pymupdf.Widget()
    w.field_name, w.field_type, w.rect = "full_name", pymupdf.PDF_WIDGET_TYPE_TEXT, pymupdf.Rect(72, 72, 300, 92)
    p.add_widget(w)
    c = pymupdf.Widget()
    c.field_name, c.field_type, c.rect = "agree", pymupdf.PDF_WIDGET_TYPE_CHECKBOX, pymupdf.Rect(72, 110, 86, 124)
    p.add_widget(c)
    return doc.tobytes()


def png_bytes(color=(20, 40, 200, 255), size=(400, 120)) -> bytes:
    im = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(im).ellipse((10, 10, size[0] - 10, size[1] - 10), fill=color)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def upload(data: bytes, name: str) -> dict:
    r = client.post("/api/files", files={"file": (name, data)})
    assert r.status_code == 200, r.text
    return r.json()


def run(tool_id, file_ids, ok=True, **options):
    r = client.post(f"/api/tools/{tool_id}/run", json={"files": file_ids, "options": options})
    if ok:
        assert r.status_code == 200, r.text
    return r


def fetch(url: str) -> bytes:
    r = client.get(url)
    assert r.status_code == 200
    return r.content


def out_pdf(res) -> pymupdf.Document:
    return pymupdf.open("pdf", fetch(res.json()["files"][0]["url"]))


@pytest.fixture(scope="module")
def text_pdf():
    return upload(make_text_pdf(), "report.pdf")["id"]


# ----------------------------------------------------------------------------- API basics


def test_health_and_tool_list():
    assert client.get("/api/health").json()["ok"]
    data = client.get("/api/tools").json()
    ids = {t["id"] for t in data["tools"]}
    assert {"merge", "compress", "pdf-to-word", "ocr", "redact"} <= ids
    assert all(t["category"] in {c["id"] for c in data["categories"]} for t in data["tools"])


def test_upload_inspect(text_pdf):
    info = upload(make_text_pdf(), "x.pdf")
    assert info["pages"] == 5 and info["has_text"] and info["metadata"]["title"] == "Secret Report"
    assert client.get(f"/api/files/{info['id']}/pages/1?width=120").headers["content-type"] == "image/png"


def test_friendly_errors(text_pdf):
    r = run("delete-pages", [text_pdf], ok=False, pages="9")
    assert r.status_code == 422 and "does not exist" in r.json()["error"]
    bad = upload(b"not a pdf at all", "bad.pdf")["id"]
    r = run("rotate", [bad], ok=False)
    assert r.status_code == 422 and "error" in r.json()


# ----------------------------------------------------------------------------- organize


def test_merge():
    a = upload(make_text_pdf(2), "a.pdf")["id"]
    b = upload(make_text_pdf(3), "b.pdf")["id"]
    img = upload(make_photo(400, 300), "c.jpg")["id"]
    doc = out_pdf(run("merge", [a, b, img]))
    assert doc.page_count == 6
    assert [t[1] for t in doc.get_toc() if t[0] == 1] == ["a", "b", "c"]


def test_split_modes(text_pdf):
    res = run("split", [text_pdf], mode="ranges", ranges="1-2, 3, 4-5").json()
    assert len(res["files"]) == 3 and res["download"].endswith(".zip")
    z = zipfile.ZipFile(io.BytesIO(fetch(res["download"])))
    assert len(z.namelist()) == 3
    assert len(run("split", [text_pdf], mode="each").json()["files"]) == 5
    assert len(run("split", [text_pdf], mode="every", every=2).json()["files"]) == 3


def test_rotate_delete_extract_organize(text_pdf):
    assert [p.rotation for p in out_pdf(run("rotate", [text_pdf], angle=90, pages="1,3"))] == [90, 0, 90, 0, 0]
    assert out_pdf(run("delete-pages", [text_pdf], pages="2-3")).page_count == 3
    d = out_pdf(run("extract-pages", [text_pdf], pages="5,1"))
    assert d.page_count == 2 and "Page 5" in d[0].get_text()
    d = out_pdf(run("organize", [text_pdf], order=[5, 4, 3, 2, 1], rotations={"1": 180}))
    assert "Page 5" in d[0].get_text() and d[4].rotation == 180
    assert run("delete-pages", [text_pdf], ok=False, pages="all").status_code == 422


def test_insert_blank_and_nup(text_pdf):
    d = out_pdf(run("insert-blank", [text_pdf], position="after", page=2, count=2))
    assert d.page_count == 7 and not d[2].get_text().strip()
    d = out_pdf(run("n-up", [text_pdf], per_sheet=4))
    assert d.page_count == 2 and "Page 4" in d[0].get_text()


# ----------------------------------------------------------------------------- optimize


def test_compress_really_shrinks():
    fid = upload(make_image_pdf(), "photos.pdf")
    res = run("compress", [fid["id"]], level="recommended").json()
    assert res["summary"]["after_bytes"] < res["summary"]["before_bytes"] * 0.6, res["summary"]
    doc = pymupdf.open("pdf", fetch(res["files"][0]["url"]))
    assert doc.page_count == 2 and "Photo page" in doc[0].get_text()


def test_repair_grayscale_flatten(text_pdf):
    good = make_text_pdf(3)
    broken = good.replace(b"startxref", b"startxrXX")  # damage the xref pointer
    fid = upload(broken, "broken.pdf")["id"]
    assert out_pdf(run("repair", [fid])).page_count == 3
    g = out_pdf(run("grayscale", [upload(make_image_pdf(), "c.pdf")["id"]]))
    pix = g[0].get_pixmap(dpi=30)
    s = pix.samples
    assert all(s[i] == s[i + 1] == s[i + 2] for i in range(0, len(s), 3 * 97))
    form = upload(make_form_pdf(), "form.pdf")["id"]
    assert not out_pdf(run("flatten", [form])).is_form_pdf


# ----------------------------------------------------------------------------- edit


def test_watermark_text_image(text_pdf):
    d = out_pdf(run("watermark", [text_pdf], kind="text", text="DRAFT", layout="tiled", opacity=30))
    assert "DRAFT" in d[0].get_text() and "DRAFT" in d[4].get_text()
    d = out_pdf(run("watermark", [text_pdf], kind="image", image="data:image/png;base64," + __import__("base64").b64encode(png_bytes()).decode()))
    assert len(d[0].get_images()) + len(d[0].get_xobjects()) > 0


def test_page_numbers_on_rotated_page():
    fid = upload(make_text_pdf(3, rotate_second=True), "r.pdf")["id"]
    d = out_pdf(run("page-numbers", [fid], format="Page {n} of {total}", position="bottom-center"))
    assert "Page 2 of 3" in d[1].get_text()
    # on the rotated page the label must be at the visual bottom
    pix = d[1].get_pixmap(dpi=40)
    im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples).convert("L")
    bottom_center = im.crop((int(pix.width * 0.35), int(pix.height * 0.88), int(pix.width * 0.65), pix.height))
    assert min(bottom_center.getdata()) < 120


def test_add_text_and_sign(text_pdf):
    d = out_pdf(run("add-text", [text_pdf], items=[{"page": 2, "x": 0.1, "y": 0.5, "text": "Approved by Rk", "size": 14}]))
    assert "Approved by Rk" in d[1].get_text()
    sig = "data:image/png;base64," + __import__("base64").b64encode(png_bytes((0, 0, 0, 255))).decode()
    d = out_pdf(run("sign", [text_pdf], signature=sig, items=[{"page": 1, "x": 0.6, "y": 0.8, "w": 0.25}], date=True))
    pix = d[0].get_pixmap(dpi=40)
    im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    region = im.crop((int(pix.width * 0.62), int(pix.height * 0.81), int(pix.width * 0.83), int(pix.height * 0.86)))
    assert min(region.convert("L").getdata()) < 60  # signature ink present at the placed spot


def test_crop(text_pdf):
    d = out_pdf(run("crop", [text_pdf], mode="auto"))
    assert d[0].rect.width < 595 * 0.95
    d = out_pdf(run("crop", [text_pdf], mode="manual", top=20, bottom=20, left=10, right=10))
    assert abs(d[0].rect.width - (595 - 20 * 72 / 25.4)) < 1


def test_fill_form_and_metadata(text_pdf):
    info = upload(make_form_pdf(), "form.pdf")
    assert {f["name"] for f in info["fields"]} == {"full_name", "agree"}
    d = out_pdf(run("fill-form", [info["id"]], fields={"full_name": "Rk Anbu", "agree": True}))
    vals = {w.field_name: w.field_value for w in d[0].widgets()}
    assert vals["full_name"] == "Rk Anbu" and vals["agree"] not in ("Off", False, "")
    d = out_pdf(run("metadata", [text_pdf], title="New Title", author="Me"))
    assert d.metadata["title"] == "New Title" and d.metadata["author"] == "Me"


# ----------------------------------------------------------------------------- security


def test_protect_unlock(text_pdf):
    res = run("protect", [text_pdf], user_password="s3cret!", allow_copy=False).json()
    data = fetch(res["files"][0]["url"])
    d = pymupdf.open("pdf", data)
    assert d.needs_pass and not d.authenticate("wrong") and d.authenticate("s3cret!")
    locked = upload(data, "locked.pdf")
    assert locked["needs_password"]
    assert run("unlock", [locked["id"]], ok=False, password="nope").status_code == 422
    u = out_pdf(run("unlock", [locked["id"]], password="s3cret!"))
    assert not u.needs_pass and u.page_count == 5


def test_redaction_really_removes_text(text_pdf):
    d = out_pdf(run("redact", [text_pdf], terms="lazy dog", presets=["email", "phone"]))
    full = "".join(p.get_text() for p in d)
    assert "jane.doe@example.com" not in full and "98765" not in full and "lazy dog" not in full
    assert "quick brown fox" in full  # unrelated text survives
    assert not d.metadata.get("author")
    d = out_pdf(run("redact", [text_pdf], areas=[{"page": 1, "x": 0, "y": 0, "w": 1, "h": 0.15}]))
    assert "Page 1 heading" not in d[0].get_text()


def test_sanitize(text_pdf):
    d = out_pdf(run("sanitize", [text_pdf]))
    assert not d.metadata.get("title") and not d.metadata.get("author")


# ----------------------------------------------------------------------------- convert


def test_pdf_to_word(text_pdf):
    import docx

    res = run("pdf-to-word", [text_pdf]).json()
    d = docx.Document(io.BytesIO(fetch(res["files"][0]["url"])))
    text = "\n".join(p.text for p in d.paragraphs) + "".join(c.text for t in d.tables for r in t.rows for c in r.cells)
    assert "quick brown fox" in text and "Banana" in text


def test_pdf_to_excel_finds_table_and_numbers(text_pdf):
    import openpyxl

    res = run("pdf-to-excel", [text_pdf], pages="1").json()
    wb = openpyxl.load_workbook(io.BytesIO(fetch(res["files"][0]["url"])))
    values = [c.value for ws in wb for row in ws.iter_rows() for c in row]
    assert "Banana" in values and 1200.5 in values and 12 in values


def test_pdf_to_ppt(text_pdf):
    from pptx import Presentation

    prs = Presentation(io.BytesIO(fetch(run("pdf-to-ppt", [text_pdf]).json()["files"][0]["url"])))
    assert len(prs.slides) == 5 and "Page 1" in prs.slides[0].notes_slide.notes_text_frame.text


def test_pdf_to_image(text_pdf):
    res = run("pdf-to-image", [text_pdf], format="png", dpi=72, pages="1-2").json()
    assert len(res["files"]) == 2
    im = Image.open(io.BytesIO(fetch(res["files"][0]["url"])))
    assert im.size == (595, 842)
    photos = upload(make_image_pdf(), "p.pdf")["id"]
    assert len(run("pdf-to-image", [photos], mode="embedded").json()["files"]) == 2


def test_image_to_pdf():
    ids = [upload(make_photo(800, 600, s), f"img{s}.jpg")["id"] for s in range(3)]
    ids.append(upload(png_bytes(), "logo.png")["id"])
    d = out_pdf(run("image-to-pdf", ids, page_size="a4"))
    assert d.page_count == 4 and d[0].rect.width > d[0].rect.height  # landscape photo -> landscape page


def test_pdf_to_text(text_pdf):
    res = run("pdf-to-text", [text_pdf]).json()
    txt = fetch(res["files"][0]["url"]).decode("utf-8")
    assert "===== Page 3 =====" in txt and "quick brown fox" in txt


def test_html_to_pdf():
    d = out_pdf(run("html-to-pdf", [], ok=True, html="<h1>Hello Foldly</h1><p>" + "Lorem ipsum. " * 800 + "</p>"))
    assert d.page_count >= 2 and "Hello Foldly" in d[0].get_text()


@pytest.mark.skipif(not find_libreoffice(), reason="LibreOffice not installed")
def test_word_to_pdf():
    import docx

    doc = docx.Document()
    doc.add_heading("Quarterly plan", 1)
    doc.add_paragraph("Hello from Word")
    buf = io.BytesIO()
    doc.save(buf)
    fid = upload(buf.getvalue(), "plan.docx")["id"]
    assert "Hello from Word" in out_pdf(run("word-to-pdf", [fid]))[0].get_text()


# ----------------------------------------------------------------------------- advanced


def test_ocr_makes_scans_searchable():
    fid = upload(make_scanned_pdf(), "scan.pdf")
    assert not fid["has_text"]
    d = out_pdf(run("ocr", [fid["id"]]))
    text = d[0].get_text().upper()
    assert "INVOICE" in text and "4821" in text
    assert d[0].search_for("Total amount")


def test_scanned_pdf_to_word_uses_ocr():
    import docx

    fid = upload(make_scanned_pdf(), "scan.pdf")["id"]
    res = run("pdf-to-word", [fid]).json()
    d = docx.Document(io.BytesIO(fetch(res["files"][0]["url"])))
    assert "INVOICE" in " ".join(p.text for p in d.paragraphs).upper()


def test_compare():
    a = pymupdf.open()
    a.new_page().insert_text((72, 72), "The price is 100 dollars and delivery is Monday")
    b = pymupdf.open()
    b.new_page().insert_text((72, 72), "The price is 120 dollars and delivery is Friday")
    ia, ib = upload(a.tobytes(), "v1.pdf")["id"], upload(b.tobytes(), "v2.pdf")["id"]
    res = run("compare", [ia, ib]).json()
    assert res["summary"]["removed"] == 2 and res["summary"]["added"] == 2
    res = run("compare", [ia, ib], mode="visual").json()
    assert res["summary"]["changed_pages"] == 1


def test_every_tool_has_a_test():
    import inspect, re as _re

    src = inspect.getsource(inspect.getmodule(test_every_tool_has_a_test))
    tested = set(_re.findall(r'run\("([a-z0-9-]+)"', src))
    skipped = {"excel-to-pdf", "ppt-to-pdf"}  # same code path as word-to-pdf
    assert set(TOOLS) - tested - skipped - {"word-to-pdf"} == set()


# ----------------------------------------------------------------------------- optional engines


@pytest.mark.skipif(not find_libreoffice(), reason="LibreOffice not installed")
def test_excel_and_ppt_to_pdf():
    import openpyxl
    from pptx import Presentation

    wb = openpyxl.Workbook()
    wb.active.append(["Region", "Sales"])
    wb.active.append(["Chennai", 4200])
    buf = io.BytesIO()
    wb.save(buf)
    t = out_pdf(run("excel-to-pdf", [upload(buf.getvalue(), "sales.xlsx")["id"]]))[0].get_text()
    assert "Chennai" in t and "4200" in t
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[1])
    s.shapes.title.text = "Launch plan"
    buf = io.BytesIO()
    prs.save(buf)
    assert "Launch plan" in out_pdf(run("ppt-to-pdf", [upload(buf.getvalue(), "deck.pptx")["id"]]))[0].get_text()


def _tamil_ready():
    from app.core import tesseract_languages

    return bool(find_libreoffice()) and "tam" in tesseract_languages()


@pytest.mark.skipif(not _tamil_ready(), reason="needs LibreOffice + Tesseract Tamil pack")
def test_tamil_ocr():
    import docx

    d = docx.Document()
    for line in ["வணக்கம் உலகம்", "தமிழ் மொழி அழகானது", "Invoice 4821"]:
        r = d.add_paragraph().add_run(line)
        r.font.size = docx.shared.Pt(28)
        r.font.name = "Nirmala UI"
    buf = io.BytesIO()
    d.save(buf)
    vector = out_pdf(run("word-to-pdf", [upload(buf.getvalue(), "tamil.docx")["id"]]))
    # turn it into a "scan": image only, no text layer
    scan = pymupdf.open()
    p = scan.new_page(width=vector[0].rect.width, height=vector[0].rect.height)
    p.insert_image(p.rect, stream=vector[0].get_pixmap(dpi=200).tobytes("png"))
    fid = upload(scan.tobytes(), "tamil_scan.pdf")
    assert not fid["has_text"]
    text = out_pdf(run("ocr", [fid["id"]], language="eng+tam"))[0].get_text()
    assert "வணக்கம்" in text and "தமிழ்" in text and "4821" in text
