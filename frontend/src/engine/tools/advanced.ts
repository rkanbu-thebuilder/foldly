import * as mupdf from "mupdf";
import { asBool, num, openPdf, parsePages, saveBytes, stem, UserError, type ToolFn } from "../core";
import { baseFont, drawPageForm, newPage, pageAsForm, PageWriter, simpleFontRef, winAnsi } from "../draw";
import { getTamilFont, textStamp } from "../media";
import { pageText, pageWords, type Word } from "./convert";

// ----------------------------------------------------------------------------- OCR

export type OcrLine = { text: string; bbox: [number, number, number, number] };

/** Invisible, searchable text over each recognised line (Latin via Helvetica, Tamil via Noto Sans Tamil). */
async function addTextLayer(doc: mupdf.PDFDocument, page: mupdf.PDFPage, lines: { text: string; rect: mupdf.Rect }[]) {
  if (!lines.length) return;
  const w = new PageWriter(doc, page);
  const helv = baseFont("sans");
  const helvName = w.addFont(simpleFontRef(doc, "sans", false));
  const needTamil = lines.some((l) => [...l.text].some((c) => winAnsi(c) < 0));
  const tamil = needTamil ? await getTamilFont() : null;
  const tamilName = tamil ? w.addFont(docTamil(doc, tamil)) : "";
  let content = "BT 3 Tr\n";
  for (const { text, rect } of lines) {
    const h = rect[3] - rect[1];
    const fs = Math.max(4, h * 0.82);
    // runs of characters per font
    const runs: { font: string; hex: string }[] = [];
    let adv = 0;
    for (const ch of text) {
      const b = winAnsi(ch);
      let font: string, code: string;
      if (b >= 0) {
        font = helvName;
        code = Math.max(0x20, b).toString(16).padStart(2, "0");
        adv += helv.advanceGlyph(helv.encodeCharacter(b === 0x20 ? 32 : ch.codePointAt(0)!));
      } else if (tamil) {
        const gid = tamil.encodeCharacter(ch.codePointAt(0)!);
        if (!gid) continue;
        font = tamilName;
        code = gid.toString(16).padStart(4, "0");
        adv += tamil.advanceGlyph(gid);
      } else continue;
      const last = runs[runs.length - 1];
      if (last && last.font === font) last.hex += code;
      else runs.push({ font, hex: code });
    }
    if (!runs.length || adv <= 0) continue;
    const tz = ((rect[2] - rect[0]) / (adv * fs)) * 100;
    content += `${tz.toFixed(2)} Tz ${fs.toFixed(2)} 0 0 ${(-fs).toFixed(2)} ${rect[0].toFixed(2)} ${(rect[3] - h * 0.2).toFixed(2)} Tm\n`;
    for (const r of runs) content += `/${r.font} 1 Tf <${r.hex}> Tj\n`;
  }
  content += "ET";
  w.raw(content);
  w.commit();
}

const tamilRefs = new WeakMap<mupdf.PDFDocument, mupdf.PDFObject>();
function docTamil(doc: mupdf.PDFDocument, font: mupdf.Font) {
  let r = tamilRefs.get(doc);
  if (!r) tamilRefs.set(doc, (r = doc.addFont(font)));
  return r;
}

export const ocr: ToolFn = async (ctx, o) => {
  const f = ctx.files[0];
  const doc = openPdf(f);
  const pages = parsePages(o.pages, doc.countPages());
  const lang = !o.language || o.language === "auto" || o.language === "rapid" ? "eng" : String(o.language);
  const dpi = num(o.quality, 250);
  const force = asBool(o.force);
  const todo = pages.filter((p) => force || !pageText(doc.loadPage(p)).trim());
  for (let i = 0; i < todo.length; i++) {
    const p = todo[i];
    ctx.progress(i / todo.length, `Reading page ${p + 1} of ${doc.countPages()}`);
    const page = doc.loadPage(p);
    const s = dpi / 72;
    const pix = page.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true);
    const png = new Uint8Array(pix.asPNG());
    pix.destroy();
    const lines: OcrLine[] = await ctx.callMain("ocr", png, lang);
    await addTextLayer(doc, page, lines.map((l) => ({ text: l.text, rect: [l.bbox[0] / s, l.bbox[1] / s, l.bbox[2] / s, l.bbox[3] / s] as mupdf.Rect })));
  }
  ctx.summary.ocr_pages = todo.length;
  if (!todo.length) ctx.notes.push("Every page already had selectable text, so no OCR was needed. Turn on 'Re-OCR pages' to force it.");
  const base = stem(f.name);
  const output = o.output ?? "pdf";
  if (output === "pdf" || output === "both") ctx.out(`${base}_ocr.pdf`, saveBytes(doc));
  if (output === "txt" || output === "both") {
    const text = pages.map((p) => `===== Page ${p + 1} =====\n` + pageText(doc.loadPage(p))).join("\n\n").replace(/ /g, " ");
    ctx.out(`${base}_ocr.txt`, new TextEncoder().encode(text), "text/plain;charset=utf-8");
  }
  ctx.summary.pages = pages.length;
};

// ----------------------------------------------------------------------------- compare

/** Myers diff of two string arrays -> opcodes like Python's difflib (equal / delete / insert / replace). */
export function diffOps(a: string[], b: string[]) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf),
    B = b.slice(pre, b.length - suf);
  const N = A.length,
    M = B.length,
    max = N + M;
  const keep: [number, number][] = []; // matched (i, j) pairs inside the middle part
  if (N && M) {
    const off = max + 1;
    let v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = false;
    const LIMIT = 4000; // beyond this many edits, treat the middle as fully replaced
    for (let d = 0; d <= Math.min(max, LIMIT) && !found; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && A[x] === B[y]) {
          x++;
          y++;
        }
        v[off + k] = x;
        if (x >= N && y >= M) {
          found = true;
          break;
        }
      }
    }
    if (found) {
      let x = N,
        y = M;
      for (let d = trace.length - 1; d > 0; d--) {
        const vv = trace[d];
        const k = x - y;
        const prevK = k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1]) ? k + 1 : k - 1;
        const px = vv[off + prevK],
          py = px - prevK;
        while (x > px && y > py) keep.push([--x, --y]);
        x = px;
        y = py;
      }
      while (x > 0 && y > 0) keep.push([--x, --y]);
      keep.reverse();
    }
  }
  // build opcodes
  const ops: [string, number, number, number, number][] = [];
  if (pre) ops.push(["equal", 0, pre, 0, pre]);
  let i = 0,
    j = 0;
  const push = (tag: string, i1: number, i2: number, j1: number, j2: number) => {
    if (i1 === i2 && j1 === j2) return;
    ops.push([tag, i1 + pre, i2 + pre, j1 + pre, j2 + pre]);
  };
  for (const [ki, kj] of keep) {
    if (ki > i || kj > j) push(ki > i && kj > j ? "replace" : ki > i ? "delete" : "insert", i, ki, j, kj);
    push("equal", ki, ki + 1, kj, kj + 1);
    i = ki + 1;
    j = kj + 1;
  }
  if (i < N || j < M) push(i < N && j < M ? "replace" : i < N ? "delete" : "insert", i, N, j, M);
  if (suf) ops.push(["equal", a.length - suf, a.length, b.length - suf, b.length]);
  const matches = pre + suf + keep.length;
  return { ops, ratio: a.length + b.length ? (2 * matches) / (a.length + b.length) : 1 };
}

async function sideBySide(ctx: Parameters<ToolFn>[0], a: mupdf.PDFDocument, b: mupdf.PDFDocument, headline: string) {
  const out = new mupdf.PDFDocument();
  const ma = out.newGraftMap(),
    mb = out.newGraftMap();
  const gap = 24,
    head = 40;
  const n = Math.max(a.countPages(), b.countPages());
  const labels = [await textStamp(("Original: " + ctx.files[0].name).slice(0, 80), 10, [0.3, 0.3, 0.3]),
    await textStamp(("Changed: " + ctx.files[1].name).slice(0, 80), 10, [0.3, 0.3, 0.3])];
  const none = await textStamp("(no page)", 12, [0.6, 0.6, 0.6]);
  const hl = await textStamp(headline, 9, [0.4, 0.4, 0.4]);
  for (let i = 0; i < n; i++) {
    ctx.progress(0.7 + (0.3 * i) / n, "Building comparison");
    const fa = i < a.countPages() ? pageAsForm(out, ma, a, i) : null;
    const fb = i < b.countPages() ? pageAsForm(out, mb, b, i) : null;
    const wa = fa?.w ?? fb!.w,
      wb = fb?.w ?? fa!.w;
    const W = wa + wb + gap * 3,
      H = Math.max(fa?.h ?? 0, fb?.h ?? 0) + head + gap;
    const page = newPage(out, W, H);
    const w = new PageWriter(out, page);
    let x = gap;
    for (const [idx, form, width] of [[0, fa, wa], [1, fb, wb]] as const) {
      const lab = labels[idx];
      w.stamp(lab, [x, 26 - lab.h * 0.8, x + lab.w, 26 + lab.h * 0.2]);
      if (form) {
        const r: mupdf.Rect = [x, head, x + form.w, head + form.h];
        drawPageForm(w, form, r);
        w.strokeRect(r, [0.8, 0.8, 0.8], 0.5);
      } else w.stamp(none, [x, head + 18, x + none.w, head + 18 + none.h]);
      x += width + gap;
    }
    if (i === 0) w.stamp(hl, [gap, H - 8 - hl.h, gap + hl.w, H - 8]);
    w.commit();
  }
  ctx.out("comparison.pdf", saveBytes(out));
}

export const compare: ToolFn = async (ctx, o) => {
  const a = openPdf(ctx.files[0]),
    b = openPdf(ctx.files[1]);
  if (o.mode === "visual") return compareVisual(ctx, a, b, num(o.sensitivity, 40));
  const words = (doc: mupdf.PDFDocument) => {
    const out: (Word & { page: number })[] = [];
    for (let p = 0; p < doc.countPages(); p++) for (const w of pageWords(doc.loadPage(p))) out.push({ ...w, page: p });
    return out;
  };
  ctx.progress(0.05, "Reading text");
  const wa = words(a),
    wb = words(b);
  if (!wa.length && !wb.length) throw new UserError("Neither PDF has selectable text. Use the Visual mode, or run OCR first.");
  const norm = asBool(o.ignore_case) ? (s: string) => s.toLowerCase() : (s: string) => s;
  ctx.progress(0.3, "Comparing");
  const { ops, ratio } = diffOps(wa.map((w) => norm(w.text)), wb.map((w) => norm(w.text)));
  const red = [0.94, 0.27, 0.27],
    green = [0.13, 0.77, 0.37];
  const writersA = new Map<number, PageWriter>(),
    writersB = new Map<number, PageWriter>();
  const mark = (doc: mupdf.PDFDocument, ws: Map<number, PageWriter>, w: Word & { page: number }, color: number[]) => {
    let pw = ws.get(w.page);
    if (!pw) ws.set(w.page, (pw = new PageWriter(doc, doc.loadPage(w.page))));
    pw.fillRect(w.rect, color, 0.35);
  };
  let removed = 0,
    added = 0;
  for (const [tag, i1, i2, j1, j2] of ops) {
    if (tag === "replace" || tag === "delete") for (const w of wa.slice(i1, i2)) (mark(a, writersA, w, red), removed++);
    if (tag === "replace" || tag === "insert") for (const w of wb.slice(j1, j2)) (mark(b, writersB, w, green), added++);
  }
  writersA.forEach((w) => w.commit());
  writersB.forEach((w) => w.commit());
  await sideBySide(ctx, a, b, `Removed words: ${removed}  ·  Added words: ${added}`);
  ctx.summary.removed = removed;
  ctx.summary.added = added;
  ctx.summary.similarity = `${(ratio * 100).toFixed(1)}%`;
};

async function compareVisual(ctx: Parameters<ToolFn>[0], a: mupdf.PDFDocument, b: mupdf.PDFDocument, sensitivity: number) {
  const n = Math.max(a.countPages(), b.countPages());
  const threshold = Math.max(4, 110 - sensitivity);
  const s = 100 / 72,
    cell = 24,
    grow = 4;
  let changed = 0;
  const common = Math.min(a.countPages(), b.countPages());
  for (let i = 0; i < common; i++) {
    ctx.progress((0.7 * i) / common, `Comparing page ${i + 1}`);
    const pa = a.loadPage(i).toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceGray, false, true);
    const pbPage = b.loadPage(i);
    const pb = pbPage.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceGray, false, true);
    const W = pb.getWidth(),
      H = pb.getHeight(),
      AW = pa.getWidth(),
      AH = pa.getHeight();
    const A = pa.getPixels().slice(),
      B = pb.getPixels().slice();
    const as = pa.getStride(),
      bs = pb.getStride();
    const diff = new Uint8Array(W * H);
    let anyDiff = false;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const ax = Math.min(AW - 1, Math.floor((x * AW) / W)),
          ay = Math.min(AH - 1, Math.floor((y * AH) / H));
        if (Math.abs(A[ay * as + ax] - B[y * bs + x]) > threshold) {
          diff[y * W + x] = 1;
          anyDiff = true;
        }
      }
    pa.destroy();
    pb.destroy();
    if (!anyDiff) continue;
    changed++;
    const w = new PageWriter(b, pbPage);
    for (let cy = 0; cy < H; cy += cell)
      for (let cx = 0; cx < W; cx += cell) {
        let hit = false;
        for (let y = Math.max(0, cy - grow); y < Math.min(H, cy + cell + grow) && !hit; y++)
          for (let x = Math.max(0, cx - grow); x < Math.min(W, cx + cell + grow); x++)
            if (diff[y * W + x]) {
              hit = true;
              break;
            }
        if (hit) w.fillRect([cx / s, cy / s, (cx + cell) / s, (cy + cell) / s], [0.94, 0.27, 0.27], 0.25);
      }
    w.commit();
  }
  await sideBySide(ctx, a, b, `Pages with visual changes: ${changed} of ${n}`);
  ctx.summary.changed_pages = changed;
  ctx.summary.pages = n;
}
