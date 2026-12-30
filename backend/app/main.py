"""Foldly API: upload files, preview pages, run tools, download results. Everything runs locally."""
from __future__ import annotations

import json
import logging
import os
import shutil
import tempfile
import threading
import time
from concurrent.futures import ProcessPoolExecutor
import uuid
import zipfile
from pathlib import Path

import pymupdf
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel

from . import tools  # noqa: F401  (registers all tools)
from .core import CATEGORIES, TOOLS, Ctx, Output, ToolError, find_libreoffice, find_tesseract, safe_name, tesseract_languages
from . import limits, settings, site
from .content import ISOLATED_PAGES
from .worker import execute

VERSION = "2.0.0"
ROOT = Path(__file__).resolve().parent.parent
# temp files live in the OS temp dir by default (short paths, auto-cleaned); override with FOLDLY_STORAGE
STORAGE = Path(os.environ.get("FOLDLY_STORAGE", Path(tempfile.gettempdir()) / "foldly"))
UPLOADS, OUTPUTS = STORAGE / "uploads", STORAGE / "outputs"
TTL_MIN = int(os.environ.get("FOLDLY_TTL_MINUTES", "60"))
MAX_MB = settings.MAX_UPLOAD_MB
for d in (UPLOADS, OUTPUTS):
    d.mkdir(parents=True, exist_ok=True)

log = logging.getLogger("foldly")
app = FastAPI(title="Foldly API", version=VERSION)
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("FOLDLY_CORS", "*").split(","), allow_methods=["*"], allow_headers=["*"])

_passwords: dict[str, str] = {}  # file id -> password (memory only, never written to disk)
_mu = threading.Lock()  # MuPDF is not thread-safe: serialise previews/inspection in the web process

# Tool jobs run in worker processes: isolates crashes, uses all CPU cores, never blocks previews.
WORKERS = int(os.environ.get("FOLDLY_WORKERS", str(min(4, os.cpu_count() or 2))))
_executor: ProcessPoolExecutor | None = None


def _pool() -> ProcessPoolExecutor:
    global _executor
    if _executor is None:
        _executor = ProcessPoolExecutor(max_workers=WORKERS)
    return _executor


def _reset_pool(kill: bool = False):
    global _executor
    if _executor is not None:
        if kill:  # a job ran past its timeout: stop the worker processes for real
            for proc in list(getattr(_executor, "_processes", {}).values()):
                try:
                    proc.terminate()
                except Exception:
                    pass
        _executor.shutdown(wait=False, cancel_futures=True)
    _executor = None


# ----------------------------------------------------------------------------- housekeeping


def _cleanup_loop():
    while True:
        cutoff = time.time() - TTL_MIN * 60
        for base in (UPLOADS, OUTPUTS):
            for d in base.iterdir():
                try:
                    if d.stat().st_mtime < cutoff:
                        shutil.rmtree(d, ignore_errors=True)
                        _passwords.pop(d.name, None)
                except FileNotFoundError:
                    pass
        time.sleep(300)


threading.Thread(target=_cleanup_loop, daemon=True).start()


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    resp.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    path = request.url.path
    if path.strip("/") in ISOLATED_PAGES:
        resp.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        resp.headers.setdefault("Cross-Origin-Embedder-Policy", "require-corp")
    elif path.startswith(("/assets/", "/tesseract/", "/office/")):
        resp.headers.setdefault("Cross-Origin-Embedder-Policy", "require-corp")
    if path.startswith("/api/"):
        resp.headers.setdefault("X-Robots-Tag", "noindex")
    return resp


@app.exception_handler(ToolError)
async def tool_error_handler(_: Request, exc: ToolError):
    return JSONResponse(status_code=422, content={"error": str(exc)})


# ----------------------------------------------------------------------------- files


def _file_path(file_id: str) -> Path:
    if not file_id.isalnum():
        raise HTTPException(404, "File not found")
    d = UPLOADS / file_id
    files = [p for p in d.glob("*") if p.is_file() and not p.name.startswith("_")] if d.exists() else []
    if not files:
        raise HTTPException(404, "This file has expired. Please upload it again.")
    return files[0]


def _inspect(path: Path, password: str | None = None) -> dict:
    info: dict = {"pages": None, "encrypted": False, "needs_password": False}
    try:
        doc = pymupdf.open(path)
    except Exception:
        return info | {"kind": "other"}
    if not doc.is_pdf:
        return info | {"kind": "image" if path.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp", ".gif") else "other",
                       "pages": doc.page_count}
    info["kind"] = "pdf"
    info["encrypted"] = bool(doc.is_encrypted or (doc.metadata or {}).get("encryption"))
    if doc.needs_pass and not (password and doc.authenticate(password)):
        return info | {"needs_password": True}
    info["pages"] = doc.page_count
    info["metadata"] = {k: v for k, v in (doc.metadata or {}).items() if k in ("title", "author", "subject", "keywords", "creator", "producer")}
    info["has_text"] = any(doc[i].get_text("text").strip() for i in range(min(doc.page_count, 5)))
    info["page_sizes"] = [[round(p.rect.width, 1), round(p.rect.height, 1)] for p in doc][:2000]
    fields, seen = [], set()
    if doc.is_form_pdf:
        for page in doc:
            for w in page.widgets():
                if w.field_name in seen:
                    continue
                seen.add(w.field_name)
                fields.append({"name": w.field_name, "label": w.field_label or w.field_name, "type": w.field_type_string.lower(),
                               "value": w.field_value, "choices": w.choice_values or [], "page": page.number + 1,
                               "on": w.on_state() if w.field_type in (2, 5) else None})
    info["fields"] = fields
    return info


@app.post("/api/files")
async def upload(request: Request, file: UploadFile = File(...)):
    limits.check(request, "upload", settings.RATE_UPLOADS)
    fid = uuid.uuid4().hex
    d = UPLOADS / fid
    d.mkdir(parents=True)
    path = d / safe_name(file.filename or "file")
    size = 0
    with open(path, "wb") as f:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_MB * 1024 * 1024:
                f.close()
                shutil.rmtree(d, ignore_errors=True)
                raise HTTPException(413, f"File is larger than {MAX_MB} MB.")
            f.write(chunk)
    info = await run_in_threadpool(_locked_inspect, path)
    if (info.get("pages") or 0) > settings.MAX_PAGES:
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(413, f"This document has {info['pages']} pages. The limit is {settings.MAX_PAGES}.")
    return {"id": fid, "name": path.name, "size": size, **info}


def _locked_inspect(path: Path, password: str | None = None) -> dict:
    with _mu:
        return _inspect(path, password)


class PasswordBody(BaseModel):
    password: str


@app.post("/api/files/{file_id}/password")
def set_password(file_id: str, body: PasswordBody):
    path = _file_path(file_id)
    with _mu:
        info = _inspect(path, body.password)
    if info.get("needs_password"):
        raise HTTPException(422, "That password is incorrect.")
    _passwords[file_id] = body.password
    return {"id": file_id, "name": path.name, "size": path.stat().st_size, **info}


@app.get("/api/files/{file_id}")
def file_info(file_id: str):
    path = _file_path(file_id)
    with _mu:
        info = _inspect(path, _passwords.get(file_id))
    return {"id": file_id, "name": path.name, "size": path.stat().st_size, **info}


@app.get("/api/files/{file_id}/pages/{page}")
def page_image(file_id: str, page: int, width: int = 220):
    path = _file_path(file_id)
    width = max(60, min(width, 1600))
    cache = path.parent / f"_thumb_{page}_{width}.png"
    if not cache.exists():
        try:
            _mu.acquire()
            doc = pymupdf.open(path)
            if doc.needs_pass and not doc.authenticate(_passwords.get(file_id, "")):
                raise HTTPException(423, "Password required")
            if not 1 <= page <= doc.page_count:
                raise HTTPException(404, "No such page")
            p = doc[page - 1]
            pix = p.get_pixmap(matrix=pymupdf.Matrix(width / p.rect.width, width / p.rect.width), alpha=False)
            cache.write_bytes(pix.tobytes("png"))
        except HTTPException:
            raise
        except Exception:
            log.exception("preview failed")
            raise HTTPException(422, "Preview not available")
        finally:
            _mu.release()
    return FileResponse(cache, media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})


@app.get("/api/files/{file_id}/raw")
def raw_file(file_id: str):
    path = _file_path(file_id)
    return FileResponse(path, filename=path.name)


# ----------------------------------------------------------------------------- tools


@app.get("/api/health")
def health():
    exe, _ = find_tesseract()
    return {"ok": True, "version": VERSION, "engines": {"libreoffice": bool(find_libreoffice()), "tesseract": bool(exe),
                                                         "ocr_languages": tesseract_languages(), "pymupdf": pymupdf.VersionBind}}


@app.get("/api/tools")
def list_tools():
    lo = bool(find_libreoffice())
    out = []
    for t in TOOLS.values():
        d = t.public()
        d["available"] = not (t.requires == "libreoffice" and not lo)
        d.update(site.tool_seo(t.id))
        out.append(d)
    return {"categories": CATEGORIES, "tools": out}


class RunBody(BaseModel):
    files: list[str] = []
    options: dict = {}


@app.get("/api/config")
def config():
    return settings.public_config()


@app.post("/api/tools/{tool_id}/run")
def run_tool(tool_id: str, body: RunBody, request: Request):
    t = TOOLS.get(tool_id)
    if not t:
        raise HTTPException(404, "Unknown tool")
    limits.check(request, "run", settings.RATE_RUNS)
    if t.requires == "libreoffice" and not find_libreoffice():
        raise ToolError("This converter needs the free LibreOffice app installed on the server (libreoffice.org).")
    if len(body.files) < t.min_files:
        raise ToolError(f"Please add at least {t.min_files} file{'s' if t.min_files > 1 else ''}.")
    if len(body.files) > t.max_files:
        raise ToolError(f"This tool accepts up to {t.max_files} file{'s' if t.max_files > 1 else ''}.")
    paths = [_file_path(f) for f in body.files]
    for p in paths:
        if t.accept and p.suffix.lower() not in t.accept:
            raise ToolError(f'"{p.name}" is not a supported file type for {t.name}. Use: {", ".join(t.accept)}')
    opts = dict(body.options or {})
    if body.files and body.files[0] in _passwords and not opts.get("password"):
        opts["password"] = _passwords[body.files[0]]
    opts["_passwords"] = {p.name: _passwords[f] for f, p in zip(body.files, paths) if f in _passwords}

    job = uuid.uuid4().hex
    out_dir = OUTPUTS / job
    out_dir.mkdir(parents=True)
    started = time.time()
    args = (tool_id, [str(p) for p in paths], opts, str(out_dir), [p.name for p in paths])
    try:
        res = _pool().submit(execute, *args).result(timeout=settings.JOB_TIMEOUT) if WORKERS > 0 else execute(*args)
    except TimeoutError:
        shutil.rmtree(out_dir, ignore_errors=True)
        _reset_pool(kill=True)
        raise ToolError(f"This file took longer than {settings.JOB_TIMEOUT // 60} minutes to process. Try fewer pages or a lower quality setting.")
    except ToolError:
        shutil.rmtree(out_dir, ignore_errors=True)
        raise
    except Exception as e:  # worker crashed (e.g. out of memory on a huge file)
        shutil.rmtree(out_dir, ignore_errors=True)
        log.error("Worker failure for %s: %s", tool_id, e)
        _reset_pool()
        raise ToolError("Processing failed. The file may be too large or damaged. Try Repair PDF first.")
    for f in out_dir.glob("_*"):
        f.unlink(missing_ok=True)
    ctx = Ctx(out_dir=out_dir, file_names=[p.name for p in paths], summary=res["summary"], notes=res["notes"])
    outputs = [Output(Path(p), n) for p, n in res["outputs"] if Path(p).exists()]
    if not outputs:
        raise ToolError("No output was produced.")

    result_files = []
    for o in outputs:
        entry = {"name": o.name, "size": o.path.stat().st_size, "url": f"/api/jobs/{job}/{o.name}"}
        if o.path.suffix.lower() == ".pdf":
            # register the result as a new file so it can be previewed or sent to another tool
            fid = uuid.uuid4().hex
            (UPLOADS / fid).mkdir(parents=True)
            shutil.copy(o.path, UPLOADS / fid / o.name)
            entry["file_id"] = fid
            if opts.get("user_password") and tool_id == "protect":
                _passwords[fid] = opts["user_password"]
            try:
                with _mu:
                    entry["pages"] = pymupdf.open(o.path).page_count if not opts.get("user_password") else None
            except Exception:
                entry["pages"] = None
        result_files.append(entry)
    download = result_files[0]["url"]
    zip_name = None
    if len(outputs) > 1:
        zip_name = f"{Path(ctx.file_names[0]).stem if ctx.file_names else 'foldly'}_{tool_id}.zip"
        with zipfile.ZipFile(out_dir / zip_name, "w", zipfile.ZIP_DEFLATED) as z:
            for o in outputs:
                z.write(o.path, o.name)
        download = f"/api/jobs/{job}/{zip_name}"
    return {"job": job, "tool": tool_id, "files": result_files, "download": download, "download_name": zip_name or result_files[0]["name"],
            "summary": ctx.summary,
            "notes": ctx.notes, "seconds": round(time.time() - started, 2)}


@app.get("/api/jobs/{job}/{name}")
def download(job: str, name: str, inline: bool = False):
    if not job.isalnum():
        raise HTTPException(404)
    path = OUTPUTS / job / safe_name(name)
    if not path.exists():
        raise HTTPException(404, "This result has expired. Please run the tool again.")
    return FileResponse(path, filename=path.name, content_disposition_type="inline" if inline else "attachment")


# ----------------------------------------------------------------------------- website (real URLs, SEO, sitemap, ads.txt)

app.include_router(site.router)
DIST = Path(os.environ.get("FOLDLY_DIST", ROOT.parent / "frontend" / "dist"))
if (DIST / "index.html").exists():
    site.mount(app, DIST)
