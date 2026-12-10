import * as mupdf from "mupdf";
import { asBool, decodeDataUrl, hexToRgb, num, openPdf, parsePages, saveBytes, stem, UserError, type ToolFn } from "../core";
import { anchorRect, type Family, imageStamp, PageWriter, rotatedSize, type Stamp } from "../draw";
import { textStamp } from "../media";

const fam = (v: any): Family => (v === "serif" || v === "mono" ? v : "sans");

export const watermark: ToolFn = async (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const opacity = Math.max(0.02, Math.min(1, num(o.opacity, 25) / 100));
  const angle = num(o.angle, 45);
  const layout = o.layout ?? "center";
  const isImage = o.kind === "image";
  let stamp: Stamp;
  if (isImage) stamp = imageStamp(decodeDataUrl(o.image), opacity);
  else {
    const text = String(o.text ?? "").trim();
    if (!text) throw new UserError("Enter the watermark text.");
    stamp = await textStamp(text, num(o.size, 60), hexToRgb(o.color, [0.85, 0.18, 0.13]), opacity, fam(o.font), asBool(o.bold ?? true));
  }
  const pages = parsePages(o.pages, doc.countPages());
  pages.forEach((pno, i) => {
    ctx.progress(i / pages.length, `Page ${pno + 1}`);
    const page = doc.loadPage(pno);
    const w = new PageWriter(doc, page);
    const [PW, PH] = w.size;
    let sw = stamp.w,
      sh = stamp.h;
    if (isImage) {
      const tw = (PW * num(o.scale, 50)) / 100;
      [sw, sh] = [tw, (stamp.h * tw) / stamp.w];
    }
    const [bw, bh] = rotatedSize(sw, sh, angle);
    if (layout === "tiled") {
      const stepX = bw + Math.max(40, sw * 0.25),
        stepY = bh + Math.max(40, sh * 1.5);
      for (let y = -bh / 2, row = 0; y < PH; y += stepY, row++)
        for (let x = -bw / 2 + (row % 2 ? stepX / 2 : 0); x < PW; x += stepX) w.stamp(stamp, [x, y, x + bw, y + bh], angle);
    } else {
      const r = layout === "corner" ? anchorRect(PW, PH, bw, bh, o.corner ?? "bottom-right", 24) : anchorRect(PW, PH, bw, bh, "center", 0);
      w.stamp(stamp, r, angle);
    }
    w.commit(!asBool(o.behind));
  });
  ctx.out(`${stem(ctx.files[0].name)}_watermarked.pdf`, saveBytes(doc));
  ctx.summary.pages = pages.length;
};

export const pageNumbers: ToolFn = async (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const pages = parsePages(o.pages, doc.countPages());
  if (asBool(o.skip_first) && pages.includes(0)) pages.splice(pages.indexOf(0), 1);
  const fmtStr = o.format === "custom" ? String(o.custom ?? "{n}") : String(o.format || "{n}");
  const start = Math.floor(num(o.start, 1));
  const size = num(o.size, 11);
  const color = hexToRgb(o.color, [0.2, 0.2, 0.2]);
  const total = pages.length + start - 1;
  for (let i = 0; i < pages.length; i++) {
    const pno = pages[i];
    const page = doc.loadPage(pno);
    const w = new PageWriter(doc, page);
    const label = fmtStr.replaceAll("{n}", String(start + i)).replaceAll("{total}", String(total));
    let pos = String(o.position ?? "bottom-center");
    if (asBool(o.mirror) && (pno + 1) % 2 === 0) pos = pos.replace("left", "@").replace("right", "left").replace("@", "right");
    const st = await textStamp(label, size, color, 1, fam(o.font));
    w.stamp(st, anchorRect(w.size[0], w.size[1], st.w, st.h, pos, num(o.margin, 28)));
    w.commit();
  }
  ctx.out(`${stem(ctx.files[0].name)}_numbered.pdf`, saveBytes(doc));
  ctx.summary.pages = pages.length;
};

export const addText: ToolFn = async (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const items = (o.items ?? []).filter((it: any) => String(it.text ?? "").trim());
  if (!items.length) throw new UserError("Click on the page to add at least one text box.");
  const writers = new Map<number, PageWriter>();
  for (const it of items) {
    const pno = Math.floor(num(it.page, 1)) - 1;
    if (pno < 0 || pno >= doc.countPages()) continue;
    let w = writers.get(pno);
    if (!w) writers.set(pno, (w = new PageWriter(doc, doc.loadPage(pno))));
    const st = await textStamp(String(it.text), num(it.size, 14), hexToRgb(it.color, [0, 0, 0]), 1, fam(it.font || o.font), asBool(it.bold));
    const x = num(it.x, 0) * w.size[0],
      y = num(it.y, 0) * w.size[1];
    w.stamp(st, [x, y, x + st.w, y + st.h]);
  }
  writers.forEach((w) => w.commit());
  ctx.out(`${stem(ctx.files[0].name)}_edited.pdf`, saveBytes(doc));
  ctx.summary.items = items.length;
};

export const sign: ToolFn = async (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const stamp = imageStamp(decodeDataUrl(o.signature), 1, true);
  const items = o.items ?? [];
  if (!items.length) throw new UserError("Click on the page to place your signature.");
  const today = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  const writers = new Map<number, PageWriter>();
  for (const it of items) {
    const pno = Math.floor(num(it.page, 1)) - 1;
    if (pno < 0 || pno >= doc.countPages()) continue;
    let w = writers.get(pno);
    if (!w) writers.set(pno, (w = new PageWriter(doc, doc.loadPage(pno))));
    const sw = num(it.w, 0.25) * w.size[0];
    const sh = (sw * stamp.h) / stamp.w;
    const x = num(it.x, 0) * w.size[0],
      y = num(it.y, 0) * w.size[1];
    w.stamp(stamp, [x, y, x + sw, y + sh]);
    if (asBool(o.date)) {
      const ds = await textStamp(today, Math.max(7, sh * 0.22), [0.2, 0.2, 0.2]);
      w.stamp(ds, [x, y + sh + 2, x + ds.w, y + sh + 2 + ds.h]);
    }
  }
  writers.forEach((w) => w.commit());
  ctx.out(`${stem(ctx.files[0].name)}_signed.pdf`, saveBytes(doc));
  ctx.summary.signatures = items.length;
};

export const crop: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const pages = parsePages(o.pages, doc.countPages());
  const mm = 72 / 25.4;
  let boxes = new Map<number, mupdf.Rect>();
  if ((o.mode ?? "auto") === "auto") {
    const pad = num(o.padding, 12);
    pages.forEach((pno, i) => {
      ctx.progress(i / pages.length, "Finding margins");
      const page = doc.loadPage(pno);
      const b = page.getBounds();
      const pix = page.toPixmap([1, 0, 0, 1, -b[0], -b[1]], mupdf.ColorSpace.DeviceGray, false, true);
      const W = pix.getWidth(),
        H = pix.getHeight(),
        stride = pix.getStride(),
        px = pix.getPixels();
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++)
          if (255 - px[y * stride + x] > 18) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
      pix.destroy();
      if (x1 < 0) return;
      const pw = b[2] - b[0],
        ph = b[3] - b[1];
      boxes.set(pno, [Math.max(0, x0 - pad), Math.max(0, y0 - pad), Math.min(pw, x1 + 1 + pad), Math.min(ph, y1 + 1 + pad)]);
    });
    if (asBool(o.uniform ?? true) && boxes.size) {
      const sizes = new Set([...boxes.keys()].map((p) => doc.loadPage(p).getBounds().map((v) => Math.round(v)).join(",")));
      if (sizes.size === 1) {
        const all = [...boxes.values()];
        const u: mupdf.Rect = [Math.min(...all.map((r) => r[0])), Math.min(...all.map((r) => r[1])), Math.max(...all.map((r) => r[2])), Math.max(...all.map((r) => r[3]))];
        boxes = new Map([...boxes.keys()].map((p) => [p, u]));
      }
    }
  } else {
    for (const pno of pages) {
      const b = doc.loadPage(pno).getBounds();
      const pw = b[2] - b[0],
        ph = b[3] - b[1];
      boxes.set(pno, [num(o.left, 0) * mm, num(o.top, 0) * mm, pw - num(o.right, 0) * mm, ph - num(o.bottom, 0) * mm]);
    }
  }
  for (const [pno, r] of boxes) {
    if (r[2] - r[0] < 20 || r[3] - r[1] < 20) throw new UserError(`The margins are too large for page ${pno + 1}.`);
    const page = doc.loadPage(pno);
    const b = page.getBounds();
    page.setPageBox("CropBox", [r[0] + b[0], r[1] + b[1], r[2] + b[0], r[3] + b[1]]);
  }
  ctx.out(`${stem(ctx.files[0].name)}_cropped.pdf`, saveBytes(doc));
  ctx.summary.pages = boxes.size;
};

export function widgetOnState(w: mupdf.PDFWidget): string | null {
  const n = w.getObject().get("AP").get("N");
  let on: string | null = null;
  if (n.isDictionary()) n.forEach((_v, k) => {
    if (String(k) !== "Off") on = String(k);
  });
  return on;
}

export const fillForm: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const values: Record<string, any> = o.fields ?? {};
  let any = false,
    filled = 0;
  for (let i = 0; i < doc.countPages(); i++) {
    for (const w of doc.loadPage(i).getWidgets()) {
      any = true;
      const name = w.getName();
      if (!(name in values)) continue;
      const v = values[name];
      const type = w.getFieldType();
      try {
        if (type === "checkbox") {
          const want = asBool(v);
          if (want !== (w.getValue() !== "Off" && w.getValue() !== "")) w.toggle();
        } else if (type === "radiobutton") {
          const on = widgetOnState(w);
          if (on && String(v) === on && w.getValue() !== on) w.toggle();
        } else if (type === "combobox" || type === "listbox") w.setChoiceValue(v == null ? "" : String(v));
        else if (type === "text") w.setTextValue(v == null ? "" : String(v));
        else continue;
        w.update();
        filled++;
      } catch {
        ctx.notes.push(`The field "${name}" could not be filled.`);
      }
    }
  }
  if (!any) throw new UserError("This PDF has no fillable form fields. Use Add Text to type on it instead.");
  if (asBool(o.flatten)) doc.bake(false, true);
  ctx.out(`${stem(ctx.files[0].name)}_filled.pdf`, saveBytes(doc));
  ctx.summary.fields = filled;
};

export const metadata: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const keys: Record<string, string> = { title: "info:Title", author: "info:Author", subject: "info:Subject", keywords: "info:Keywords", creator: "info:Creator" };
  for (const [k, meta] of Object.entries(keys)) if (k in o) doc.setMetaData(meta, String(o[k] ?? ""));
  const name = ctx.files[0].name;
  ctx.out(name.toLowerCase().endsWith(".pdf") ? name : "document.pdf", saveBytes(doc));
};
