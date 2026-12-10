import difflib
import io
import threading
from functools import lru_cache

import pymupdf
from PIL import Image, ImageChops, ImageFilter

from ..core import Option, ToolError, as_bool, ch, find_tesseract, open_pdf, parse_pages, save_pdf, stem, tesseract_languages, tool
from .draw import font_for, place_stamp

# ----------------------------------------------------------------------------- OCR engines

_ocr_lock = threading.Lock()


@lru_cache(maxsize=1)
def _rapid():
    from rapidocr_onnxruntime import RapidOCR

    return RapidOCR()


def _tesseract_lines(exe, tessdata, pix, language, sx, sy):
    """Run the installed Tesseract 5 (LSTM) and group its word boxes into lines."""
    import csv
    import re
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory(prefix="ocr_") as tmp:
        img = f"{tmp}/page.png"
        pix.save(img)
        proc = subprocess.run([exe, img, "stdout", "-l", language, "--oem", "1", "--psm", "3", "--tessdata-dir", tessdata, "-c", "tessedit_create_tsv=1"],
                              capture_output=True, timeout=600)
    if proc.returncode != 0:
        raise ToolError(f"OCR failed for language '{language}'. Is its language pack installed?")
    groups: dict[tuple, list] = {}
    rows = csv.DictReader(io.StringIO(proc.stdout.decode("utf-8", errors="replace")), delimiter="\t", quoting=csv.QUOTE_NONE)
    for r in rows:
        if r.get("level") != "5" or not (r.get("text") or "").strip() or float(r.get("conf") or -1) < 20:
            continue
        key = (r["block_num"], r["par_num"], r["line_num"])
        groups.setdefault(key, []).append(r)
    lines = []
    for words in groups.values():
        x0 = min(int(w["left"]) for w in words)
        y0 = min(int(w["top"]) for w in words)
        x1 = max(int(w["left"]) + int(w["width"]) for w in words)
        y1 = max(int(w["top"]) + int(w["height"]) for w in words)
        text = " ".join(w["text"].strip() for w in sorted(words, key=lambda w: int(w["left"])))
        text = re.sub("‌(?=\\s|$)", "", text)  # drop trailing zero-width non-joiners Tesseract adds after Tamil viramas
        lines.append((pymupdf.Rect(x0 * sx, y0 * sy, x1 * sx, y1 * sy), text))
    return lines


def ocr_lines(page: pymupdf.Page, dpi: int, language: str) -> list[tuple[pymupdf.Rect, str]]:
    """Return recognised text lines with their rectangles in *visible* page coordinates."""
    pix = page.get_pixmap(dpi=dpi)
    sx, sy = page.rect.width / pix.width, page.rect.height / pix.height
    exe, tessdata = find_tesseract()
    lines: list[tuple[pymupdf.Rect, str]] = []
    if exe and tessdata and language != "rapid":
        return _tesseract_lines(exe, tessdata, pix, language or "eng", sx, sy)
    import numpy as np

    img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3]
    with _ocr_lock:
        result, _ = _rapid()(img)
    for box, text, score in result or []:
        if not text.strip() or float(score) < 0.5:
            continue
        xs, ys = [p[0] for p in box], [p[1] for p in box]
        lines.append((pymupdf.Rect(min(xs) * sx, min(ys) * sy, max(xs) * sx, max(ys) * sy), text.strip()))
    return lines


def add_text_layer(page: pymupdf.Page, lines) -> None:
    """Add an invisible, selectable/searchable text layer on top of a page."""
    if not lines:
        return
    layer = pymupdf.open()
    lp = layer.new_page(width=page.rect.width, height=page.rect.height)
    for rect, text in lines:
        font = font_for(text)
        fs = max(4.0, rect.height * 0.82)
        tl = font.text_length(text, fs) or 1
        tw = pymupdf.TextWriter(lp.rect)
        tw.append((rect.x0, rect.y1 - rect.height * 0.2), text, font=font, fontsize=fs)
        sx = rect.width / tl
        tw.write_text(lp, render_mode=3, morph=(pymupdf.Point(rect.x0, rect.y1), pymupdf.Matrix(sx, 1)))
    place_stamp(page, layer, page.rect)


def make_searchable(doc: pymupdf.Document, pages, ctx=None, dpi: int = 250, language: str = "eng", force: bool = False):
    from .. import settings

    todo = [p for p in pages if force or not doc[p].get_text("text").strip()]
    if len(todo) > settings.MAX_OCR_PAGES:
        raise ToolError(f"OCR is limited to {settings.MAX_OCR_PAGES} pages at a time. This file needs {len(todo)}. "
                        f"Choose a page range under Advanced options, or split the PDF first.")
    done = 0
    for p in pages:
        page = doc[p]
        if not force and page.get_text("text").strip():
            continue
        add_text_layer(page, ocr_lines(page, dpi, language))
        done += 1
    if ctx is not None:
        ctx.summary["ocr_pages"] = done
    return doc


def _ocr_language_choices():
    langs = tesseract_languages()
    if not langs:
        return ch(("auto", "Automatic (English, Chinese, numbers)"))
    names = {"eng": "English", "tam": "Tamil", "hin": "Hindi", "tel": "Telugu", "mal": "Malayalam", "kan": "Kannada",
             "ben": "Bengali", "mar": "Marathi", "fra": "French", "deu": "German", "spa": "Spanish", "ara": "Arabic",
             "chi_sim": "Chinese (Simplified)", "jpn": "Japanese", "rus": "Russian", "por": "Portuguese", "ita": "Italian"}
    choices = [{"value": l, "label": names.get(l, l)} for l in langs]
    if "eng" in langs and "tam" in langs:
        choices.insert(0, {"value": "eng+tam", "label": "English + Tamil"})
    choices.append({"value": "rapid", "label": "Fast built-in engine (English/Chinese)"})
    return choices


@tool(
    id="ocr", name="OCR PDF", category="advanced", icon="scan-text",
    description="Make scanned PDFs searchable and copyable, in English, Tamil and more.",
    keywords=["scan", "recognize", "searchable", "text recognition", "image to text"],
    options=[
        Option("language", "Document language", "select", _ocr_language_choices()[0]["value"], choices=_ocr_language_choices()),
        Option("output", "Output", "segmented", "pdf", choices=ch(("pdf", "Searchable PDF"), ("txt", "Text file"), ("both", "Both"))),
        Option("quality", "Accuracy", "segmented", 250, advanced=True, choices=ch((200, "Fast"), (250, "Balanced"), (350, "Best (small print)"))),
        Option("force", "Re-OCR pages that already have text", "boolean", False, advanced=True),
        Option("pages", "Pages", "pages", "all", advanced=True),
    ],
)
def ocr(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    lang = o.get("language") or "auto"
    make_searchable(doc, pages, ctx, int(o.get("quality", 250)), "eng" if lang == "auto" else lang, as_bool(o.get("force")))
    if ctx.summary.get("ocr_pages", 0) == 0:
        ctx.notes.append("Every page already had selectable text, so no OCR was needed. Turn on 'Re-OCR pages' to force it.")
    base = stem(ctx.file_names[0])
    if o.get("output", "pdf") in ("pdf", "both"):
        save_pdf(doc, ctx.out(f"{base}_ocr.pdf"), garbage=3)
    if o.get("output") in ("txt", "both"):
        text = "\n\n".join(f"===== Page {p + 1} =====\n" + doc[p].get_text("text", sort=True) for p in pages)
        ctx.out(f"{base}_ocr.txt").write_text(text.replace("\xa0", " "), encoding="utf-8")
    ctx.summary.update(pages=len(pages))


# ----------------------------------------------------------------------------- compare


def _words(doc):
    out = []
    for pno, page in enumerate(doc):
        for w in page.get_text("words", sort=True):
            out.append((pno, pymupdf.Rect(w[:4]), w[4]))
    return out


@tool(
    id="compare", name="Compare PDFs", category="advanced", icon="git-compare",
    description="See exactly what changed between two versions: added and removed words highlighted side by side.",
    min_files=2, max_files=2, ui="files", keywords=["diff", "difference", "versions", "changes", "redline"],
    options=[
        Option("mode", "Compare", "segmented", "text", choices=ch(("text", "Text changes"), ("visual", "Visual (drawings, scans)"))),
        Option("ignore_case", "Ignore upper/lower case", "boolean", False, advanced=True, show_if={"mode": "text"}),
        Option("sensitivity", "Visual sensitivity", "slider", 40, min=5, max=100, step=5, advanced=True, show_if={"mode": "visual"}),
    ],
)
def compare(ctx, files, o):
    a = open_pdf(files[0], (o.get("_passwords") or {}).get(ctx.file_names[0]))
    b = open_pdf(files[1], (o.get("_passwords") or {}).get(ctx.file_names[1]))
    if o.get("mode") == "visual":
        return _compare_visual(ctx, a, b, int(o.get("sensitivity", 40)))
    wa, wb = _words(a), _words(b)
    if not wa and not wb:
        raise ToolError("Neither PDF has selectable text. Use the Visual mode, or run OCR first.")
    norm = (lambda s: s.lower()) if as_bool(o.get("ignore_case")) else (lambda s: s)
    sm = difflib.SequenceMatcher(None, [norm(w[2]) for w in wa], [norm(w[2]) for w in wb], autojunk=False)
    removed = added = 0
    red, green = (0.94, 0.27, 0.27), (0.13, 0.77, 0.37)
    changed_pages = set()
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag in ("replace", "delete"):
            for pno, r, _ in wa[i1:i2]:
                a[pno].draw_rect(r, color=None, fill=red, fill_opacity=0.35, overlay=True)
                removed += 1
                changed_pages.add(("a", pno))
        if tag in ("replace", "insert"):
            for pno, r, _ in wb[j1:j2]:
                b[pno].draw_rect(r, color=None, fill=green, fill_opacity=0.35, overlay=True)
                added += 1
                changed_pages.add(("b", pno))
    _side_by_side(ctx, a, b, f"Removed words: {removed}  ·  Added words: {added}")
    ctx.summary.update(removed=removed, added=added, similarity=f"{sm.ratio() * 100:.1f}%")


def _compare_visual(ctx, a, b, sensitivity):
    n = max(a.page_count, b.page_count)
    threshold = max(4, 110 - sensitivity)
    changed = 0
    for i in range(min(a.page_count, b.page_count)):
        pa, pb = a[i], b[i]
        ia = Image.frombytes("RGB", *(lambda p: ((p.width, p.height), p.samples))(pa.get_pixmap(dpi=100))).convert("L")
        ib_pix = pb.get_pixmap(dpi=100)
        ib = Image.frombytes("RGB", (ib_pix.width, ib_pix.height), ib_pix.samples).convert("L")
        if ia.size != ib.size:
            ia = ia.resize(ib.size)
        diff = ImageChops.difference(ia, ib).point(lambda v: 255 if v > threshold else 0).filter(ImageFilter.MaxFilter(9))
        bbox = diff.getbbox()
        if not bbox:
            continue
        changed += 1
        # mark changed regions as translucent boxes on page B (coarse grid cells for readability)
        sx, sy = pb.rect.width / ib.width, pb.rect.height / ib.height
        cell = 24
        for y in range(0, diff.height, cell):
            for x in range(0, diff.width, cell):
                if diff.crop((x, y, x + cell, y + cell)).getbbox():
                    r = pymupdf.Rect(x * sx, y * sy, (x + cell) * sx, (y + cell) * sy) * pb.derotation_matrix
                    r.normalize()
                    pb.draw_rect(r, color=None, fill=(0.94, 0.27, 0.27), fill_opacity=0.25, overlay=True)
    _side_by_side(ctx, a, b, f"Pages with visual changes: {changed} of {n}")
    ctx.summary.update(changed_pages=changed, pages=n)


def _side_by_side(ctx, a, b, headline):
    out = pymupdf.open()
    gap, head = 24, 40
    for i in range(max(a.page_count, b.page_count)):
        ra = a[i].rect if i < a.page_count else None
        rb = b[i].rect if i < b.page_count else None
        w = (ra.width if ra else rb.width) + (rb.width if rb else ra.width) + gap * 3
        h = max(ra.height if ra else 0, rb.height if rb else 0) + head + gap
        page = out.new_page(width=w, height=h)
        x = gap
        for label, d, r in (("Original: " + ctx.file_names[0], a, ra), ("Changed: " + ctx.file_names[1], b, rb)):
            width = r.width if r else (ra or rb).width
            page.insert_text((x, 26), label[:80], fontsize=10, color=(0.3, 0.3, 0.3))
            if r:
                tgt = pymupdf.Rect(x, head, x + r.width, head + r.height)
                page.draw_rect(tgt, color=(0.8, 0.8, 0.8), width=0.5)
                page.show_pdf_page(tgt, d, i)
            else:
                page.insert_text((x, head + 30), "(no page)", fontsize=12, color=(0.6, 0.6, 0.6))
            x += width + gap
        if i == 0:
            page.insert_text((gap, h - 8), headline, fontsize=9, color=(0.4, 0.4, 0.4))
    save_pdf(out, ctx.out("comparison.pdf"), garbage=4)
