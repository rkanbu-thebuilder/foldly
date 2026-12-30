# Foldly 2.0: self-hosted all-in-one PDF toolkit

35 PDF tools that run **entirely on your own machine or server**. No cloud APIs, no API keys, no
tracking, no file limits. Uploaded and generated files are deleted automatically after 1 hour.

## Quick start (Windows)

Requirements: **Python 3.11+** and **Node.js 20+**.

```powershell
.\start.ps1
```

The first run installs everything (about 2 minutes) and opens http://localhost:8000.

### Optional engines (free, recommended)

| Install | Unlocks |
| --- | --- |
| **LibreOffice**: `winget install TheDocumentFoundation.LibreOffice` | Word / Excel / PowerPoint → PDF that keeps its layout |
| **Tesseract OCR**: `winget install UB-Mannheim.TesseractOCR` | OCR in 100+ languages, including Tamil. Without it, a built-in offline engine handles English and Chinese |

Foldly detects both automatically, so you only need to restart it after installing.

**OCR languages:** `start.ps1` adds Tamil automatically. For more languages (Hindi `hin`, Malayalam `mal`,
Telugu `tel`, …) download `<code>.traineddata` from
[tessdata_best](https://github.com/tesseract-ocr/tessdata_best) into `%LOCALAPPDATA%\foldly\tessdata`
and restart. No admin rights are needed, and they appear in the OCR language menu.

## Development

```powershell
# terminal 1: API (auto-reload)
cd backend; .\.venv\Scripts\activate; uvicorn app.main:app --reload --port 8000
# terminal 2: UI with hot reload at http://localhost:5173 (proxies /api to :8000)
cd frontend; npm run dev
```

Run the test suite (every tool runs on real files and its output is checked):

```powershell
cd backend; pip install -r requirements-dev.txt; pytest -q
```

## The engine behind each tool

| Tool | Engine | Why |
| --- | --- | --- |
| Merge, split, rotate, organize, N-up, crop, watermark, page numbers, sign, add text, forms, metadata | **PyMuPDF** (MuPDF) | Fastest and most accurate open-source PDF engine. Lossless page operations, rotation-aware stamping |
| Compress | PyMuPDF image re-sampling + font subsetting + **qpdf** (pikepdf) object streams | Real size reduction (typically 50–95% on scanned/photo PDFs), never returns a bigger file |
| Repair | **qpdf** + MuPDF reconstruction | Two independent recovery engines |
| Protect / Unlock | MuPDF AES-256 | Strong encryption with granular permissions |
| Redact | MuPDF true redaction | Text, images and vector content under the box are **deleted**, not covered. Built-in finders for emails, phone, Aadhaar, PAN and card numbers |
| PDF → Word | **pdf2docx** | Keeps layout, tables, images and fonts. Scanned PDFs are OCR'd first automatically |
| PDF → Excel | MuPDF table detection (ruled and unruled) | Real cells, numbers converted to numbers, formatted headers |
| PDF → PowerPoint / Image / Text | MuPDF rendering | Pixel-perfect slides and images, reading-order text |
| OCR | **Tesseract** (if installed) or **RapidOCR** (PaddleOCR models, ONNX, offline) | Adds an invisible, searchable text layer while keeping the original page untouched |
| Office → PDF | **LibreOffice** (WebAssembly in the browser, headless on the server) | The best free fidelity for DOCX/XLSX/PPTX |
| Compare | Word-level diff + visual pixel diff | Side-by-side report with added/removed highlights |

## Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `FOLDLY_TTL_MINUTES` | 60 | Delete uploads/results after this many minutes |
| `FOLDLY_MAX_UPLOAD_MB` | 100 | Maximum upload size |
| `FOLDLY_MAX_PAGES` / `FOLDLY_MAX_OCR_PAGES` | 1500 / 150 | Page limits per document / per OCR job |
| `FOLDLY_JOB_TIMEOUT` | 600 | Seconds before a job is stopped |
| `FOLDLY_RATE_UPLOADS` / `FOLDLY_RATE_RUNS` / `FOLDLY_RATE_WINDOW` | 60 / 40 / 600 | Per-visitor limits per window (seconds) |
| `FOLDLY_TRUST_PROXY` | 0 | Set to 1 behind Caddy/Cloudflare so rate limits see real visitor IPs |
| `FOLDLY_WORKERS` | min(4, CPUs) | Parallel processing workers (each job runs in its own process) |
| `FOLDLY_STORAGE` | system temp/foldly | Where temporary files live |
| `FOLDLY_CORS` | `*` | Allowed origins if the UI is hosted elsewhere |
| `SITE_URL`, `SITE_NAME`, `SITE_CONTACT_EMAIL`, `SITE_SOURCE_URL`, `SITE_OPERATOR` | | Public website details (canonical URLs, sitemap, legal pages) |
| `ADSENSE_CLIENT`, `ADSENSE_SLOT_*`, `GA_MEASUREMENT_ID` | empty | Ads and analytics: nothing is loaded while empty |

## Hosting it on the internet (₹0)

All 35 tools run **inside the visitor's browser** (MuPDF, Tesseract and LibreOffice compiled to WebAssembly, in
`frontend/src/engine/`), so the public website can be plain static files on Cloudflare Pages' free plan:

```powershell
.\build-static.ps1      # builds frontend\dist: upload it to Cloudflare Pages
```

The build packs LibreOffice for the browser once (`frontend/scripts/build-office.mjs`, an 80 MB download on your PC);
visitors fetch about 45 MB the first time they convert an Office file to PDF. Step by step: **[DEPLOY.md](DEPLOY.md)**.
All settings are listed in [.env.example](.env.example).

Engine tests: `cd frontend; npm test` (every browser tool, in Node). Server tests: `cd backend; pytest`.

## Project layout

```
backend/app/core.py        tool registry, option schema, page ranges, helpers
backend/app/tools/*.py     one small function per tool (organize, optimize, edit, security, convert, advanced)
backend/app/main.py        HTTP API: upload, page previews, run tool, download
backend/app/site.py        public website: real URLs, SEO tags, sitemap.xml, robots.txt, ads.txt
backend/app/content.py     per-tool page text (title, description, steps, FAQ)
backend/app/pages.py       About / Privacy / Terms / Contact and guide articles
backend/app/settings.py    all environment settings; limits.py = rate limiting
backend/app/worker.py      runs jobs in worker processes
backend/tests/             end-to-end tests for every tool
backend/export_static.py   static website export for Cloudflare Pages
frontend/src/              React UI. The tool screens are generated from each tool's option schema
frontend/src/engine/       in-browser PDF engine (Web Worker + MuPDF WASM; tesseract.js for OCR)
frontend/tests/            tests for every browser tool
```

Adding a tool = one decorated Python function. The UI picks it up automatically.

## Licensing note

PyMuPDF and pdf2docx are **AGPL-3.0**. Free to use for yourself or inside your organisation. If you offer
Foldly as a public web service, AGPL requires publishing your source code (or buying a commercial
PyMuPDF licence from Artifex).
