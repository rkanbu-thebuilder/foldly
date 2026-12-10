import io

import pymupdf
from PIL import Image, ImageOps

from ..core import Option, ToolError, as_bool, ch, hex_to_rgb, open_pdf, parse_pages, save_pdf, stem, tool
from .draw import anchor_rect, decode_image, image_stamp, place_stamp, rotated_size, text_stamp

POSITIONS = ch(("top-left", "Top left"), ("top-center", "Top centre"), ("top-right", "Top right"),
               ("bottom-left", "Bottom left"), ("bottom-center", "Bottom centre"), ("bottom-right", "Bottom right"))
FONTS = ch(("sans", "Sans"), ("serif", "Serif"), ("mono", "Mono"))


@tool(
    id="watermark", name="Watermark", category="edit", icon="stamp",
    description="Stamp text or a logo over your pages. Control angle, opacity, position and tiling.",
    keywords=["stamp", "confidential", "draft", "logo"], ui="preview",
    options=[
        Option("kind", "Watermark type", "segmented", "text", choices=ch(("text", "Text"), ("image", "Image"))),
        Option("text", "Text", "text", "CONFIDENTIAL", show_if={"kind": "text"}, required=True),
        Option("image", "Image", "image", None, show_if={"kind": "image"}, help="PNG with transparency works best."),
        Option("layout", "Layout", "segmented", "center", choices=ch(("center", "Single"), ("tiled", "Tiled"), ("corner", "Corner"))),
        Option("corner", "Corner", "select", "bottom-right", choices=POSITIONS, show_if={"layout": "corner"}),
        Option("opacity", "Opacity", "slider", 25, min=5, max=100, step=5, unit="%"),
        Option("angle", "Angle", "slider", 45, min=-90, max=90, step=5, unit="°"),
        Option("size", "Size", "slider", 60, min=8, max=200, step=2, unit="pt", show_if={"kind": "text"},
               help="Font size of the watermark text."),
        Option("scale", "Image width", "slider", 50, min=5, max=100, step=5, unit="% of page", show_if={"kind": "image"}),
        Option("color", "Colour", "color", "#d92d20", show_if={"kind": "text"}),
        Option("font", "Font", "segmented", "sans", choices=FONTS, advanced=True, show_if={"kind": "text"}),
        Option("bold", "Bold", "boolean", True, advanced=True, show_if={"kind": "text"}),
        Option("behind", "Place behind page content", "boolean", False, advanced=True,
               help="Looks cleaner on text documents. Not visible on scanned pages."),
        Option("pages", "Pages", "pages", "all", advanced=True),
    ],
)
def watermark(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    opacity = max(0.02, min(1.0, float(o.get("opacity", 25)) / 100))
    angle = float(o.get("angle", 45) or 0)
    layout = o.get("layout", "center")
    if o.get("kind") == "image":
        stamp = image_stamp(decode_image(o.get("image")), opacity)
    else:
        text = (o.get("text") or "").strip()
        if not text:
            raise ToolError("Enter the watermark text.")
        stamp = text_stamp(text, float(o.get("size", 60)), hex_to_rgb(o.get("color"), (0.85, 0.18, 0.13)), opacity,
                           o.get("font", "sans"), as_bool(o.get("bold", True)))
    sw, sh = stamp[0].rect.width, stamp[0].rect.height
    pages = parse_pages(o.get("pages"), doc.page_count)
    for pno in pages:
        page = doc[pno]
        pr = page.rect
        w, h = sw, sh
        if o.get("kind") == "image":
            target_w = pr.width * float(o.get("scale", 50)) / 100
            w, h = target_w, sh * target_w / sw
        bw, bh = rotated_size(w, h, angle)
        if layout == "tiled":
            step_x, step_y = bw + max(40, w * 0.25), bh + max(40, h * 1.5)
            y = -bh / 2
            row = 0
            while y < pr.height:
                x = -bw / 2 + (step_x / 2 if row % 2 else 0)
                while x < pr.width:
                    place_stamp(page, stamp, pymupdf.Rect(x, y, x + bw, y + bh), angle, overlay=not as_bool(o.get("behind")))
                    x += step_x
                y += step_y
                row += 1
        else:
            if layout == "corner":
                r = anchor_rect(pr, bw, bh, o.get("corner", "bottom-right"), 24)
            else:
                r = anchor_rect(pr, bw, bh, "center", 0)
            place_stamp(page, stamp, r, angle, overlay=not as_bool(o.get("behind")))
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_watermarked.pdf"), garbage=4)
    ctx.summary.update(pages=len(pages))


@tool(
    id="page-numbers", name="Add Page Numbers", category="edit", icon="hash",
    description="Number your pages with flexible position, style and starting number.",
    keywords=["paginate", "numbering", "bates", "footer"], ui="preview",
    options=[
        Option("position", "Position", "select", "bottom-center", choices=POSITIONS),
        Option("format", "Format", "select", "{n}", choices=ch(("{n}", "1"), ("Page {n}", "Page 1"), ("Page {n} of {total}", "Page 1 of 10"),
                                                                  ("{n} / {total}", "1 / 10"), ("- {n} -", "- 1 -"), ("custom", "Custom…"))),
        Option("custom", "Custom format", "text", "Page {n}", show_if={"format": "custom"},
               help="Use {n} for the page number and {total} for the page count."),
        Option("start", "Start numbering at", "number", 1, min=0, max=100000),
        Option("size", "Font size", "number", 11, min=5, max=72, unit="pt", advanced=True),
        Option("color", "Colour", "color", "#333333", advanced=True),
        Option("font", "Font", "segmented", "sans", choices=FONTS, advanced=True),
        Option("margin", "Distance from edge", "number", 28, min=0, max=144, unit="pt", advanced=True),
        Option("skip_first", "Don't number the first page (cover)", "boolean", False, advanced=True),
        Option("pages", "Pages to number", "pages", "all", advanced=True),
        Option("mirror", "Mirror left/right on even pages (books)", "boolean", False, advanced=True),
    ],
)
def page_numbers(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    if as_bool(o.get("skip_first")) and 0 in pages:
        pages.remove(0)
    fmt = o.get("custom") if o.get("format") == "custom" else (o.get("format") or "{n}")
    start = int(o.get("start", 1) or 0)
    size = float(o.get("size", 11))
    color = hex_to_rgb(o.get("color"), (0.2, 0.2, 0.2))
    total = len(pages) + start - 1
    for i, pno in enumerate(pages):
        page = doc[pno]
        label = fmt.replace("{n}", str(start + i)).replace("{total}", str(total))
        pos = o.get("position", "bottom-center")
        if as_bool(o.get("mirror")) and (pno + 1) % 2 == 0:
            pos = pos.replace("left", "@").replace("right", "left").replace("@", "right")
        stamp = text_stamp(label, size, color, 1.0, o.get("font", "sans"))
        r = anchor_rect(page.rect, stamp[0].rect.width, stamp[0].rect.height, pos, float(o.get("margin", 28)))
        place_stamp(page, stamp, r)
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_numbered.pdf"))
    ctx.summary.update(pages=len(pages))


@tool(
    id="add-text", name="Add Text", category="edit", icon="type",
    description="Click anywhere on a page to type text: fill in blanks, add notes, dates or names.",
    keywords=["write", "typewriter", "annotate", "edit pdf", "fill"], ui="place",
    options=[
        Option("items", "Text boxes", "placement", [], required=True,
               help="Click on the page to add a text box. Drag to move it."),
        Option("font", "Font", "segmented", "sans", choices=FONTS),
    ],
)
def add_text(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    items = [it for it in (o.get("items") or []) if (it.get("text") or "").strip()]
    if not items:
        raise ToolError("Click on the page to add at least one text box.")
    for it in items:
        pno = int(it.get("page", 1)) - 1
        if not 0 <= pno < doc.page_count:
            continue
        page = doc[pno]
        size = float(it.get("size", 14))
        stamp = text_stamp(it["text"], size, hex_to_rgb(it.get("color"), (0, 0, 0)), 1.0, it.get("font") or o.get("font", "sans"),
                           as_bool(it.get("bold")))
        x, y = float(it.get("x", 0)) * page.rect.width, float(it.get("y", 0)) * page.rect.height
        place_stamp(page, stamp, pymupdf.Rect(x, y, x + stamp[0].rect.width, y + stamp[0].rect.height))
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_edited.pdf"))
    ctx.summary.update(items=len(items))


@tool(
    id="sign", name="Sign PDF", category="edit", icon="pen-tool",
    description="Draw, type or upload your signature and place it exactly where it belongs.",
    keywords=["signature", "esign", "initials"], ui="place",
    options=[
        Option("signature", "Signature", "signature", None, required=True),
        Option("items", "Placements", "placement", [], required=True, help="Click on the page where the signature should go. Drag the corner to resize."),
        Option("date", "Add today's date under the signature", "boolean", False, advanced=True),
    ],
)
def sign(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    stamp = image_stamp(decode_image(o.get("signature")), 1.0, trim=True)
    sw, sh = stamp[0].rect.width, stamp[0].rect.height
    items = o.get("items") or []
    if not items:
        raise ToolError("Click on the page to place your signature.")
    import datetime
    for it in items:
        pno = int(it.get("page", 1)) - 1
        if not 0 <= pno < doc.page_count:
            continue
        page = doc[pno]
        w = float(it.get("w", 0.25)) * page.rect.width
        h = w * sh / sw
        x, y = float(it.get("x", 0)) * page.rect.width, float(it.get("y", 0)) * page.rect.height
        place_stamp(page, stamp, pymupdf.Rect(x, y, x + w, y + h))
        if as_bool(o.get("date")):
            ds = text_stamp(datetime.date.today().strftime("%d %b %Y"), max(7, h * 0.22), (0.2, 0.2, 0.2))
            place_stamp(page, ds, pymupdf.Rect(x, y + h + 2, x + ds[0].rect.width, y + h + 2 + ds[0].rect.height))
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_signed.pdf"))
    ctx.summary.update(signatures=len(items))


@tool(
    id="crop", name="Crop PDF", category="edit", icon="crop",
    description="Trim white margins automatically, or cut a fixed amount from each edge.",
    keywords=["trim", "margins", "cut edges"],
    options=[
        Option("mode", "Crop", "segmented", "auto", choices=ch(("auto", "Auto-trim white margins"), ("manual", "Fixed margins"))),
        Option("padding", "Keep a margin of", "number", 12, min=0, max=72, unit="pt", show_if={"mode": "auto"}),
        Option("top", "Top", "number", 10, min=0, max=200, unit="mm", show_if={"mode": "manual"}),
        Option("bottom", "Bottom", "number", 10, min=0, max=200, unit="mm", show_if={"mode": "manual"}),
        Option("left", "Left", "number", 10, min=0, max=200, unit="mm", show_if={"mode": "manual"}),
        Option("right", "Right", "number", 10, min=0, max=200, unit="mm", show_if={"mode": "manual"}),
        Option("pages", "Pages", "pages", "all", advanced=True),
        Option("uniform", "Use the same crop box on every page", "boolean", True, advanced=True, show_if={"mode": "auto"},
               help="Keeps all pages the same size."),
    ],
)
def crop(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count)
    mm = 72 / 25.4
    vis_boxes = {}
    if o.get("mode", "auto") == "auto":
        pad = float(o.get("padding", 12))
        for pno in pages:
            page = doc[pno]
            pix = page.get_pixmap(dpi=72, colorspace=pymupdf.csGRAY)
            im = Image.frombytes("L", (pix.width, pix.height), pix.samples)
            bbox = ImageOps.invert(im).point(lambda v: 255 if v > 18 else 0).getbbox()
            if not bbox:
                continue
            sx, sy = page.rect.width / pix.width, page.rect.height / pix.height
            vis_boxes[pno] = pymupdf.Rect(bbox[0] * sx - pad, bbox[1] * sy - pad, bbox[2] * sx + pad, bbox[3] * sy + pad) & page.rect
        if as_bool(o.get("uniform", True)) and vis_boxes:
            # union of boxes relative to each page; only apply when pages share the same size
            sizes = {(round(doc[p].rect.width), round(doc[p].rect.height)) for p in vis_boxes}
            if len(sizes) == 1:
                u = pymupdf.Rect(vis_boxes[next(iter(vis_boxes))])
                for r in vis_boxes.values():
                    u |= r
                vis_boxes = {p: pymupdf.Rect(u) for p in vis_boxes}
    else:
        for pno in pages:
            r = doc[pno].rect
            vis_boxes[pno] = pymupdf.Rect(r.x0 + float(o.get("left", 0)) * mm, r.y0 + float(o.get("top", 0)) * mm,
                                          r.x1 - float(o.get("right", 0)) * mm, r.y1 - float(o.get("bottom", 0)) * mm)
    changed = 0
    for pno, vr in vis_boxes.items():
        page = doc[pno]
        if vr.is_empty or vr.width < 20 or vr.height < 20:
            raise ToolError(f"The margins are too large for page {pno + 1}.")
        r = vr * page.derotation_matrix
        r.normalize()
        cp = page.cropbox_position
        r = pymupdf.Rect(r.x0 + cp.x, r.y0 + cp.y, r.x1 + cp.x, r.y1 + cp.y)
        page.set_cropbox(r & page.mediabox)
        changed += 1
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_cropped.pdf"))
    ctx.summary.update(pages=changed)


@tool(
    id="fill-form", name="Fill PDF Form", category="edit", icon="text-cursor-input",
    description="Fill in interactive form fields (text boxes, checkboxes, dropdowns) and save.",
    keywords=["form", "fields", "acroform", "application"], ui="form",
    options=[
        Option("fields", "Form fields", "formfields", {}),
        Option("flatten", "Lock the answers (flatten form)", "boolean", False, help="Makes the filled values part of the page."),
    ],
)
def fill_form(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    values = o.get("fields") or {}
    if not doc.is_form_pdf:
        raise ToolError("This PDF has no fillable form fields. Use Add Text to type on it instead.")
    filled = 0
    for page in doc:
        for w in page.widgets():
            if w.field_name not in values:
                continue
            v = values[w.field_name]
            if w.field_type in (pymupdf.PDF_WIDGET_TYPE_CHECKBOX, pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON):
                on = w.on_state()
                if w.field_type == pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON:
                    w.field_value = on if str(v) == str(on) else "Off"
                else:
                    w.field_value = on if as_bool(v) else "Off"
            else:
                w.field_value = "" if v is None else str(v)
            w.update()
            filled += 1
    if as_bool(o.get("flatten")):
        doc.bake(annots=False, widgets=True)
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_filled.pdf"))
    ctx.summary.update(fields=filled)


@tool(
    id="metadata", name="Edit Metadata", category="edit", icon="info",
    description="Change the title, author, subject and keywords stored inside the PDF.",
    keywords=["properties", "title", "author", "info"],
    options=[
        Option("title", "Title", "text", "", prefill="metadata.title"),
        Option("author", "Author", "text", "", prefill="metadata.author"),
        Option("subject", "Subject", "text", "", prefill="metadata.subject"),
        Option("keywords", "Keywords", "text", "", prefill="metadata.keywords"),
        Option("creator", "Creator application", "text", "", prefill="metadata.creator", advanced=True),
    ],
)
def metadata(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    md = dict(doc.metadata or {})
    for k in ("title", "author", "subject", "keywords", "creator"):
        if k in o:
            md[k] = o.get(k) or ""
    md.pop("format", None)
    md.pop("encryption", None)
    doc.set_metadata(md)
    save_pdf(doc, ctx.out(ctx.file_names[0] if ctx.file_names[0].lower().endswith(".pdf") else "document.pdf"))
