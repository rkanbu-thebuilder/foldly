import re
import secrets

import pymupdf

from ..core import Option, ToolError, as_bool, ch, hex_to_rgb, open_pdf, parse_pages, stem, tool

PATTERNS = {
    "email": r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}",
    "phone": r"(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)[\s.-]?)?\d{3,5}[\s.-]?\d{3,5}(?:[\s.-]?\d{2,4})?(?!\w)",
    "url": r"(?:https?://|www\.)[^\s<>\"']+",
    "card": r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)",
    "aadhaar": r"(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)",
    "pan": r"\b[A-Z]{5}\d{4}[A-Z]\b",
    "date": r"\b(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2})\b",
}


@tool(
    id="protect", name="Protect PDF", category="security", icon="lock",
    description="Encrypt with a password (AES-256) and control printing, copying and editing.",
    keywords=["password", "encrypt", "secure", "lock"],
    options=[
        Option("user_password", "Password to open", "password", "", required=True),
        Option("allow_print", "Allow printing", "boolean", True, advanced=True),
        Option("allow_copy", "Allow copying text and images", "boolean", True, advanced=True),
        Option("allow_modify", "Allow editing", "boolean", False, advanced=True),
        Option("allow_annotate", "Allow comments and form filling", "boolean", True, advanced=True),
        Option("owner_password", "Permissions password", "password", "", advanced=True,
               help="Needed to change the permissions above. Leave empty to generate a strong random one."),
        Option("encryption", "Encryption", "select", "aes256", advanced=True,
               choices=ch(("aes256", "AES-256 (strongest)"), ("aes128", "AES-128 (older readers)"))),
    ],
)
def protect(ctx, files, o):
    user_pw = o.get("user_password") or ""
    if len(user_pw) < 1:
        raise ToolError("Enter a password.")
    doc = open_pdf(files[0], o.get("password"))
    owner_pw = o.get("owner_password") or secrets.token_urlsafe(18)
    perm = pymupdf.PDF_PERM_ACCESSIBILITY
    if as_bool(o.get("allow_print", True)):
        perm |= pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_PRINT_HQ
    if as_bool(o.get("allow_copy", True)):
        perm |= pymupdf.PDF_PERM_COPY
    if as_bool(o.get("allow_modify", False)):
        perm |= pymupdf.PDF_PERM_MODIFY | pymupdf.PDF_PERM_ASSEMBLE
    if as_bool(o.get("allow_annotate", True)):
        perm |= pymupdf.PDF_PERM_ANNOTATE | pymupdf.PDF_PERM_FORM
    method = pymupdf.PDF_ENCRYPT_AES_128 if o.get("encryption") == "aes128" else pymupdf.PDF_ENCRYPT_AES_256
    doc.save(ctx.out(f"{stem(ctx.file_names[0])}_protected.pdf"), garbage=3, deflate=True,
             encryption=method, owner_pw=owner_pw, user_pw=user_pw, permissions=perm)
    ctx.summary.update(encryption="AES-256" if method == pymupdf.PDF_ENCRYPT_AES_256 else "AES-128")


@tool(
    id="unlock", name="Unlock PDF", category="security", icon="unlock",
    description="Remove the password and restrictions from a PDF you have the password for.",
    keywords=["decrypt", "remove password", "unprotect"],
    options=[Option("password", "Current password", "password", "", help="Leave empty if the PDF opens without a password but has restrictions.")],
)
def unlock(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    if not (doc.metadata or {}).get("encryption") and not doc.is_encrypted:
        raise ToolError("This PDF isn't password-protected. There's nothing to unlock.")
    doc.save(ctx.out(f"{stem(ctx.file_names[0])}_unlocked.pdf"), garbage=3, deflate=True, encryption=pymupdf.PDF_ENCRYPT_NONE)


@tool(
    id="redact", name="Redact PDF", category="security", icon="eraser",
    description="Permanently remove sensitive text: names, emails, phone, Aadhaar or card numbers. The text is really deleted, not just covered.",
    keywords=["blackout", "censor", "hide", "remove text", "privacy", "gdpr"], ui="redact",
    options=[
        Option("terms", "Words or phrases to remove", "textarea", "", placeholder="One per line, e.g.\nJohn Smith\nProject Falcon",
               help="Matching ignores upper/lower case."),
        Option("presets", "Also find automatically", "multiselect", [], choices=ch(
            ("email", "Email addresses"), ("phone", "Phone numbers"), ("url", "Web links"), ("card", "Card / account numbers"),
            ("aadhaar", "Aadhaar numbers"), ("pan", "PAN numbers"), ("date", "Dates"))),
        Option("areas", "Areas", "rects", [], help="Drag on a page to black out an area (signatures, photos, stamps)."),
        Option("regex", "Custom pattern (regular expression)", "text", "", advanced=True),
        Option("color", "Box colour", "color", "#000000", advanced=True),
        Option("label", "Replacement label", "text", "", advanced=True, placeholder="e.g. REDACTED"),
        Option("pages", "Pages", "pages", "all", advanced=True),
        Option("clean", "Also remove metadata, hidden text and attachments", "boolean", True, advanced=True),
    ],
)
def redact(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    terms = [t.strip() for t in re.split(r"[\r\n]+", o.get("terms") or "") if t.strip()]
    patterns = [PATTERNS[p] for p in (o.get("presets") or []) if p in PATTERNS]
    if (o.get("regex") or "").strip():
        try:
            re.compile(o["regex"])
        except re.error as e:
            raise ToolError(f"The custom pattern is not valid: {e}")
        patterns.append(o["regex"])
    areas = o.get("areas") or []
    if not terms and not patterns and not areas:
        raise ToolError("Tell me what to redact: type words, pick a category, or drag boxes on the page.")
    fill = hex_to_rgb(o.get("color"), (0, 0, 0))
    label = o.get("label") or None
    pages = set(parse_pages(o.get("pages"), doc.page_count))
    count, textless = 0, 0
    for pno in sorted(pages):
        page = doc[pno]
        rects: list[pymupdf.Rect] = []
        found = set(terms)
        text = page.get_text("text")
        if not text.strip():
            textless += 1
        for pat in patterns:
            for m in re.finditer(pat, text):
                s = m.group().strip()
                if s and "\n" not in s and len(s) >= 3:
                    found.add(s)
        for s in found:
            rects.extend(page.search_for(s))
        for a in areas:
            if int(a.get("page", 0)) - 1 != pno:
                continue
            W, H = page.rect.width, page.rect.height
            vr = pymupdf.Rect(a["x"] * W, a["y"] * H, (a["x"] + a["w"]) * W, (a["y"] + a["h"]) * H)
            r = vr * page.derotation_matrix
            r.normalize()
            rects.append(r)
        for r in rects:
            page.add_redact_annot(r, text=label, fill=fill, text_color=(1, 1, 1) if sum(fill) < 1.5 else (0, 0, 0))
        if rects:
            page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_PIXELS, graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED)
            count += len(rects)
    if count == 0:
        if textless == len(pages):
            raise ToolError("This PDF looks scanned (no selectable text), so words can't be found. Run OCR first, or drag boxes over the areas to remove.")
        raise ToolError("Nothing matching was found, so nothing was redacted.")
    if as_bool(o.get("clean", True)):
        doc.scrub(attached_files=True, clean_pages=False, embedded_files=True, hidden_text=True, javascript=True, metadata=True,
                  redactions=False, remove_links=False, reset_fields=False, reset_responses=False, thumbnails=True, xml_metadata=True)
    doc.save(ctx.out(f"{stem(ctx.file_names[0])}_redacted.pdf"), garbage=4, deflate=True, clean=True)
    ctx.summary.update(redactions=count)


@tool(
    id="sanitize", name="Remove Metadata", category="security", icon="shield-check",
    description="Strip hidden information: author, software, edit history, scripts, attachments and more.",
    keywords=["metadata", "privacy", "clean", "sanitize", "strip"],
    options=[
        Option("metadata", "Document info & XMP metadata", "boolean", True),
        Option("javascript", "JavaScript", "boolean", True),
        Option("attachments", "Attached and embedded files", "boolean", True),
        Option("hidden_text", "Hidden text", "boolean", False, advanced=True),
        Option("links", "Links", "boolean", False, advanced=True),
        Option("thumbnails", "Page thumbnails", "boolean", True, advanced=True),
    ],
)
def sanitize(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    before = {k: v for k, v in (doc.metadata or {}).items() if v and k not in ("format", "encryption")}
    doc.scrub(
        attached_files=as_bool(o.get("attachments", True)), embedded_files=as_bool(o.get("attachments", True)),
        clean_pages=False, hidden_text=as_bool(o.get("hidden_text")), javascript=as_bool(o.get("javascript", True)),
        metadata=as_bool(o.get("metadata", True)), xml_metadata=as_bool(o.get("metadata", True)), redactions=False,
        remove_links=as_bool(o.get("links")), reset_fields=False, reset_responses=False, thumbnails=as_bool(o.get("thumbnails", True)),
    )
    doc.save(ctx.out(f"{stem(ctx.file_names[0])}_clean.pdf"), garbage=4, deflate=True, clean=True)
    ctx.summary.update(removed_fields=len(before) if as_bool(o.get("metadata", True)) else 0)
