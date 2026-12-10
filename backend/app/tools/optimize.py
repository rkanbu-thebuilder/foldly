import shutil

import pikepdf
import pymupdf

from ..core import Option, ToolError, as_bool, ch, human_size, open_pdf, save_pdf, stem, tool

LEVELS = {
    #            threshold, target dpi, jpeg quality
    "low": (250, 220, 85),
    "recommended": (170, 150, 72),
    "high": (120, 100, 60),
    "extreme": (85, 72, 45),
}


def _final_pass(src_path, dst_path, linearize: bool):
    """qpdf pass: object streams + recompression (+ optional fast web view)."""
    with pikepdf.open(src_path) as pdf:
        pdf.remove_unreferenced_resources()
        pdf.save(dst_path, object_stream_mode=pikepdf.ObjectStreamMode.generate, compress_streams=True,
                 recompress_flate=True, linearize=linearize)


@tool(
    id="compress", name="Compress PDF", category="optimize", icon="minimize-2",
    description="Make PDFs much smaller while keeping them sharp. Downsamples heavy images, removes waste and subsets fonts.",
    keywords=["reduce", "shrink", "smaller", "size", "optimize"],
    options=[
        Option("level", "Compression", "segmented", "recommended", choices=ch(
            ("low", "Light"), ("recommended", "Balanced"), ("high", "Strong"), ("extreme", "Extreme")),
               help="Balanced is best for most files: big savings, no visible quality loss."),
        Option("grayscale", "Convert images to grayscale", "boolean", False, advanced=True, help="Saves more space for documents where colour doesn't matter."),
        Option("custom", "Use custom image settings", "boolean", False, advanced=True),
        Option("dpi", "Image resolution", "slider", 150, min=50, max=300, step=10, unit="dpi", advanced=True, show_if={"custom": True}),
        Option("quality", "JPEG quality", "slider", 72, min=20, max=95, step=1, unit="%", advanced=True, show_if={"custom": True}),
        Option("strip_metadata", "Remove metadata and thumbnails", "boolean", True, advanced=True),
        Option("linearize", "Optimise for fast web view", "boolean", False, advanced=True),
    ],
)
def compress(ctx, files, o):
    path = files[0]
    doc = open_pdf(path, o.get("password"))
    if as_bool(o.get("custom")):
        target, quality = int(o.get("dpi") or 150), int(o.get("quality") or 72)
        threshold = int(target * 1.15)
    else:
        threshold, target, quality = LEVELS.get(o.get("level", "recommended"), LEVELS["recommended"])
    try:
        doc.rewrite_images(dpi_threshold=threshold, dpi_target=target, quality=quality, lossy=True, lossless=True,
                           bitonal=False, color=True, gray=True, set_to_gray=as_bool(o.get("grayscale")))
    except Exception:
        ctx.notes.append("Some images could not be recompressed and were kept as they were.")
    try:
        doc.subset_fonts()
    except Exception:
        pass
    if as_bool(o.get("strip_metadata", True)):
        doc.set_metadata({})
        doc.del_xml_metadata()
        doc.scrub(attached_files=False, clean_pages=False, embedded_files=False, hidden_text=False, javascript=False,
                  metadata=True, redactions=False, remove_links=False, reset_fields=False, reset_responses=False,
                  thumbnails=True, xml_metadata=True)
    tmp = ctx.out_dir / "_stage1.pdf"
    doc.save(tmp, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True, clean=True, use_objstms=1)
    doc.close()
    out = ctx.out(f"{stem(ctx.file_names[0])}_compressed.pdf")
    try:
        _final_pass(tmp, out, as_bool(o.get("linearize")))
    except Exception:
        shutil.copy(tmp, out)
    tmp.unlink(missing_ok=True)

    before, after = path.stat().st_size, out.stat().st_size
    if after >= before:
        shutil.copy(path, out)
        after = before
        ctx.notes.append("This PDF is already well optimised, so the original was kept. Try a stronger level to reduce it further.")
    saved = (1 - after / before) * 100 if before else 0
    ctx.summary.update(before=human_size(before), after=human_size(after), saved=f"{saved:.0f}%",
                       before_bytes=before, after_bytes=after)


@tool(
    id="repair", name="Repair PDF", category="optimize", icon="wrench",
    description="Recover damaged or corrupted PDFs by rebuilding their internal structure.",
    keywords=["fix", "corrupt", "broken", "recover"],
    options=[],
)
def repair(ctx, files, o):
    path = files[0]
    out = ctx.out(f"{stem(ctx.file_names[0])}_repaired.pdf")
    engine = None
    try:
        with pikepdf.open(path, password=o.get("password") or "", attempt_recovery=True) as pdf:
            pdf.save(out, object_stream_mode=pikepdf.ObjectStreamMode.generate, fix_metadata_version=True)
        engine = "qpdf"
    except pikepdf.PasswordError:
        raise ToolError("This PDF is password-protected. Enter its password to repair it.")
    except Exception:
        pass
    # second opinion: MuPDF's reconstruction often recovers what qpdf can't
    try:
        doc = pymupdf.open(out if engine else path)
        if doc.needs_pass:
            doc.authenticate(o.get("password") or "")
        pages = doc.page_count
        if pages == 0:
            raise ValueError
        tmp = ctx.out_dir / "_rep.pdf"
        doc.save(tmp, garbage=4, deflate=True, clean=True)
        doc.close()
        shutil.move(tmp, out)
        engine = (engine + " + MuPDF") if engine else "MuPDF"
    except Exception:
        if not engine:
            raise ToolError("This file is too badly damaged to recover any pages.")
        pages = pymupdf.open(out).page_count
    ctx.summary.update(pages=pages, engine=engine)


@tool(
    id="grayscale", name="PDF to Grayscale", category="optimize", icon="contrast",
    description="Convert text, images and graphics to black & white. Text stays sharp and selectable.",
    keywords=["black and white", "monochrome", "gray", "print"],
    options=[],
)
def grayscale(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    doc.recolor(1)
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_grayscale.pdf"), garbage=4)
    ctx.summary.update(pages=doc.page_count)


@tool(
    id="flatten", name="Flatten PDF", category="optimize", icon="layers",
    description="Merge form fields and annotations into the page so they can't be changed. Optionally turn pages into images.",
    keywords=["flatten form", "rasterize", "bake", "lock content"],
    options=[
        Option("mode", "Flatten", "segmented", "forms", choices=ch(("forms", "Forms & annotations"), ("raster", "Whole page to image"))),
        Option("dpi", "Image resolution", "slider", 200, min=72, max=400, step=8, unit="dpi", show_if={"mode": "raster"}),
    ],
)
def flatten(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    if o.get("mode") == "raster":
        dpi = int(o.get("dpi") or 200)
        out = pymupdf.open()
        for page in doc:
            pix = page.get_pixmap(dpi=dpi)
            np_ = out.new_page(width=page.rect.width, height=page.rect.height)
            np_.insert_image(np_.rect, stream=pix.tobytes("jpeg", jpg_quality=88))
        save_pdf(out, ctx.out(f"{stem(ctx.file_names[0])}_flattened.pdf"), garbage=4)
    else:
        doc.bake(annots=True, widgets=True)
        save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_flattened.pdf"), garbage=4)
    ctx.summary.update(pages=doc.page_count)
