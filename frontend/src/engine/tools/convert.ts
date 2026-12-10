import * as mupdf from "mupdf";
import { asBool, mimeFor, num, openPdf, PAPER, parsePages, saveBytes, stem, UserError, type InFile, type ToolFn } from "../core";
import { decodeBitmap, encodeBitmap, getTamilFont, hasCanvas, jpegOrientation, pixmapToCanvas } from "../media";

// ----------------------------------------------------------------------------- images -> PDF

type Prepared = { bytes: Uint8Array; w: number; h: number; dpi: number };

async function prepareImages(f: InFile, compressTo?: (w: number, h: number) => [number, number] | null): Promise<Prepared[]> {
  const lower = f.name.toLowerCase();
  // TIFF (possibly multi-page) and anything the browser can't decode: let MuPDF do it
  const viaMupdf = lower.endsWith(".tif") || lower.endsWith(".tiff") || !hasCanvas();
  if (viaMupdf) {
    let doc: mupdf.Document;
    try {
      doc = mupdf.Document.openDocument(f.bytes, mimeFor(f.name));
    } catch {
      throw new UserError(`"${f.name}" is not a supported image.`);
    }
    const out: Prepared[] = [];
    for (let i = 0; i < doc.countPages(); i++) {
      if (!hasCanvas() && doc.countPages() === 1 && /\.(jpe?g|png)$/.test(lower)) {
        const img = new mupdf.Image(f.bytes);
        out.push({ bytes: f.bytes, w: img.getWidth(), h: img.getHeight(), dpi: img.getXResolution() || 96 });
        continue;
      }
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const pix = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
      const bytes = pix.asJPEG(90);
      out.push({ bytes: new Uint8Array(bytes), w: pix.getWidth(), h: pix.getHeight(), dpi: (pix.getWidth() / (b[2] - b[0])) * 72 || 96 });
    }
    return out;
  }
  const isJpeg = /\.jpe?g$/.test(lower),
    isPng = lower.endsWith(".png");
  let dpi = 96;
  try {
    if (isJpeg || isPng) dpi = new mupdf.Image(f.bytes).getXResolution() || 96;
  } catch {
    /* unreadable header: the browser decode below reports the error */
  }
  const bmp = await decodeBitmap(f.bytes, mimeFor(f.name));
  const [iw, ih] = [bmp.width, bmp.height];
  const target = compressTo?.(iw, ih) ?? null;
  // keep the original bytes when nothing needs changing (no generational loss)
  if (!target && ((isJpeg && jpegOrientation(f.bytes) === 1) || isPng)) return [{ bytes: f.bytes, w: iw, h: ih, dpi }];
  const [w, h] = target ?? [iw, ih];
  return [{ bytes: await encodeBitmap(bmp, w, h, "image/jpeg", 0.9), w, h, dpi: (dpi * w) / iw }];
}

export async function imagesToPdf(files: InFile[], o: Record<string, any>, onProgress?: (f: number) => void) {
  const out = new mupdf.PDFDocument();
  const size = o.page_size ?? "a4";
  const margin = size === "fit" ? 0 : num(o.margin, 20);
  for (let fi = 0; fi < files.length; fi++) {
    onProgress?.(fi / files.length);
    const f = files[fi];
    // page geometry depends on the image, so compute the size limit per image
    let geometry: { W: number; H: number; box: number[] } | null = null;
    const layout = (iw: number, ih: number, dpi: number) => {
      let W: number, H: number;
      if (size === "fit") [W, H] = [(iw * 72) / dpi, (ih * 72) / dpi];
      else {
        const paper = PAPER[size] ?? PAPER.a4;
        const orient = o.orientation ?? "auto";
        const land = orient === "auto" ? iw > ih : orient === "landscape";
        [W, H] = land ? [paper[1], paper[0]] : [paper[0], paper[1]];
      }
      const box = [margin, margin, W - margin, H - margin];
      return { W, H, box };
    };
    const prepared = await prepareImages(f, (iw, ih) => {
      if (!asBool(o.compress ?? true)) return null;
      const g = layout(iw, ih, 96);
      const s = Math.min((g.box[2] - g.box[0]) / iw, (g.box[3] - g.box[1]) / ih);
      const maxW = ((iw * s) / 72) * 300;
      if (size === "fit" || iw <= maxW * 1.1) return null;
      return [Math.round(maxW), Math.round((ih * maxW) / iw)];
    });
    for (const p of prepared) {
      geometry = layout(p.w, p.h, p.dpi);
      const { W, H, box } = geometry;
      const s = Math.min((box[2] - box[0]) / p.w, (box[3] - box[1]) / p.h);
      const w = p.w * s,
        h = p.h * s;
      const x = box[0] + (box[2] - box[0] - w) / 2;
      const yTop = box[1] + (box[3] - box[1] - h) / 2;
      let img: mupdf.Image;
      try {
        img = new mupdf.Image(p.bytes);
      } catch {
        throw new UserError(`"${f.name}" is not a supported image.`);
      }
      const ref = out.addImage(img);
      const page = out.addPage([0, 0, W, H], 0, { XObject: { Im0: ref } }, `q ${w} 0 0 ${h} ${x} ${H - yTop - h} cm /Im0 Do Q`);
      out.insertPage(-1, page);
    }
  }
  return out;
}

export const imageToPdf: ToolFn = async (ctx, o) => {
  if (!ctx.files.length) throw new UserError("Add at least one image.");
  const doc = await imagesToPdf(ctx.files, o, (f) => ctx.progress(f, "Adding images"));
  ctx.out(ctx.files.length === 1 ? `${stem(ctx.files[0].name)}.pdf` : "images.pdf", saveBytes(doc));
  ctx.summary.pages = doc.countPages();
};

// ----------------------------------------------------------------------------- PDF -> images

export function forEachImage(doc: mupdf.PDFDocument, pages: number[], fn: (ref: mupdf.PDFObject, page: number) => void) {
  const seen = new Set<number>();
  const visit = (res: mupdf.PDFObject, page: number, depth: number) => {
    if (res.isNull() || depth > 8) return;
    const xo = res.get("XObject");
    if (xo.isNull()) return;
    xo.forEach((ref) => {
      const key = ref.isIndirect() ? ref.asIndirect() : -1;
      if (key >= 0 && seen.has(key)) return;
      if (key >= 0) seen.add(key);
      const st = ref.get("Subtype");
      if (st.isName() && st.asName() === "Image") fn(ref, page);
      else if (st.isName() && st.asName() === "Form") visit(ref.get("Resources"), page, depth + 1);
    });
  };
  for (const p of pages) visit(doc.loadPage(p).getObject().getInheritable("Resources"), p, 0);
}

export const pdfToImage: ToolFn = async (ctx, o) => {
  const f = ctx.files[0];
  const doc = openPdf(f);
  const pages = parsePages(o.pages, doc.countPages());
  const base = stem(f.name);
  if (o.mode === "embedded") {
    const minSize = num(o.min_size, 64);
    let n = 0;
    forEachImage(doc, pages, (ref, p) => {
      let img: mupdf.Image;
      try {
        img = doc.loadImage(ref);
      } catch {
        return;
      }
      if (Math.min(img.getWidth(), img.getHeight()) < minSize || img.getImageMask()) return;
      const filter = ref.get("Filter");
      const cs = img.getColorSpace();
      const plainJpeg = filter.isName() && filter.asName() === "DCTDecode" && ref.get("SMask").isNull() && !!cs && (cs.isRGB() || cs.isGray());
      n++;
      if (plainJpeg) ctx.out(`${base}_p${p + 1}_img${n}.jpg`, new Uint8Array(ref.readRawStream().asUint8Array()));
      else {
        let pix = img.toPixmap();
        if (!pix.getColorSpace()?.isRGB() && !pix.getColorSpace()?.isGray()) pix = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, false);
        ctx.out(`${base}_p${p + 1}_img${n}.png`, new Uint8Array(pix.asPNG()));
      }
    });
    if (n === 0) throw new UserError("No embedded pictures were found on these pages.");
    ctx.summary.images = n;
    return;
  }
  const fmt = o.format ?? "jpg";
  const dpi = num(o.dpi, 150);
  const q = num(o.quality, 90);
  const width = String(doc.countPages()).length;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    ctx.progress(i / pages.length, `Page ${p + 1}`);
    const alpha = fmt === "png" && asBool(o.transparent);
    const pix = doc.loadPage(p).toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, alpha, true);
    pix.setResolution(dpi, dpi);
    const name = `${base}_page${String(p + 1).padStart(width, "0")}.${fmt}`;
    if (fmt === "png") ctx.out(name, new Uint8Array(pix.asPNG()));
    else if (fmt === "jpg") ctx.out(name, new Uint8Array(pix.asJPEG(q)));
    else {
      if (!hasCanvas()) throw new UserError("WebP export needs a modern browser.");
      const cv = pixmapToCanvas(pix);
      ctx.out(name, new Uint8Array(await (await cv.convertToBlob({ type: "image/webp", quality: q / 100 })).arrayBuffer()));
    }
    pix.destroy();
  }
  ctx.summary.images = pages.length;
  ctx.summary.dpi = dpi;
};

// ----------------------------------------------------------------------------- PDF -> text

export type Word = { text: string; rect: mupdf.Rect };

/** Words with their visible rectangles, in reading order. */
export function pageWords(page: mupdf.Page): Word[] {
  const st = page.toStructuredText("preserve-whitespace");
  const words: Word[] = [];
  let cur: Word | null = null;
  const flush = () => {
    if (cur && cur.text.trim()) words.push(cur);
    cur = null;
  };
  st.walk({
    onChar(c, _o, _f, _s, q) {
      if (/\s/.test(c)) return flush();
      const r: mupdf.Rect = [Math.min(q[0], q[4]), Math.min(q[1], q[3]), Math.max(q[2], q[6]), Math.max(q[5], q[7])];
      if (!cur) cur = { text: c, rect: r };
      else {
        cur.text += c;
        cur.rect = [Math.min(cur.rect[0], r[0]), Math.min(cur.rect[1], r[1]), Math.max(cur.rect[2], r[2]), Math.max(cur.rect[3], r[3])];
      }
    },
    endLine: flush,
  });
  flush();
  st.destroy();
  return words;
}

/** Plain text in natural reading order (blocks sorted top-to-bottom, left-to-right). */
export function pageText(page: mupdf.Page): string {
  const st = page.toStructuredText("preserve-whitespace,dehyphenate,clip");
  const data = JSON.parse(st.asJSON());
  st.destroy();
  const blocks = (data.blocks ?? []).filter((b: any) => b.type === "text");
  blocks.sort((a: any, b: any) => (Math.abs(a.bbox.y - b.bbox.y) < 3 ? a.bbox.x - b.bbox.x : a.bbox.y - b.bbox.y));
  return blocks.map((b: any) => b.lines.map((l: any) => l.text).join("\n")).join("\n");
}

function layoutText(page: mupdf.Page): string {
  const words = pageWords(page);
  if (!words.length) return "";
  const widths = words.map((w) => (w.rect[2] - w.rect[0]) / Math.max(1, [...w.text].length)).sort((a, b) => a - b);
  const charW = widths[Math.floor(widths.length / 2)] || 5;
  const lines: Word[][] = [];
  for (const w of [...words].sort((a, b) => Math.round(a.rect[3] / 3) - Math.round(b.rect[3] / 3) || a.rect[0] - b.rect[0])) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last[0].rect[3] - w.rect[3]) < 3) last.push(w);
    else lines.push([w]);
  }
  return lines
    .map((ln) => {
      let s = "";
      for (const w of ln.sort((a, b) => a.rect[0] - b.rect[0])) {
        const col = Math.floor(w.rect[0] / charW);
        s += " ".repeat(Math.max(s ? 1 : 0, col - s.length)) + w.text;
      }
      return s;
    })
    .join("\n");
}

export const pdfToText: ToolFn = (ctx, o) => {
  const f = ctx.files[0];
  const doc = openPdf(f);
  const pages = parsePages(o.pages, doc.countPages());
  const parts: string[] = [];
  let empty = 0;
  pages.forEach((p, i) => {
    ctx.progress(i / pages.length, `Page ${p + 1}`);
    const page = doc.loadPage(p);
    const t = asBool(o.layout) ? layoutText(page) : pageText(page);
    if (!t.trim()) empty++;
    if (asBool(o.separators ?? true)) parts.push(`===== Page ${p + 1} =====\n`);
    parts.push(t.trimEnd() + "\n\n");
  });
  if (empty === pages.length) throw new UserError("No text was found. This PDF looks scanned. Use OCR PDF to recognise the text.");
  const text = parts.join("").replace(/ /g, " ");
  ctx.out(`${stem(f.name)}.txt`, new TextEncoder().encode(text), "text/plain;charset=utf-8");
  ctx.summary.pages = pages.length;
  ctx.summary.characters = text.length;
};

// ----------------------------------------------------------------------------- HTML -> PDF

export const htmlToPdf: ToolFn = async (ctx, o) => {
  let html = String(o.html ?? "");
  const f = ctx.files[0];
  if (f) html = new TextDecoder().decode(f.bytes);
  if (!html.trim()) throw new UserError("Upload an HTML file or paste some HTML.");
  html = html.replace(/<script[\s\S]*?<\/script>/gi, "");
  if (/[஀-௿]/.test(html)) {
    const tamil = await getTamilFont();
    mupdf.installLoadFontFunction((_name, script) => (/tam/i.test(script ?? "") ? tamil : null));
  }
  const [W, H] = PAPER[o.paper] ?? PAPER.a4;
  const m = num(o.margin, 48);
  html = `<style>@page{margin:${m}pt} body{margin:0}</style>` + html;
  let src: mupdf.Document;
  try {
    src = mupdf.Document.openDocument(new TextEncoder().encode(html), "text/html");
    src.layout(W, H, 11);
  } catch {
    throw new UserError("This HTML could not be laid out.");
  }
  const n = Math.min(src.countPages(), 2000);
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, "pdf", "compress");
  for (let i = 0; i < n; i++) {
    ctx.progress(i / n, "Laying out pages");
    const page = src.loadPage(i);
    const dev = writer.beginPage(page.getBounds());
    page.run(dev, mupdf.Matrix.identity);
    writer.endPage();
  }
  writer.close();
  ctx.out(`${f ? stem(f.name) : "document"}.pdf`, new Uint8Array(buf.asUint8Array()));
  ctx.summary.pages = n;
};
