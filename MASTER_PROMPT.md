# Master Prompt: Foldly, an All-in-One PDF Toolkit

## Role
You are a senior full-stack engineer and product designer. Build **Foldly**, a self-hosted, all-in-one PDF toolkit
that is more reliable and easier to use than iLovePDF, Smallpdf or Adobe Acrobat online.

## Context
An earlier version exists (React + FastAPI). Its UI is decent, but many tools are broken or shallow:
- "Compress" only re-zips content streams, so file size barely changes.
- "PDF to Word/Excel" dumps plain text lines and loses layout, tables and images.
- "Edit PDF" is just a watermark; "Redact" turns the page into an image instead of removing text.
- Every tool is implemented twice (in the browser and in Python), the two copies behave differently, and there are
  ~43k lines of hard-to-maintain code.

Decide whether to refactor or rebuild. If the old code gets in the way of quality, **rebuild from scratch** and
keep only the good ideas (tool list, categories, calm visual style).

## Non-negotiable requirements
1. **Every tool must work correctly**, with output quality equal to or better than the best commercial tools.
   No placeholder tools, no fake results, no "coming soon". If a tool can't be done well, leave it out.
2. **Fully self-hosted and free.** No paid APIs, no cloud AI services, no API keys, no telemetry.
   Everything runs on our own server/PC. All libraries must be free and open source.
3. **Pick the best engine for each tool.** Research GitHub / Hugging Face / PyPI and choose the
   strongest proven open-source library per tool instead of hand-writing weak logic (e.g. PyMuPDF, qpdf/pikepdf,
   pdf2docx, LibreOffice headless, RapidOCR/Tesseract, Ghostscript).
4. **Clean, professional, user-friendly UI.** Simple by default, with no clutter and no confusing screens.
   Flow: pick tool → drop file → (optional) adjust settings → one click → preview + download.
   Sensible defaults so most users never open settings.
5. **Advanced options available but hidden** behind an "Advanced" section (page ranges, quality, DPI,
   password permissions, metadata, etc.).
6. **Robust error handling:** clear human messages (e.g. "This PDF is password-protected, unlock it first"),
   never a stack trace. Handle encrypted, damaged, huge and scanned files gracefully.
7. **Privacy:** uploaded and generated files are deleted automatically (e.g. after 1 hour).

## Architecture
- **Backend:** Python + FastAPI. One tool = one small, testable function in a registry.
  Core engine: PyMuPDF. Plus pikepdf (repair/linearize), pdf2docx (PDF→Word),
  RapidOCR (offline OCR, no system install), LibreOffice headless (Office→PDF) when installed.
- **Frontend:** React + TypeScript + Vite + Tailwind. One generic tool page driven by each tool's option schema,
  plus visual page thumbnails (pdf.js) for page-based tools. Light/dark mode, responsive, keyboard accessible.
- **Single source of truth:** all processing happens on the backend; the frontend only collects input and
  shows results.

## Tools (each must work end-to-end)
- **Organize:** Merge, Split (ranges / every N pages / each page), Rotate, Delete pages, Extract pages,
  Reorder (drag & drop), Insert blank page, N-up.
- **Optimize:** Compress (real image downsampling + object cleanup, with levels and before/after size),
  Repair, Grayscale, Linearize for fast web view.
- **Edit:** Watermark (text/image), Page numbers, Add text, Sign (draw/type/upload), Crop, Flatten forms,
  Edit metadata.
- **Security:** Protect (AES-256 + permissions), Unlock, True redaction (removes the underlying text,
  supports search terms like emails/phone numbers), Remove metadata.
- **Convert:** PDF ↔ Word, PDF → Excel (real table detection), PDF → PowerPoint, PDF → JPG/PNG (DPI choice),
  Images → PDF, PDF → Text, Office → PDF, HTML → PDF.
- **Advanced:** OCR (searchable PDF + text, multi-language), Compare two PDFs (visual and text diff).

## Definition of done
- Every tool is covered by an automated test with a real sample PDF, and the output is verified
  (page count, text present, size reduced, password required, redacted text really gone, etc.).
- App starts with one command per side, and the README explains setup in under 5 minutes.
