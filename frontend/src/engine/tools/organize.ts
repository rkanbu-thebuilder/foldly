import * as mupdf from "mupdf";
import { asBool, isImageName, num, openPdf, PAPER, pageSize, parsePages, saveBytes, stem, UserError, type Ctx, type ToolFn } from "../core";
import { drawPageForm, newPage, pageAsForm, PageWriter } from "../draw";
import { imagesToPdf } from "./convert";

type Item = { title: string; page: number; down?: Item[] };

function writeOutline(doc: mupdf.PDFDocument, items: Item[]) {
  if (!items.length) return;
  const it = doc.outlineIterator();
  const add = (list: Item[]) => {
    for (const item of list) {
      it.insert({ title: item.title, uri: doc.formatLinkURI({ type: "Fit", chapter: 0, page: item.page, x: 0, y: 0, width: 0, height: 0, zoom: 0 }), open: false });
      if (item.down?.length) {
        it.prev();
        it.down();
        add(item.down);
        it.up();
        it.next();
      }
    }
  };
  add(items);
}

function outlineOf(doc: mupdf.Document, shift: number): Item[] {
  const walk = (list: any[] | null | undefined): Item[] =>
    (list ?? []).filter((o) => o.title).map((o) => ({ title: o.title, page: Math.max(0, (o.page ?? 0)) + shift, down: walk(o.down) }));
  try {
    return walk(doc.loadOutline());
  } catch {
    return [];
  }
}

export const merge: ToolFn = async (ctx, o) => {
  const out = new mupdf.PDFDocument();
  const outline: Item[] = [];
  const bookmarks = asBool(o.bookmarks ?? true);
  const keep = asBool(o.keep_outlines ?? true);
  for (let fi = 0; fi < ctx.files.length; fi++) {
    const f = ctx.files[fi];
    ctx.progress(fi / ctx.files.length, `Adding ${f.name}`);
    const src = isImageName(f.name) ? (await imagesToPdf([f], { page_size: "fit", compress: true })) : openPdf(f);
    const start = out.countPages();
    const map = out.newGraftMap();
    for (let i = 0; i < src.countPages(); i++) map.graftPage(-1, src, i);
    const inner = keep && !isImageName(f.name) ? outlineOf(src, start) : [];
    if (bookmarks) outline.push({ title: stem(f.name), page: start, down: inner });
    else outline.push(...inner);
    if (asBool(o.blank_between) && fi < ctx.files.length - 1) {
      const [w, h] = pageSize(out.loadPage(out.countPages() - 1));
      newPage(out, w, h);
    }
  }
  writeOutline(out, outline);
  ctx.out("merged.pdf", saveBytes(out));
  ctx.summary.pages = out.countPages();
  ctx.summary.files = ctx.files.length;
};

function copyPages(src: mupdf.PDFDocument, pages: number[]) {
  const d = new mupdf.PDFDocument();
  const map = d.newGraftMap();
  for (const p of pages) map.graftPage(-1, src, p);
  return d;
}

export const split: ToolFn = (ctx, o) => {
  const f = ctx.files[0];
  const src = openPdf(f);
  const n = src.countPages();
  const base = stem(f.name);
  const mode = o.mode ?? "ranges";
  let groups: number[][] = [];
  if (mode === "each") groups = [...Array(n).keys()].map((i) => [i]);
  else if (mode === "every") {
    const k = Math.max(1, Math.floor(num(o.every, 1)));
    for (let i = 0; i < n; i += k) groups.push([...Array(Math.min(k, n - i)).keys()].map((j) => i + j));
  } else if (mode === "size") {
    const limit = num(o.max_mb, 5) * 1024 * 1024;
    let cur: number[] = [];
    for (let i = 0; i < n; i++) {
      ctx.progress(i / n, "Measuring pages");
      const trial = [...cur, i];
      const size = saveBytes(copyPages(src, trial), "garbage=compact,compress").length;
      if (size > limit && cur.length) {
        groups.push(cur);
        cur = [i];
      } else cur = trial;
    }
    if (cur.length) groups.push(cur);
  } else {
    const spec = String(o.ranges ?? "").trim();
    if (!spec) throw new UserError("Enter the page ranges to split, e.g. 1-3, 4-8.");
    for (const part of spec.split(/[,;]/)) if (part.trim()) groups.push(parsePages(part, n));
  }
  if (groups.length === 1 && groups[0].length === n)
    throw new UserError("These settings would produce a single file identical to the original. Choose smaller ranges.");
  const width = String(groups.length).length;
  groups.forEach((g, gi) => {
    ctx.progress(gi / groups.length, "Writing files");
    const label = g.length === 1 ? `${g[0] + 1}` : `${g[0] + 1}-${g[g.length - 1] + 1}`;
    ctx.out(`${base}_${String(gi + 1).padStart(width, "0")}_p${label}.pdf`, saveBytes(copyPages(src, g)));
  });
  ctx.summary.files = groups.length;
  ctx.summary.pages = n;
};

function setRotation(doc: mupdf.PDFDocument, i: number, add: number) {
  const obj = doc.loadPage(i).getObject();
  const cur = obj.getInheritable("Rotate");
  const r = (((cur.isNull() ? 0 : cur.asNumber()) + add) % 360 + 360) % 360;
  obj.put("Rotate", r);
}

export const rotate: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const angle = Math.round(num(o.angle, 90));
  const pages = parsePages(o.pages, doc.countPages());
  for (const p of pages) setRotation(doc, p, angle);
  ctx.out(`${stem(ctx.files[0].name)}_rotated.pdf`, saveBytes(doc));
  ctx.summary.pages = pages.length;
};

export const deletePages: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const n = doc.countPages();
  const pages = parsePages(o.pages, n, false);
  if (pages.length >= n) throw new UserError("You can't delete every page. Keep at least one.");
  for (const p of [...pages].sort((a, b) => b - a)) doc.deletePage(p);
  ctx.out(`${stem(ctx.files[0].name)}_edited.pdf`, saveBytes(doc));
  ctx.summary.deleted = pages.length;
  ctx.summary.pages = doc.countPages();
};

export const extractPages: ToolFn = (ctx, o) => {
  const f = ctx.files[0];
  const doc = openPdf(f);
  const pages = parsePages(o.pages, doc.countPages(), false);
  const base = stem(f.name);
  if (asBool(o.separate)) for (const p of pages) ctx.out(`${base}_page${p + 1}.pdf`, saveBytes(copyPages(doc, [p])));
  else {
    doc.rearrangePages(pages);
    ctx.out(`${base}_extract.pdf`, saveBytes(doc));
  }
  ctx.summary.pages = pages.length;
};

export const organize: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const n = doc.countPages();
  let order: number[] = typeof o.order === "string" ? (o.order.match(/\d+/g) ?? []).map(Number) : (o.order ?? []).map(Number);
  if (!order.length) order = [...Array(n).keys()].map((i) => i + 1);
  for (const p of order) if (p < 1 || p > n) throw new UserError(`Page ${p} does not exist.`);
  for (const [k, v] of Object.entries(o.rotations ?? {})) {
    const i = Number(k) - 1;
    if (i >= 0 && i < n && Number(v) % 360) setRotation(doc, i, Number(v));
  }
  doc.rearrangePages(order.map((p) => p - 1));
  ctx.out(`${stem(ctx.files[0].name)}_organized.pdf`, saveBytes(doc));
  ctx.summary.pages = order.length;
};

export const insertBlank: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const n = doc.countPages();
  const count = Math.max(1, Math.floor(num(o.count, 1)));
  const pos = o.position ?? "after";
  if (pos === "every") {
    for (let i = n - 1; i >= 0; i--) {
      const [w, h] = pageSize(doc.loadPage(i));
      for (let c = 0; c < count; c++) newPage(doc, w, h, i + 1);
    }
  } else {
    const p = Math.floor(num(o.page, 1));
    if (p < 1 || p > n) throw new UserError(`Page ${p} does not exist. This document has ${n} pages.`);
    const [w, h] = pageSize(doc.loadPage(p - 1));
    const at = pos === "after" ? p : p - 1;
    for (let c = 0; c < count; c++) newPage(doc, w, h, at);
  }
  ctx.out(`${stem(ctx.files[0].name)}_blank_added.pdf`, saveBytes(doc));
  ctx.summary.pages = doc.countPages();
};

export const nUp: ToolFn = (ctx, o) => {
  const src = openPdf(ctx.files[0]);
  const k = Math.round(num(o.per_sheet, 4));
  const layouts: Record<number, [number, number]> = { 2: [2, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3], 16: [4, 4] };
  let [cols, rows] = layouts[k] ?? [2, 2];
  const paper = PAPER[o.paper] ?? PAPER.a4;
  const [fw, fh] = pageSize(src.loadPage(0));
  const orient = o.orientation ?? "auto";
  const landscape = orient === "auto" ? (k === 2 || k === 6) === fh >= fw : orient === "landscape";
  const [W, H] = landscape ? [Math.max(...paper), Math.min(...paper)] : [Math.min(...paper), Math.max(...paper)];
  if ((k === 2 || k === 6) && !landscape) [cols, rows] = [rows, cols];
  const margin = num(o.margin, 18),
    gap = num(o.gap, 10);
  const cw = (W - 2 * margin - (cols - 1) * gap) / cols;
  const chh = (H - 2 * margin - (rows - 1) * gap) / rows;
  const out = new mupdf.PDFDocument();
  const map = out.newGraftMap();
  const total = src.countPages();
  for (let i = 0; i < total; i += k) {
    ctx.progress(i / total, "Arranging pages");
    const sheet = newPage(out, W, H);
    const w = new PageWriter(out, sheet);
    for (let j = 0; j < k && i + j < total; j++) {
      const r = Math.floor(j / cols),
        c = j % cols;
      const cell: mupdf.Rect = [margin + c * (cw + gap), margin + r * (chh + gap), margin + c * (cw + gap) + cw, margin + r * (chh + gap) + chh];
      const placed = drawPageForm(w, pageAsForm(out, map, src, i + j), cell);
      if (asBool(o.border)) w.strokeRect(placed, [0.6, 0.6, 0.6], 0.5);
    }
    w.commit();
  }
  ctx.out(`${stem(ctx.files[0].name)}_${k}-up.pdf`, saveBytes(out));
  ctx.summary.pages = out.countPages();
  ctx.summary.source_pages = total;
};

export type { Ctx };
