import math
import re

import pymupdf

from ..core import Option, ToolError, ch, open_pdf, parse_pages, save_pdf, stem, tool, as_bool

PAPER = {"a4": pymupdf.paper_rect("a4"), "letter": pymupdf.paper_rect("letter"), "legal": pymupdf.paper_rect("legal"), "a3": pymupdf.paper_rect("a3")}
PAPER_CHOICES = ch(("a4", "A4"), ("letter", "Letter"), ("legal", "Legal"), ("a3", "A3"))


@tool(
    id="merge", name="Merge PDF", category="organize", icon="combine",
    description="Combine several PDFs (or images) into one document, in the order you choose.",
    accept=[".pdf", ".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp"], min_files=2, max_files=50, ui="files",
    keywords=["combine", "join", "append"],
    options=[
        Option("bookmarks", "Add a bookmark for each file", "boolean", True, advanced=True,
               help="Creates a clickable outline entry at the start of every merged file."),
        Option("keep_outlines", "Keep the original bookmarks", "boolean", True, advanced=True),
        Option("blank_between", "Insert a blank page between files", "boolean", False, advanced=True,
               help="Useful for double-sided printing."),
    ],
)
def merge(ctx, files, o):
    out = pymupdf.open()
    toc = []
    for path, name in zip(files, ctx.file_names):
        src = open_pdf(path, o.get("_passwords", {}).get(name))
        start = out.page_count
        out.insert_pdf(src)
        if as_bool(o.get("bookmarks", True)):
            toc.append([1, stem(name), start + 1])
        if as_bool(o.get("keep_outlines", True)):
            lvl_shift = 1 if as_bool(o.get("bookmarks", True)) else 0
            for lvl, title, page, *_ in src.get_toc(simple=False):
                if page > 0:
                    toc.append([lvl + lvl_shift, title, page + start])
        if as_bool(o.get("blank_between")) and path != files[-1]:
            r = out[-1].rect
            out.new_page(width=r.width, height=r.height)
        src.close()
    if toc:
        # set_toc requires the first entry to be level 1 and no level jumps > 1
        fixed, prev = [], 0
        for lvl, title, page in toc:
            lvl = min(lvl, prev + 1)
            fixed.append([lvl, title, page])
            prev = lvl
        out.set_toc(fixed)
    save_pdf(out, ctx.out("merged.pdf"), garbage=4)
    ctx.summary.update(pages=out.page_count, files=len(files))


@tool(
    id="split", name="Split PDF", category="organize", icon="scissors",
    description="Split a PDF into several files by page ranges, every N pages, or one file per page.",
    keywords=["separate", "divide", "break"], ui="pages", output_label="ZIP",
    options=[
        Option("mode", "Split by", "segmented", "ranges", choices=ch(("ranges", "Custom ranges"), ("every", "Every N pages"), ("each", "Each page"), ("size", "Max file size"))),
        Option("ranges", "Ranges", "text", "", placeholder="e.g. 1-3, 4-8, 9-", show_if={"mode": "ranges"},
               help="Each range becomes its own PDF.", required=True),
        Option("every", "Pages per file", "number", 2, min=1, max=1000, show_if={"mode": "every"}),
        Option("max_mb", "Maximum size per file", "number", 5, min=0.1, max=500, step=0.5, unit="MB", show_if={"mode": "size"}),
    ],
)
def split(ctx, files, o):
    src = open_pdf(files[0], o.get("password"))
    n = src.page_count
    base = stem(ctx.file_names[0])
    mode = o.get("mode", "ranges")
    groups: list[list[int]] = []
    if mode == "each":
        groups = [[i] for i in range(n)]
    elif mode == "every":
        k = max(1, int(o.get("every") or 1))
        groups = [list(range(i, min(i + k, n))) for i in range(0, n, k)]
    elif mode == "size":
        limit = float(o.get("max_mb") or 5) * 1024 * 1024
        cur: list[int] = []
        for i in range(n):
            trial = cur + [i]
            d = pymupdf.open()
            d.insert_pdf(src, from_page=trial[0], to_page=trial[-1])
            size = len(d.tobytes(garbage=3, deflate=True))
            d.close()
            if size > limit and cur:
                groups.append(cur)
                cur = [i]
            else:
                cur = trial
        if cur:
            groups.append(cur)
    else:
        spec = (o.get("ranges") or "").strip()
        if not spec:
            raise ToolError("Enter the page ranges to split, e.g. 1-3, 4-8.")
        for part in re.split(r"[,;]", spec):
            if part.strip():
                groups.append(parse_pages(part, n))
    if len(groups) == 1 and len(groups[0]) == n:
        raise ToolError("These settings would produce a single file identical to the original. Choose smaller ranges.")
    width = len(str(len(groups)))
    for gi, g in enumerate(groups, 1):
        d = pymupdf.open()
        for p in g:
            d.insert_pdf(src, from_page=p, to_page=p)
        label = f"{g[0] + 1}" if len(g) == 1 else f"{g[0] + 1}-{g[-1] + 1}"
        save_pdf(d, ctx.out(f"{base}_{str(gi).zfill(width)}_p{label}.pdf"))
        d.close()
    ctx.summary.update(files=len(groups), pages=n)


@tool(
    id="rotate", name="Rotate PDF", category="organize", icon="rotate-cw",
    description="Rotate all pages or only the ones you pick. Rotation is lossless.",
    ui="pages", keywords=["turn", "orientation"],
    options=[
        Option("angle", "Rotation", "segmented", 90, choices=ch((90, "90° right"), (180, "180°"), (270, "90° left"))),
        Option("pages", "Pages", "pages", "all", help="Click thumbnails to choose pages. Leave as 'all' to rotate everything."),
    ],
)
def rotate(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    angle = int(o.get("angle") or 90)
    pages = parse_pages(o.get("pages"), doc.page_count)
    for p in pages:
        page = doc[p]
        page.set_rotation((page.rotation + angle) % 360)
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_rotated.pdf"))
    ctx.summary.update(pages=len(pages))


@tool(
    id="delete-pages", name="Delete Pages", category="organize", icon="trash-2",
    description="Remove the pages you don't need.", ui="pages", keywords=["remove", "cut"],
    options=[Option("pages", "Pages to delete", "pages", "", required=True, help="Click thumbnails or type ranges like 2, 5-7.")],
)
def delete_pages(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count, default_all=False)
    if len(pages) >= doc.page_count:
        raise ToolError("You can't delete every page. Keep at least one.")
    doc.delete_pages(sorted(pages))
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_edited.pdf"), garbage=4)
    ctx.summary.update(deleted=len(pages), pages=doc.page_count)


@tool(
    id="extract-pages", name="Extract Pages", category="organize", icon="file-output",
    description="Pull selected pages out into a new PDF, or into separate files.", ui="pages",
    keywords=["select", "pick", "save pages"],
    options=[
        Option("pages", "Pages to extract", "pages", "", required=True),
        Option("separate", "Save each page as its own file", "boolean", False),
    ],
)
def extract_pages(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    pages = parse_pages(o.get("pages"), doc.page_count, default_all=False)
    base = stem(ctx.file_names[0])
    if as_bool(o.get("separate")):
        for p in pages:
            d = pymupdf.open()
            d.insert_pdf(doc, from_page=p, to_page=p)
            save_pdf(d, ctx.out(f"{base}_page{p + 1}.pdf"))
    else:
        doc.select(pages)
        save_pdf(doc, ctx.out(f"{base}_extract.pdf"), garbage=4)
    ctx.summary.update(pages=len(pages))


@tool(
    id="organize", name="Organize Pages", category="organize", icon="layout-grid",
    description="Drag and drop to reorder pages, rotate or remove them, all in one visual editor.",
    ui="organize", keywords=["reorder", "rearrange", "sort", "move", "reverse"],
    options=[
        Option("order", "Page order", "order", "", help="Generated by the visual editor."),
        Option("rotations", "Rotations", "hidden", {}),
    ],
)
def organize(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    n = doc.page_count
    order = o.get("order")
    if isinstance(order, str):
        order = [int(x) for x in re.findall(r"\d+", order)]
    order = order or list(range(1, n + 1))
    idx = []
    for p in order:
        if not 1 <= int(p) <= n:
            raise ToolError(f"Page {p} does not exist.")
        idx.append(int(p) - 1)
    rotations = o.get("rotations") or {}
    if isinstance(rotations, dict):
        for k, v in rotations.items():
            i = int(k) - 1
            if 0 <= i < n and int(v) % 360:
                doc[i].set_rotation((doc[i].rotation + int(v)) % 360)
    doc.select(idx)
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_organized.pdf"), garbage=4)
    ctx.summary.update(pages=len(idx))


@tool(
    id="insert-blank", name="Insert Blank Pages", category="organize", icon="file-plus",
    description="Add empty pages at any position, matching the size of the neighbouring page.",
    keywords=["add page", "empty page"],
    options=[
        Option("position", "Insert", "select", "after", choices=ch(("after", "After page"), ("before", "Before page"), ("every", "After every page"))),
        Option("page", "Page number", "number", 1, min=1, show_if={"position": ["after", "before"]}),
        Option("count", "How many blank pages", "number", 1, min=1, max=100),
    ],
)
def insert_blank(ctx, files, o):
    doc = open_pdf(files[0], o.get("password"))
    n = doc.page_count
    count = max(1, int(o.get("count") or 1))
    pos = o.get("position", "after")
    if pos == "every":
        for i in range(n - 1, -1, -1):
            r = doc[i].rect
            for _ in range(count):
                doc.new_page(i + 1, width=r.width, height=r.height)
    else:
        p = int(o.get("page") or 1)
        if not 1 <= p <= n:
            raise ToolError(f"Page {p} does not exist. This document has {n} pages.")
        ref = doc[p - 1].rect
        at = p if pos == "after" else p - 1
        for _ in range(count):
            doc.new_page(at, width=ref.width, height=ref.height)
    save_pdf(doc, ctx.out(f"{stem(ctx.file_names[0])}_blank_added.pdf"))
    ctx.summary.update(pages=doc.page_count)


@tool(
    id="n-up", name="Pages per Sheet (N-up)", category="organize", icon="grid-2x2",
    description="Print-friendly layout: put 2, 4, 6, 9 or 16 pages on each sheet.",
    keywords=["nup", "booklet", "handout", "print"],
    options=[
        Option("per_sheet", "Pages per sheet", "segmented", 4, choices=ch((2, "2"), (4, "4"), (6, "6"), (9, "9"), (16, "16"))),
        Option("paper", "Sheet size", "select", "a4", choices=PAPER_CHOICES),
        Option("orientation", "Orientation", "segmented", "auto", choices=ch(("auto", "Auto"), ("portrait", "Portrait"), ("landscape", "Landscape"))),
        Option("margin", "Margin", "number", 18, min=0, max=72, unit="pt", advanced=True),
        Option("gap", "Gap between pages", "number", 10, min=0, max=72, unit="pt", advanced=True),
        Option("border", "Draw a thin border around each page", "boolean", False, advanced=True),
    ],
)
def n_up(ctx, files, o):
    src = open_pdf(files[0], o.get("password"))
    k = int(o.get("per_sheet") or 4)
    layouts = {2: (2, 1), 4: (2, 2), 6: (3, 2), 9: (3, 3), 16: (4, 4)}
    cols, rows = layouts.get(k, (2, 2))
    paper = PAPER.get(o.get("paper", "a4"), PAPER["a4"])
    orient = o.get("orientation", "auto")
    first = src[0].rect
    if orient == "auto":
        # 2-up of portrait pages looks best on landscape
        landscape = (k in (2, 6)) == (first.height >= first.width)
    else:
        landscape = orient == "landscape"
    W, H = (max(paper.width, paper.height), min(paper.width, paper.height)) if landscape else (min(paper.width, paper.height), max(paper.width, paper.height))
    if k in (2, 6) and not landscape:
        cols, rows = rows, cols
    margin, gap = float(o.get("margin", 18)), float(o.get("gap", 10))
    cw = (W - 2 * margin - (cols - 1) * gap) / cols
    chh = (H - 2 * margin - (rows - 1) * gap) / rows
    out = pymupdf.open()
    for i in range(0, src.page_count, k):
        sheet = out.new_page(width=W, height=H)
        for j in range(k):
            if i + j >= src.page_count:
                break
            r, c = divmod(j, cols)
            cell = pymupdf.Rect(margin + c * (cw + gap), margin + r * (chh + gap), margin + c * (cw + gap) + cw, margin + r * (chh + gap) + chh)
            sheet.show_pdf_page(cell, src, i + j)
            if as_bool(o.get("border")):
                pr = src[i + j].rect
                s = min(cell.width / pr.width, cell.height / pr.height)
                w, h = pr.width * s, pr.height * s
                rr = pymupdf.Rect(cell.x0 + (cell.width - w) / 2, cell.y0 + (cell.height - h) / 2, 0, 0)
                rr.x1, rr.y1 = rr.x0 + w, rr.y0 + h
                sheet.draw_rect(rr, color=(0.6, 0.6, 0.6), width=0.5)
    save_pdf(out, ctx.out(f"{stem(ctx.file_names[0])}_{k}-up.pdf"), garbage=4)
    ctx.summary.update(pages=out.page_count, source_pages=src.page_count)
