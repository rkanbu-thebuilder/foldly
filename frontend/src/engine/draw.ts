/**
 * Drawing in *visible* page coordinates (what the user sees, top-left origin), correct on rotated pages too.
 * Everything is written as small PDF content streams and Form XObjects, so text stays vector and selectable.
 */
import * as mupdf from "mupdf";
import { UserError } from "./core";

type M = mupdf.Matrix;
type R = mupdf.Rect;
const { concat, invert, scale, translate, rotate } = mupdf.Matrix;

const fmt = (n: number) => (Math.abs(n) < 1e-6 ? "0" : String(Math.round(n * 10000) / 10000));
const mat = (m: M) => m.map(fmt).join(" ");
const rgb = (c: number[]) => c.map(fmt).join(" ");

// ----------------------------------------------------------------------------- fonts

export type Family = "sans" | "serif" | "mono";
const BASE14: Record<Family, [string, string]> = {
  sans: ["Helvetica", "Helvetica-Bold"],
  serif: ["Times-Roman", "Times-Bold"],
  mono: ["Courier", "Courier-Bold"],
};
const fontCache = new Map<string, mupdf.Font>();
export function baseFont(family: Family = "sans", bold = false) {
  const name = (BASE14[family] ?? BASE14.sans)[bold ? 1 : 0];
  let f = fontCache.get(name);
  if (!f) fontCache.set(name, (f = new mupdf.Font(name)));
  return f;
}

const CP1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89,
  0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};
/** WinAnsi byte for a character, or -1 if the standard fonts can't show it. */
export function winAnsi(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (c === 0xa0) return 0x20;
  if ((c >= 0x20 && c < 0x7f) || (c >= 0xa1 && c <= 0xff)) return c;
  return CP1252[c] ?? -1;
}
export const isWinAnsi = (s: string) => [...s].every((ch) => ch === "\n" || winAnsi(ch) >= 0);

export function textWidth(text: string, size: number, family: Family = "sans", bold = false) {
  const f = baseFont(family, bold);
  let w = 0;
  for (const ch of text) w += f.advanceGlyph(f.encodeCharacter(ch.codePointAt(0)!));
  return w * size;
}

const hexBytes = (s: string) => "<" + [...s].map((ch) => Math.max(0x20, winAnsi(ch)).toString(16).padStart(2, "0")).join("") + ">";

const docFonts = new WeakMap<mupdf.PDFDocument, Map<string, mupdf.PDFObject>>();
export function simpleFontRef(doc: mupdf.PDFDocument, family: Family, bold: boolean) {
  let m = docFonts.get(doc);
  if (!m) docFonts.set(doc, (m = new Map()));
  const key = `${family}-${bold}`;
  let ref = m.get(key);
  if (!ref) m.set(key, (ref = doc.addSimpleFont(baseFont(family, bold), "Latin")));
  return ref;
}

// ----------------------------------------------------------------------------- stamps (Form XObjects)

/** Something drawable: a Form XObject of size w x h (points), created once per document. */
export class Stamp {
  private perDoc = new WeakMap<mupdf.PDFDocument, mupdf.PDFObject>();
  constructor(
    public w: number,
    public h: number,
    private build: (doc: mupdf.PDFDocument) => { content: string; resources: Record<string, any> },
  ) {}
  xobject(doc: mupdf.PDFDocument) {
    let x = this.perDoc.get(doc);
    if (!x) {
      const { content, resources } = this.build(doc);
      x = doc.addStream(content, { Type: "XObject", Subtype: "Form", BBox: [0, 0, this.w, this.h], Resources: resources });
      this.perDoc.set(doc, x);
    }
    return x;
  }
}

const gs = (doc: mupdf.PDFDocument, opacity: number) => doc.addObject({ Type: "ExtGState", ca: opacity, CA: opacity });

/** Vector text with the standard PDF fonts (Latin text). Multi-line supported. */
export function vectorTextStamp(text: string, size: number, color: number[] = [0, 0, 0], opacity = 1, family: Family = "sans", bold = false, align: "left" | "center" | "right" = "left") {
  const lines = text.split("\n");
  const lineH = size * 1.2;
  const widths = lines.map((l) => textWidth(l, size, family, bold));
  const w = Math.max(1, Math.max(...widths) + size * 0.1);
  const h = Math.max(1, lineH * lines.length);
  return new Stamp(w, h, (doc) => {
    let c = `q /GS0 gs ${rgb(color)} rg BT /F0 ${fmt(size)} Tf\n`;
    let px = 0,
      py = 0;
    lines.forEach((line, i) => {
      const x = align === "center" ? (w - widths[i]) / 2 : align === "right" ? w - widths[i] : 0;
      const y = h - (i * lineH + size * 0.93);
      c += `${fmt(x - px)} ${fmt(y - py)} Td ${hexBytes(line)} Tj\n`;
      px = x;
      py = y;
    });
    c += "ET Q";
    return { content: c, resources: { Font: { F0: simpleFontRef(doc, family, bold) }, ExtGState: { GS0: gs(doc, opacity) } } };
  });
}

/** Image stamp; `trim` crops away transparent borders (signatures). */
export function imageStamp(bytes: Uint8Array, opacity = 1, trim = false) {
  let img: mupdf.Image;
  try {
    img = new mupdf.Image(bytes);
  } catch {
    throw new UserError("The image could not be read. Use PNG or JPG.");
  }
  const iw = img.getWidth(),
    ih = img.getHeight();
  let [x0, y0, x1, y1] = [0, 0, iw, ih];
  if (trim) {
    const mask = img.getMask();
    if (mask) {
      const pix = mask.toPixmap();
      const px = pix.getPixels(),
        n = pix.getNumberOfComponents() + pix.getAlpha(),
        stride = pix.getStride();
      let minx = iw, miny = ih, maxx = -1, maxy = -1;
      for (let y = 0; y < pix.getHeight(); y++)
        for (let x = 0; x < pix.getWidth(); x++)
          if (px[y * stride + x * n] > 10) {
            if (x < minx) minx = x;
            if (x > maxx) maxx = x;
            if (y < miny) miny = y;
            if (y > maxy) maxy = y;
          }
      if (maxx >= 0) [x0, y0, x1, y1] = [minx, miny, maxx + 1, maxy + 1];
      pix.destroy();
    }
  }
  const w = x1 - x0,
    h = y1 - y0;
  // 1 image pixel = 1 unit; callers scale it to the size they want
  return new Stamp(w, h, (doc) => ({
    content: `q /GS0 gs ${iw} 0 0 ${ih} ${-x0} ${-(ih - y1)} cm /Im0 Do Q`,
    resources: { XObject: { Im0: doc.addImage(img) }, ExtGState: { GS0: gs(doc, opacity) } },
  }));
}

// ----------------------------------------------------------------------------- geometry

export function rotatedSize(w: number, h: number, angle: number): [number, number] {
  const a = (((angle % 180) + 180) % 180) * (Math.PI / 180);
  return [Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)), Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))];
}

/** position like 'top-left', 'center', 'bottom-right' inside a page of size W x H (visible). */
export function anchorRect(W: number, H: number, w: number, h: number, position: string, margin: number): R {
  let [v, hz] = position.split("-");
  if (position === "center") [v, hz] = ["middle", "center"];
  const x = hz === "left" ? margin : hz === "right" ? W - w - margin : (W - w) / 2;
  const y = v === "top" ? margin : v === "bottom" ? H - h - margin : (H - h) / 2;
  return [x, y, x + w, y + h];
}

// ----------------------------------------------------------------------------- writing onto pages

let nameCounter = 0;

/** Collects drawing operations for one page and writes them in one go (over or under the existing content). */
export class PageWriter {
  private ops: string[] = [];
  private xobjects = new Map<string, mupdf.PDFObject>();
  private states = new Map<string, mupdf.PDFObject>();
  private fonts = new Map<string, mupdf.PDFObject>();
  readonly toPdf: M; // visible -> PDF user space
  readonly size: [number, number];

  constructor(private doc: mupdf.PDFDocument, private page: mupdf.PDFPage) {
    this.toPdf = invert(page.getTransform());
    const b = page.getBounds();
    this.size = [b[2] - b[0], b[3] - b[1]];
  }

  private name(prefix: string) {
    return `${prefix}${(++nameCounter).toString(36)}`;
  }

  /** Draw a stamp into a visible rectangle, rotated counter-clockwise by `angle`, keeping its proportions. */
  stamp(stamp: Stamp, rect: R, angle = 0) {
    const [rw, rh] = rotatedSize(stamp.w, stamp.h, angle);
    const s = Math.min((rect[2] - rect[0]) / rw, (rect[3] - rect[1]) / rh);
    const cx = (rect[0] + rect[2]) / 2,
      cy = (rect[1] + rect[3]) / 2;
    let m: M = [1, 0, 0, -1, -stamp.w / 2, stamp.h / 2]; // form space (y-up) -> centred, y-down
    m = concat(m, scale(s, s));
    m = concat(m, rotate(-angle));
    m = concat(m, translate(cx, cy));
    this.form(stamp.xobject(this.doc), concat(m, this.toPdf));
  }

  /** Draw a Form XObject with a matrix that maps its space to PDF user space of this page. */
  form(xobj: mupdf.PDFObject, m: M) {
    const n = this.name("Fx");
    this.xobjects.set(n, xobj);
    this.ops.push(`q ${mat(m)} cm /${n} Do Q`);
  }

  fillRect(rect: R, color: number[], opacity = 1) {
    const r = mupdf.Rect.transform(rect, this.toPdf);
    const g = this.name("Gs");
    this.states.set(g, gs(this.doc, opacity));
    this.ops.push(`q /${g} gs ${rgb(color)} rg ${fmt(r[0])} ${fmt(r[1])} ${fmt(r[2] - r[0])} ${fmt(r[3] - r[1])} re f Q`);
  }

  strokeRect(rect: R, color: number[], width = 0.5) {
    const r = mupdf.Rect.transform(rect, this.toPdf);
    this.ops.push(`q ${rgb(color)} RG ${fmt(width)} w ${fmt(r[0])} ${fmt(r[1])} ${fmt(r[2] - r[0])} ${fmt(r[3] - r[1])} re S Q`);
  }

  /** Raw content (in visible coordinates) with fonts registered via addFont(). */
  raw(content: string) {
    this.ops.push(`q ${mat(this.toPdf)} cm ${content} Q`);
  }
  addFont(ref: mupdf.PDFObject) {
    for (const [k, v] of this.fonts) if (v === ref) return k;
    const n = this.name("Ft");
    this.fonts.set(n, ref);
    return n;
  }

  get empty() {
    return this.ops.length === 0;
  }

  commit(overlay = true) {
    if (!this.ops.length) return;
    const pobj = this.page.getObject();
    let res = pobj.get("Resources");
    if (res.isNull()) {
      const inh = pobj.getInheritable("Resources");
      res = inh.isNull() ? this.doc.newDictionary() : inh;
      pobj.put("Resources", res);
    }
    const sub = (key: string, items: Map<string, mupdf.PDFObject>) => {
      if (!items.size) return;
      let d = res.get(key);
      if (d.isNull()) {
        d = this.doc.newDictionary();
        res.put(key, d);
      }
      for (const [k, v] of items) d.put(k, v);
    };
    sub("XObject", this.xobjects);
    sub("ExtGState", this.states);
    sub("Font", this.fonts);

    const body = this.ops.join("\n");
    const contents = this.doc.newArray();
    const old = pobj.get("Contents");
    const pushOld = () => {
      if (old.isArray()) old.forEach((v) => contents.push(v));
      else if (!old.isNull()) contents.push(old);
    };
    if (overlay) {
      contents.push(this.doc.addStream("q\n", {}));
      pushOld();
      contents.push(this.doc.addStream(`\nQ\n${body}\n`, {}));
    } else {
      contents.push(this.doc.addStream(`q\n${body}\nQ\n`, {}));
      pushOld();
    }
    pobj.put("Contents", contents);
    this.ops = [];
  }
}

// ----------------------------------------------------------------------------- pages as forms (n-up, compare)

function readContents(pobj: mupdf.PDFObject): Uint8Array {
  const c = pobj.get("Contents");
  const parts: Uint8Array[] = [];
  const add = (s: mupdf.PDFObject) => {
    if (s.isStream()) {
      parts.push(new Uint8Array(s.readStream().asUint8Array()));
      parts.push(new Uint8Array([10]));
    }
  };
  if (c.isArray()) c.forEach((v) => add(v));
  else add(c);
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export type PageForm = { xobj: mupdf.PDFObject; ctm: M; w: number; h: number };

/** Copy a source page into `dst` as a Form XObject. ctm maps its space to the source page's visible space. */
export function pageAsForm(dst: mupdf.PDFDocument, map: mupdf.PDFGraftMap, src: mupdf.PDFDocument, index: number): PageForm {
  const sp = src.loadPage(index);
  const pobj = sp.getObject();
  const box = pobj.getInheritable("CropBox").isNull() ? pobj.getInheritable("MediaBox") : pobj.getInheritable("CropBox");
  const bbox = [0, 1, 2, 3].map((i) => box.get(i).asNumber());
  const res = pobj.getInheritable("Resources");
  const xobj = dst.addStream(readContents(pobj), {
    Type: "XObject", Subtype: "Form", BBox: bbox, Resources: res.isNull() ? {} : map.graftObject(res),
  });
  const b = sp.getBounds();
  return { xobj, ctm: sp.getTransform(), w: b[2] - b[0], h: b[3] - b[1] };
}

/** Draw a page form into a visible rectangle of `writer`'s page, keeping proportions and centring it. */
export function drawPageForm(writer: PageWriter, pf: PageForm, rect: R) {
  const s = Math.min((rect[2] - rect[0]) / pf.w, (rect[3] - rect[1]) / pf.h);
  const x = rect[0] + ((rect[2] - rect[0]) - pf.w * s) / 2;
  const y = rect[1] + ((rect[3] - rect[1]) - pf.h * s) / 2;
  let m = concat(pf.ctm, scale(s, s));
  m = concat(m, translate(x, y));
  writer.form(pf.xobj, concat(m, writer.toPdf));
  return [x, y, x + pf.w * s, y + pf.h * s] as R;
}

/** A new blank page of the given visible size, appended (or inserted at `at`). */
export function newPage(doc: mupdf.PDFDocument, w: number, h: number, at = -1) {
  const obj = doc.addPage([0, 0, w, h], 0, {}, "");
  doc.insertPage(at, obj);
  return doc.loadPage(at < 0 ? doc.countPages() - 1 : at);
}
