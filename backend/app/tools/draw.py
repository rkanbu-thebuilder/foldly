"""Drawing helpers that work in *visible* page coordinates (what the user sees), on rotated pages too."""
from __future__ import annotations

import base64
import io
import os
from functools import lru_cache
from pathlib import Path

import pymupdf
from PIL import Image

from ..core import ToolError

BASE_FONTS = {
    ("sans", False): "helv", ("sans", True): "hebo",
    ("serif", False): "tiro", ("serif", True): "tibo",
    ("mono", False): "cour", ("mono", True): "cobo",
}

_FALLBACK_FONT_FILES = [
    # Windows: Nirmala UI covers Indic scripts (Tamil, Hindi...), Segoe UI covers most Latin/Greek/Cyrillic
    r"C:\Windows\Fonts\Nirmala.ttc", r"C:\Windows\Fonts\Nirmala.ttf", r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\arialuni.ttf",
    # Linux (the Docker image installs fonts-noto-core): script-specific Noto fonts first, then broad fallbacks
    "/usr/share/fonts/truetype/noto/NotoSansTamil-Regular.ttf", "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSansMalayalam-Regular.ttf", "/usr/share/fonts/truetype/noto/NotoSansTelugu-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSansKannada-Regular.ttf", "/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
]


def _fallback_paths() -> list[Path]:
    bundled = Path(__file__).resolve().parent.parent.parent / "fonts"
    return [f for f in list(bundled.glob("*.tt[fc]")) + [Path(p) for p in _FALLBACK_FONT_FILES] if f.exists()]


@lru_cache(maxsize=32)
def _font_file(path: str) -> pymupdf.Font | None:
    try:
        return pymupdf.Font(fontfile=path)
    except Exception:
        return None


@lru_cache(maxsize=16)
def get_font(family: str = "sans", bold: bool = False, needs_unicode: bool = False) -> pymupdf.Font:
    if needs_unicode:
        for f in _fallback_paths():
            if font := _font_file(str(f)):
                return font
    return pymupdf.Font(BASE_FONTS.get((family, bold), "helv"))


def font_for(text: str, family="sans", bold=False) -> pymupdf.Font:
    """The base font if it has every character, otherwise the installed font that covers the most of the text."""
    chars = {ord(c) for c in text if not c.isspace()}
    font = get_font(family, bold)
    if all(font.has_glyph(c) for c in chars):
        return font
    best, best_n = font, sum(font.has_glyph(c) > 0 for c in chars)
    for f in _fallback_paths():
        cand = _font_file(str(f))
        if not cand:
            continue
        n = sum(cand.has_glyph(c) > 0 for c in chars)
        if n == len(chars):
            return cand
        if n > best_n:
            best, best_n = cand, n
    return best


def text_stamp(text: str, fontsize: float, color=(0, 0, 0), opacity: float = 1.0, family="sans", bold=False,
               align="left") -> pymupdf.Document:
    """A tight one-page PDF containing (multi-line) text; place it anywhere with place_stamp()."""
    lines = (text or "").split("\n")
    font = font_for(text, family, bold)
    line_h = fontsize * 1.2
    width = max((font.text_length(l, fontsize) for l in lines), default=1) + fontsize * 0.1
    height = line_h * len(lines)
    d = pymupdf.open()
    p = d.new_page(width=max(width, 1), height=max(height, 1))
    tw = pymupdf.TextWriter(p.rect, opacity=opacity, color=color)
    for i, line in enumerate(lines):
        lw = font.text_length(line, fontsize)
        x = {"left": 0, "center": (width - lw) / 2, "right": width - lw}.get(align, 0)
        tw.append((x, i * line_h + fontsize * 0.93), line, font=font, fontsize=fontsize)
    tw.write_text(p)
    return d


def decode_image(data: str | bytes | None) -> bytes:
    if not data:
        raise ToolError("Please add an image.")
    if isinstance(data, bytes):
        return data
    if "," in data and data.startswith("data:"):
        data = data.split(",", 1)[1]
    try:
        return base64.b64decode(data)
    except Exception:
        raise ToolError("The image could not be read.")


def image_stamp(img_bytes: bytes, opacity: float = 1.0, trim: bool = False) -> pymupdf.Document:
    try:
        im = Image.open(io.BytesIO(img_bytes))
        im.load()
    except Exception:
        raise ToolError("The image could not be read. Use PNG or JPG.")
    from PIL import ImageOps
    im = ImageOps.exif_transpose(im).convert("RGBA")
    if trim:
        bbox = im.getchannel("A").point(lambda a: 255 if a > 10 else 0).getbbox()
        if bbox:
            im = im.crop(bbox)
    if opacity < 1:
        a = im.getchannel("A").point(lambda v: int(v * opacity))
        im.putalpha(a)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    d = pymupdf.open()
    p = d.new_page(width=im.width, height=im.height)
    p.insert_image(p.rect, stream=buf.getvalue())
    return d


def place_stamp(page: pymupdf.Page, stamp: pymupdf.Document, vis_rect: pymupdf.Rect, angle: float = 0,
                overlay: bool = True) -> None:
    """Draw a stamp document's first page into a rectangle given in visible coordinates.
    angle is counter-clockwise in degrees (45 = classic diagonal watermark)."""
    rect = vis_rect * page.derotation_matrix
    rect.normalize()
    page.show_pdf_page(rect, stamp, 0, keep_proportion=True, overlay=overlay, rotate=angle + page.rotation)


def rotated_size(w: float, h: float, angle: float) -> tuple[float, float]:
    import math
    a = math.radians(angle % 180)
    return abs(w * math.cos(a)) + abs(h * math.sin(a)), abs(w * math.sin(a)) + abs(h * math.cos(a))


def anchor_rect(page_rect: pymupdf.Rect, w: float, h: float, position: str, margin: float) -> pymupdf.Rect:
    """position like 'top-left', 'center', 'bottom-right'."""
    W, H = page_rect.width, page_rect.height
    v, _, hz = position.partition("-")
    if position == "center":
        v, hz = "middle", "center"
    x = {"left": margin, "center": (W - w) / 2, "right": W - w - margin}.get(hz or "center", (W - w) / 2)
    y = {"top": margin, "middle": (H - h) / 2, "bottom": H - h - margin}.get(v, (H - h) / 2)
    return pymupdf.Rect(x, y, x + w, y + h)
