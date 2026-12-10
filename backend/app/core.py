"""Core building blocks: tool registry, options schema, errors, page ranges and PDF helpers."""
from __future__ import annotations

import os
import re
import shutil
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable

import pymupdf

pymupdf.TOOLS.mupdf_display_errors(False)
pymupdf.TOOLS.mupdf_display_warnings(False)


class ToolError(Exception):
    """An error whose message is safe and helpful to show to the user."""


# --------------------------------------------------------------------------- options


@dataclass
class Option:
    key: str
    label: str
    type: str  # text|textarea|number|slider|select|segmented|boolean|color|password|pages|order|placement|signature|image|formfields|rects
    default: Any = None
    choices: list[dict] | None = None  # [{"value": .., "label": ..}]
    advanced: bool = False
    help: str | None = None
    min: float | None = None
    max: float | None = None
    step: float | None = None
    unit: str | None = None
    placeholder: str | None = None
    required: bool = False
    show_if: dict | None = None  # {"key": value} or {"key": [v1, v2]}
    prefill: str | None = None  # path into the inspect result, e.g. "metadata.title"


def ch(*pairs: tuple[Any, str]) -> list[dict]:
    return [{"value": v, "label": l} for v, l in pairs]


# --------------------------------------------------------------------------- context / registry


@dataclass
class Output:
    path: Path
    name: str


@dataclass
class Ctx:
    out_dir: Path
    outputs: list[Output] = field(default_factory=list)
    summary: dict = field(default_factory=dict)
    notes: list[str] = field(default_factory=list)
    file_names: list[str] = field(default_factory=list)

    def out(self, name: str) -> Path:
        name = safe_name(name)
        path = self.out_dir / name
        stem, suffix, n = path.stem, path.suffix, 2
        while path.exists():
            path = self.out_dir / f"{stem}-{n}{suffix}"
            n += 1
        self.outputs.append(Output(path, path.name))
        return path


@dataclass
class Tool:
    id: str
    name: str
    description: str
    category: str
    icon: str
    func: Callable[[Ctx, list[Path], dict], None]
    accept: list[str] = field(default_factory=lambda: [".pdf"])
    min_files: int = 1
    max_files: int = 1
    options: list[Option] = field(default_factory=list)
    ui: str = "standard"
    requires: str | None = None
    keywords: list[str] = field(default_factory=list)
    output_label: str = "PDF"

    def public(self) -> dict:
        d = asdict(self)
        d.pop("func")
        return d


TOOLS: dict[str, Tool] = {}

CATEGORIES = [
    {"id": "organize", "name": "Organize", "description": "Merge, split and arrange pages"},
    {"id": "optimize", "name": "Optimize", "description": "Shrink, repair and clean up files"},
    {"id": "edit", "name": "Edit & Sign", "description": "Add text, signatures, watermarks and numbers"},
    {"id": "security", "name": "Security", "description": "Protect, unlock and redact"},
    {"id": "convert", "name": "Convert", "description": "To and from Word, Excel, PowerPoint and images"},
    {"id": "advanced", "name": "Advanced", "description": "OCR and document comparison"},
]


def tool(**meta) -> Callable:
    def wrap(func):
        t = Tool(func=func, **meta)
        TOOLS[t.id] = t
        return func

    return wrap


# --------------------------------------------------------------------------- helpers

_UNSAFE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def safe_name(name: str) -> str:
    name = _UNSAFE.sub("_", os.path.basename(name or "file")).strip(" .")
    return (name or "file")[:150]


def stem(name: str) -> str:
    return Path(name).stem or "document"


def parse_pages(spec: Any, count: int, *, default_all: bool = True) -> list[int]:
    """Parse '1-3, 5, 8-', 'all', 'odd', 'even', 'last', '-2' (last two) into 0-based indices (ordered, unique)."""
    if spec is None or (isinstance(spec, str) and not spec.strip()):
        if default_all:
            return list(range(count))
        raise ToolError("Please choose at least one page.")
    if isinstance(spec, list):
        spec = ",".join(str(x) for x in spec)
    s = str(spec).lower().replace(" ", "")
    if s in ("all", "*"):
        return list(range(count))
    if s == "odd":
        return list(range(0, count, 2))
    if s == "even":
        return list(range(1, count, 2))
    result: list[int] = []
    for part in filter(None, re.split(r"[,;]", s)):
        part = part.replace("last", str(count)).replace("end", str(count))
        m = re.fullmatch(r"(\d*)-(\d*)", part)
        if m:
            a = int(m.group(1)) if m.group(1) else 1
            b = int(m.group(2)) if m.group(2) else count
            if a > b:
                rng = range(a, b - 1, -1)
            else:
                rng = range(a, b + 1)
        elif part.isdigit():
            rng = [int(part)]
        else:
            raise ToolError(f'"{part}" is not a valid page range. Use something like 1-3, 5, 8-')
        for p in rng:
            if p < 1 or p > count:
                raise ToolError(f"Page {p} does not exist. This document has {count} page{'s' if count != 1 else ''}.")
            if p - 1 not in result:
                result.append(p - 1)
    if not result:
        raise ToolError("Please choose at least one page.")
    return result


def open_pdf(path: Path, password: str | None = None) -> pymupdf.Document:
    try:
        doc = pymupdf.open(path)
    except Exception:
        raise ToolError(f'"{path.name}" could not be opened. It may not be a valid PDF. Try the Repair PDF tool.')
    if not doc.is_pdf:
        # images / ebooks etc. are converted to PDF transparently
        try:
            pdf_bytes = doc.convert_to_pdf()
            doc.close()
            doc = pymupdf.open("pdf", pdf_bytes)
        except Exception:
            raise ToolError(f'"{path.name}" is not a PDF file.')
    if doc.needs_pass:
        if not password:
            raise ToolError(f'"{path.name}" is password-protected. Enter its password, or unlock it first with Unlock PDF.')
        if not doc.authenticate(password):
            raise ToolError(f'The password for "{path.name}" is incorrect.')
    if doc.page_count == 0:
        raise ToolError(f'"{path.name}" has no pages.')
    return doc


def save_pdf(doc: pymupdf.Document, path: Path, **kw) -> None:
    opts = dict(garbage=3, deflate=True, clean=False)
    opts.update(kw)
    doc.save(path, **opts)


def hex_to_rgb(value: str | None, default=(0, 0, 0)) -> tuple[float, float, float]:
    if not value:
        return default
    v = value.lstrip("#")
    if len(v) == 3:
        v = "".join(c * 2 for c in v)
    try:
        return tuple(int(v[i : i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]
    except ValueError:
        return default


def human_size(n: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return str(n)


def as_bool(v: Any) -> bool:
    if isinstance(v, str):
        return v.lower() in ("1", "true", "yes", "on")
    return bool(v)


# --------------------------------------------------------------------------- external engines


def find_libreoffice() -> str | None:
    for name in ("soffice", "libreoffice"):
        p = shutil.which(name)
        if p:
            return p
    for base in (os.environ.get("ProgramFiles", r"C:\Program Files"), os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")):
        p = Path(base) / "LibreOffice" / "program" / "soffice.exe"
        if p.exists():
            return str(p)
    for p in ("/Applications/LibreOffice.app/Contents/MacOS/soffice", "/usr/bin/soffice", "/usr/lib/libreoffice/program/soffice"):
        if Path(p).exists():
            return p
    return None


def user_tessdata_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    return Path(base) / "foldly" / "tessdata"


def find_tesseract() -> tuple[str | None, str | None]:
    """Return (tesseract binary, tessdata dir)."""
    exe = shutil.which("tesseract")
    if not exe:
        p = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Tesseract-OCR" / "tesseract.exe"
        exe = str(p) if p.exists() else None
    if not exe:
        return None, None
    tessdata = os.environ.get("TESSDATA_PREFIX")
    if not tessdata:
        # user folder first: add languages by dropping *.traineddata files there (no admin rights needed)
        user = user_tessdata_dir()
        for c in (user if (user / "eng.traineddata").exists() else None, Path(exe).parent / "tessdata",
                  Path("/usr/share/tesseract-ocr/5/tessdata"), Path("/usr/share/tesseract-ocr/4.00/tessdata"), Path("/opt/homebrew/share/tessdata")):
            if c is not None and c.exists():
                tessdata = str(c)
                break
    return exe, tessdata


def tesseract_languages() -> list[str]:
    _, tessdata = find_tesseract()
    if not tessdata:
        return []
    return sorted(p.stem for p in Path(tessdata).glob("*.traineddata") if p.stem not in ("osd", "equ"))
