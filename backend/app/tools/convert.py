import io
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pymupdf
from PIL import Image, ImageOps

from ..core import Option, ToolError, as_bool, ch, find_libreoffice, open_pdf, parse_pages, save_pdf, stem, tool
from .organize import PAPER, PAPER_CHOICES

IMAGE_EXT = [".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp", ".gif"]


# ----------------------------------------------------------------------------- PDF -> Word


@tool(
    id="pdf-to-word", name="PDF to Word", category="convert", icon="file-text",
    description="Convert to an editable Word document that keeps the layout, tables, images and fonts.",
    keywords=["docx", "doc", "word", "editable"], output_label="DOCX",
    options=[
        Option("pages", "Pages", "pages", "all", advanced=True),
        Option("ocr", "Scanned pages", "select", "auto", advanced=True,
               choices=ch(("auto", "Recognise text automatically (OCR)"), ("off", "Keep as images"))),
    ],
)
def pdf_to_word(ctx, files, o):
    from pdf2docx import Converter

    path = files[0]
    doc = open_pdf(path, o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    has_text = any(doc[p].get_text("text").strip() for p in pages[:10])
    src = path
    if doc.needs_pass or doc.is_encrypted:
        src = ctx.out_dir / "_decrypted.pdf"
        doc.save(src)
    if not has_text and o.get("ocr", "auto") == "auto":
        # scanned document: make it searchable first so Word gets real text
        from .advanced import make_searchable

        searchable = make_searchable(doc, pages, ctx)
        src = ctx.out_dir / "_ocr.pdf"
        searchable.save(src)
        ctx.notes.append("This PDF was scanned, so text was recognised with OCR. Check names and numbers.")
        return _ocr_to_docx(ctx, searchable, list(range(searchable.page_count)))
    out = ctx.out(f"{stem(ctx.file_names[0])}.docx")
    cv = Converter(str(src))
    try:
        cv.convert(str(out), pages=pages, multi_processing=False)
    except Exception as e:
        raise ToolError(f"Conversion failed on this document's layout. Try 'PDF to Text' instead. ({type(e).__name__})")
    finally:
        cv.close()
    ctx.summary.update(pages=len(pages))


def _ocr_to_docx(ctx, doc, pages):
    import docx
    from docx.shared import Pt

    d = docx.Document()
    for i, p in enumerate(pages):
        blocks = doc[p].get_text("blocks", sort=True)
        for b in blocks:
            text = re.sub(r"\s*\n\s*", " ", b[4]).strip()
            if text:
                para = d.add_paragraph(text)
                para.paragraph_format.space_after = Pt(6)
        if i < len(pages) - 1:
            d.add_page_break()
    d.save(ctx.out(f"{stem(ctx.file_names[0])}.docx"))
    ctx.summary.update(pages=len(pages))


# ----------------------------------------------------------------------------- PDF -> Excel

_NUM = re.compile(r"^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$")


def _cell_value(v):
    if v is None:
        return None
    s = str(v).strip()
    if not s:
        return None
    neg = s.startswith("(") and s.endswith(")")
    core = s.strip("()").replace("₹", "").replace("$", "").replace("€", "").strip()
    pct = core.endswith("%")
    core = core.rstrip("%").strip()
    if _NUM.match(core):
        num = float(core.replace(",", ""))
        if neg:
            num = -num
        if pct:
            return num / 100
        return int(num) if num.is_integer() and "." not in core else num
    return s


@tool(
    id="pdf-to-excel", name="PDF to Excel", category="convert", icon="sheet",
    description="Detect the tables in your PDF and turn them into a clean spreadsheet with real numbers.",
    keywords=["xlsx", "spreadsheet", "table", "csv", "extract tables"], output_label="XLSX",
    options=[
        Option("layout", "Put tables", "segmented", "sheet_per_table",
               choices=ch(("sheet_per_table", "One sheet per table"), ("sheet_per_page", "One sheet per page"), ("single", "All in one sheet"))),
        Option("detect", "Table detection", "select", "auto", advanced=True,
               choices=ch(("auto", "Automatic"), ("lines", "Tables with ruling lines"), ("text", "Tables without lines (aligned text)"))),
        Option("numbers", "Convert numbers and percentages", "boolean", True, advanced=True),
        Option("pages", "Pages", "pages", "all", advanced=True),
    ],
)
def pdf_to_excel(ctx, files, o):
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    detect = o.get("detect", "auto")
    conv = _cell_value if as_bool(o.get("numbers", True)) else (lambda v: v)
    tables = []  # (page, rows)
    for p in pages:
        page = doc[p]
        found = []
        strategies = ["lines", "text"] if detect == "auto" else [detect]
        for strat in strategies:
            try:
                tf = page.find_tables(strategy=strat)
                found = [t.extract() for t in tf.tables if t.row_count >= 2 and t.col_count >= 2]
            except Exception:
                found = []
            if found:
                break
        for rows in found:
            tables.append((p, rows))
    if not tables:
        if not any(doc[p].get_text().strip() for p in pages):
            raise ToolError("This PDF looks scanned (no selectable text). Run OCR PDF first, then convert to Excel.")
        # no table structure: export text lines as rows (split on 2+ spaces)
        for p in pages:
            rows = [re.split(r"\s{2,}|\t", line.strip()) for line in doc[p].get_text("text", sort=True).splitlines() if line.strip()]
            if rows:
                tables.append((p, rows))
        ctx.notes.append("No table grid was detected, so text lines were exported row by row.")

    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    header_font = Font(bold=True)
    header_fill = PatternFill("solid", fgColor="EEF2F7")
    layout = o.get("layout", "sheet_per_table")
    sheets: dict = {}
    for ti, (p, rows) in enumerate(tables, 1):
        if layout == "single":
            key, title = "all", "Tables"
        elif layout == "sheet_per_page":
            key, title = p, f"Page {p + 1}"
        else:
            key, title = ti, f"Table {ti} (p{p + 1})"
        if key not in sheets:
            sheets[key] = [wb.create_sheet(title[:31]), 1]
        ws, r0 = sheets[key]
        for ri, row in enumerate(rows):
            for ci, val in enumerate(row, 1):
                v = conv(re.sub(r"\s*\n\s*", " ", val) if isinstance(val, str) else val)
                c = ws.cell(row=r0 + ri, column=ci, value=v)
                if isinstance(v, float) and isinstance(val, str) and val.strip().endswith("%"):
                    c.number_format = "0.00%"
                elif isinstance(v, (int, float)):
                    c.number_format = "#,##0.##" if isinstance(v, float) else "#,##0"
                if ri == 0:
                    c.font, c.fill = header_font, header_fill
                c.alignment = Alignment(vertical="top", wrap_text=isinstance(v, str) and len(v) > 40)
        sheets[key][1] = r0 + len(rows) + 2
    for ws, _ in sheets.values():
        for col in ws.columns:
            width = max((len(str(c.value)) for c in col if c.value is not None), default=8)
            ws.column_dimensions[get_column_letter(col[0].column)].width = min(60, max(8, width + 2))
        ws.freeze_panes = "A2"
    wb.save(ctx.out(f"{stem(ctx.file_names[0])}.xlsx"))
    ctx.summary.update(tables=len(tables), sheets=len(sheets))


# ----------------------------------------------------------------------------- PDF -> PowerPoint


@tool(
    id="pdf-to-ppt", name="PDF to PowerPoint", category="convert", icon="presentation",
    description="Turn each page into a pixel-perfect slide. Page text is added to the speaker notes.",
    keywords=["pptx", "slides", "presentation"], output_label="PPTX",
    options=[
        Option("quality", "Slide quality", "segmented", 200, choices=ch((150, "Standard"), (200, "High"), (300, "Print"))),
        Option("notes", "Copy page text to speaker notes", "boolean", True, advanced=True),
        Option("pages", "Pages", "pages", "all", advanced=True),
    ],
)
def pdf_to_ppt(ctx, files, o):
    from pptx import Presentation
    from pptx.util import Emu

    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    first = doc[pages[0]].rect
    prs = Presentation()
    EMU_PER_PT = 12700
    scale = min(1.0, 13.333 * 72 / max(first.width, first.height))  # keep within PowerPoint's max size
    prs.slide_width = Emu(int(first.width * EMU_PER_PT * scale * (1 if first.width >= first.height else 1)))
    prs.slide_height = Emu(int(first.height * EMU_PER_PT * scale))
    blank = prs.slide_layouts[6]
    dpi = int(o.get("quality", 200))
    for p in pages:
        page = doc[p]
        pix = page.get_pixmap(dpi=dpi)
        img = io.BytesIO(pix.tobytes("jpeg", jpg_quality=90))
        slide = prs.slides.add_slide(blank)
        sw, sh = prs.slide_width, prs.slide_height
        r = page.rect
        s = min(sw / r.width, sh / r.height)
        w, h = int(r.width * s), int(r.height * s)
        slide.shapes.add_picture(img, int((sw - w) / 2), int((sh - h) / 2), w, h)
        if as_bool(o.get("notes", True)):
            t = page.get_text("text", sort=True).strip()
            if t:
                slide.notes_slide.notes_text_frame.text = t
    prs.save(ctx.out(f"{stem(ctx.file_names[0])}.pptx"))
    ctx.summary.update(slides=len(pages))


# ----------------------------------------------------------------------------- PDF -> images


@tool(
    id="pdf-to-image", name="PDF to Image", category="convert", icon="image",
    description="Save pages as high-quality JPG, PNG or WebP images, or pull out the embedded pictures.",
    keywords=["jpg", "jpeg", "png", "webp", "export images", "extract images", "screenshot"], output_label="Images",
    options=[
        Option("mode", "Export", "segmented", "pages", choices=ch(("pages", "Pages as images"), ("embedded", "Embedded pictures"))),
        Option("format", "Format", "segmented", "jpg", choices=ch(("jpg", "JPG"), ("png", "PNG"), ("webp", "WebP")), show_if={"mode": "pages"}),
        Option("dpi", "Resolution", "segmented", 150, choices=ch((72, "Screen 72"), (150, "Standard 150"), (300, "High 300"), (600, "Print 600")),
               show_if={"mode": "pages"}),
        Option("quality", "JPG/WebP quality", "slider", 90, min=40, max=100, step=1, unit="%", advanced=True, show_if={"mode": "pages"}),
        Option("transparent", "Transparent background (PNG)", "boolean", False, advanced=True, show_if={"format": "png"}),
        Option("min_size", "Skip pictures smaller than", "number", 64, min=0, max=2000, unit="px", advanced=True, show_if={"mode": "embedded"}),
        Option("pages", "Pages", "pages", "all", advanced=True),
    ],
)
def pdf_to_image(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    base = stem(ctx.file_names[0])
    if o.get("mode") == "embedded":
        seen, n = set(), 0
        min_size = int(o.get("min_size", 64) or 0)
        for p in pages:
            for img in doc[p].get_images(full=True):
                xref = img[0]
                if xref in seen:
                    continue
                seen.add(xref)
                try:
                    info = doc.extract_image(xref)
                except Exception:
                    continue
                if not info or min(info["width"], info["height"]) < min_size:
                    continue
                ext = info["ext"]
                data = info["image"]
                if ext not in ("jpeg", "jpg", "png") or img[1]:  # odd formats or soft-masked: normalise to PNG
                    pix = pymupdf.Pixmap(doc, xref)
                    if img[1]:
                        try:
                            pix = pymupdf.Pixmap(pix, pymupdf.Pixmap(doc, img[1]))
                        except Exception:
                            pass
                    if pix.colorspace and pix.colorspace.n > 3:
                        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
                    data, ext = pix.tobytes("png"), "png"
                n += 1
                ctx.out(f"{base}_p{p + 1}_img{n}.{'jpg' if ext == 'jpeg' else ext}").write_bytes(data)
        if n == 0:
            raise ToolError("No embedded pictures were found on these pages.")
        ctx.summary.update(images=n)
        return
    fmt = o.get("format", "jpg")
    dpi = int(o.get("dpi", 150))
    q = int(o.get("quality", 90))
    width = len(str(doc.page_count))
    for p in pages:
        alpha = fmt == "png" and as_bool(o.get("transparent"))
        pix = doc[p].get_pixmap(dpi=dpi, alpha=alpha)
        out = ctx.out(f"{base}_page{str(p + 1).zfill(width)}.{fmt}")
        if fmt == "png":
            pix.save(out)
        else:
            im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            im.save(out, "JPEG" if fmt == "jpg" else "WEBP", quality=q, dpi=(dpi, dpi), optimize=True)
    ctx.summary.update(images=len(pages), dpi=dpi)


# ----------------------------------------------------------------------------- images -> PDF


@tool(
    id="image-to-pdf", name="Image to PDF", category="convert", icon="image-plus",
    description="Combine photos and scans (JPG, PNG, WebP, TIFF) into one PDF, auto-rotated and neatly fitted.",
    accept=IMAGE_EXT, min_files=1, max_files=200, ui="files",
    keywords=["jpg to pdf", "png to pdf", "photos", "scan"],
    options=[
        Option("page_size", "Page size", "segmented", "a4", choices=ch(("fit", "Same as image"), ("a4", "A4"), ("letter", "Letter"))),
        Option("orientation", "Orientation", "segmented", "auto", choices=ch(("auto", "Auto"), ("portrait", "Portrait"), ("landscape", "Landscape")),
               show_if={"page_size": ["a4", "letter"]}),
        Option("margin", "Margin", "segmented", 20, choices=ch((0, "None"), (20, "Small"), (48, "Large")), show_if={"page_size": ["a4", "letter"]}),
        Option("compress", "Reduce size of very large photos", "boolean", True, advanced=True,
               help="Photos over ~300 dpi on the page are resized. Recommended for phone photos."),
    ],
)
def image_to_pdf(ctx, files, o):
    out = pymupdf.open()
    size = o.get("page_size", "a4")
    margin = float(o.get("margin", 20)) if size != "fit" else 0
    for path in files:
        try:
            im = Image.open(path)
            frames = []
            for i in range(getattr(im, "n_frames", 1)):
                im.seek(i)
                frames.append(ImageOps.exif_transpose(im.copy()))
        except Exception:
            raise ToolError(f'"{path.name}" is not a supported image.')
        for fr in frames:
            if fr.mode in ("RGBA", "LA", "P"):
                bg = Image.new("RGB", fr.size, "white")
                fr = fr.convert("RGBA")
                bg.paste(fr, mask=fr.getchannel("A"))
                fr = bg
            elif fr.mode not in ("RGB", "L", "1", "CMYK"):
                fr = fr.convert("RGB")
            iw, ih = fr.size
            if size == "fit":
                dpi = (fr.info.get("dpi") or (96, 96))[0] or 96
                W, H = iw * 72 / dpi, ih * 72 / dpi
            else:
                paper = PAPER[size]
                orient = o.get("orientation", "auto")
                land = (iw > ih) if orient == "auto" else orient == "landscape"
                W, H = (paper.height, paper.width) if land else (paper.width, paper.height)
            page = out.new_page(width=W, height=H)
            box = pymupdf.Rect(margin, margin, W - margin, H - margin)
            s = min(box.width / iw, box.height / ih)
            w, h = iw * s, ih * s
            target = pymupdf.Rect(box.x0 + (box.width - w) / 2, box.y0 + (box.height - h) / 2, 0, 0)
            target.x1, target.y1 = target.x0 + w, target.y0 + h
            if as_bool(o.get("compress", True)):
                max_px = (w / 72 * 300, h / 72 * 300)
                if iw > max_px[0] * 1.1:
                    fr = fr.resize((int(max_px[0]), int(max_px[1])), Image.LANCZOS)
            buf = io.BytesIO()
            if fr.mode == "1":
                fr.save(buf, "PNG")
            else:
                fr.save(buf, "JPEG", quality=90, optimize=True)
            page.insert_image(target, stream=buf.getvalue())
    name = f"{stem(ctx.file_names[0])}.pdf" if len(files) == 1 else "images.pdf"
    save_pdf(out, ctx.out(name), garbage=4)
    ctx.summary.update(pages=out.page_count)


# ----------------------------------------------------------------------------- PDF -> text


@tool(
    id="pdf-to-text", name="PDF to Text", category="convert", icon="file-type",
    description="Extract all the text in natural reading order as a plain .txt file.",
    keywords=["txt", "extract text", "copy text"], output_label="TXT",
    options=[
        Option("layout", "Keep the visual layout (columns, spacing)", "boolean", False),
        Option("separators", "Mark page breaks", "boolean", True, advanced=True),
        Option("pages", "Pages", "pages", "all", advanced=True),
    ],
)
def pdf_to_text(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    parts = []
    flags = pymupdf.TEXT_PRESERVE_WHITESPACE | pymupdf.TEXT_MEDIABOX_CLIP | pymupdf.TEXT_DEHYPHENATE
    empty = 0
    for p in pages:
        page = doc[p]
        if as_bool(o.get("layout")):
            t = _layout_text(page)
        else:
            t = page.get_text("text", sort=True, flags=flags)
        if not t.strip():
            empty += 1
        if as_bool(o.get("separators", True)):
            parts.append(f"===== Page {p + 1} =====\n")
        parts.append(t.rstrip() + "\n\n")
    if empty == len(pages):
        raise ToolError("No text was found. This PDF looks scanned. Use OCR PDF to recognise the text.")
    ctx.out(f"{stem(ctx.file_names[0])}.txt").write_text("".join(parts).replace("\xa0", " "), encoding="utf-8")
    ctx.summary.update(pages=len(pages), characters=sum(len(x) for x in parts))


def _layout_text(page) -> str:
    """Approximate the visual layout with spaces (monospace-friendly)."""
    words = page.get_text("words", sort=True)
    if not words:
        return ""
    char_w = sorted((w[2] - w[0]) / max(1, len(w[4])) for w in words)[len(words) // 2] or 5
    lines: list[list] = []
    for w in sorted(words, key=lambda w: (round(w[3] / 3), w[0])):
        if lines and abs(lines[-1][0][3] - w[3]) < 3:
            lines[-1].append(w)
        else:
            lines.append([w])
    out = []
    for ln in lines:
        s = ""
        for w in sorted(ln, key=lambda w: w[0]):
            col = int(w[0] / char_w)
            s += " " * max(1 if s else 0, col - len(s)) + w[4]
        out.append(s)
    return "\n".join(out)


# ----------------------------------------------------------------------------- Office -> PDF (LibreOffice)


def _office_to_pdf(ctx, files, o):
    soffice = find_libreoffice()
    if not soffice:
        raise ToolError("Office conversion needs the free LibreOffice app on the server. Install it from libreoffice.org, then restart Foldly.")
    profile = Path(tempfile.mkdtemp(prefix="lo_"))
    try:
        for path in files:
            cmd = [soffice, f"-env:UserInstallation={profile.as_uri()}", "--headless", "--norestore", "--nolockcheck",
                   "--convert-to", "pdf", "--outdir", str(ctx.out_dir), str(path)]
            try:
                subprocess.run(cmd, capture_output=True, timeout=240, check=False)
            except subprocess.TimeoutExpired:
                raise ToolError(f'"{path.name}" took too long to convert.')
            produced = ctx.out_dir / (path.stem + ".pdf")
            if not produced.exists():
                raise ToolError(f'"{path.name}" could not be converted. Is the file damaged or password-protected?')
            final = ctx.out(f"{stem(ctx.file_names[files.index(path)])}.pdf")
            if produced != final:
                shutil.move(produced, final)
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    ctx.summary.update(files=len(files))


for _id, _name, _icon, _accept, _kw in [
    ("word-to-pdf", "Word to PDF", "file-text", [".docx", ".doc", ".odt", ".rtf", ".txt"], ["docx", "doc"]),
    ("excel-to-pdf", "Excel to PDF", "sheet", [".xlsx", ".xls", ".ods", ".csv"], ["xlsx", "xls", "spreadsheet"]),
    ("ppt-to-pdf", "PowerPoint to PDF", "presentation", [".pptx", ".ppt", ".odp"], ["pptx", "ppt", "slides"]),
]:
    tool(id=_id, name=_name, category="convert", icon=_icon, accept=_accept, max_files=20, ui="files",
         requires="libreoffice", keywords=_kw,
         description=f"Convert {_name.split(' to ')[0]} files to a PDF that keeps its layout, fonts and pictures, with LibreOffice.")(_office_to_pdf)


# ----------------------------------------------------------------------------- HTML -> PDF


@tool(
    id="html-to-pdf", name="HTML to PDF", category="convert", icon="code",
    description="Turn an HTML file, or HTML you paste, into a clean paginated PDF.",
    accept=[".html", ".htm"], min_files=0, keywords=["web page", "html"],
    options=[
        Option("html", "Or paste HTML", "textarea", "", placeholder="<h1>Hello</h1><p>…</p>"),
        Option("paper", "Paper", "select", "a4", choices=PAPER_CHOICES),
        Option("margin", "Margin", "number", 48, min=0, max=144, unit="pt", advanced=True),
    ],
)
def html_to_pdf(ctx, files, o):
    html = o.get("html") or ""
    if files:
        raw = files[0].read_bytes()
        html = raw.decode("utf-8", errors="replace")
    if not html.strip():
        raise ToolError("Upload an HTML file or paste some HTML.")
    html = re.sub(r"(?is)<script.*?</script>", "", html)
    paper = PAPER.get(o.get("paper", "a4"), PAPER["a4"])
    m = float(o.get("margin", 48))
    where = paper + (m, m, -m, -m)
    out_path = ctx.out(f"{stem(ctx.file_names[0]) if files else 'document'}.pdf")
    story = pymupdf.Story(html=html, archive=str(files[0].parent) if files else None)
    writer = pymupdf.DocumentWriter(str(out_path))
    more, pages = True, 0
    while more:
        dev = writer.begin_page(paper)
        more, _ = story.place(where)
        story.draw(dev)
        writer.end_page()
        pages += 1
        if pages > 2000:
            break
    writer.close()
    ctx.summary.update(pages=pages)
