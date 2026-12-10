/**
 * Convert PDF content to grayscale: rewrites colour operators in content streams (pages, forms, annotation
 * appearances, tiling patterns) and converts images to gray. Text and vector graphics stay vector.
 */
import * as mupdf from "mupdf";

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...`()<>[]{}/%`].map((c) => c.charCodeAt(0)));

const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const cmykGray = (c: number, m: number, y: number, k: number) => 1 - Math.min(1, 0.3 * c + 0.59 * m + 0.11 * y + k);
const f = (n: number) => String(Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000);

type Tok = { s: number; e: number; kind: "num" | "name" | "op" | "other"; v: string };

/** Rewrites one content stream. `csKind(name)` tells whether a named colour space is rgb/cmyk (convertible). */
export function grayContent(src: string, csKind: (name: string) => "rgb" | "cmyk" | "gray" | "other"): string {
  const n = src.length;
  let i = 0;
  const out: string[] = [];
  let copied = 0;
  let stack: Tok[] = [];
  // current fill / stroke colour space kinds, with q/Q state
  let fill = "gray",
    stroke = "gray";
  const saved: [string, string][] = [];

  const replace = (from: number, to: number, text: string) => {
    out.push(src.slice(copied, from), text);
    copied = to;
  };

  const skipString = () => {
    let depth = 0;
    for (; i < n; i++) {
      const c = src[i];
      if (c === "\\") i++;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) {
        i++;
        return;
      }
    }
  };

  while (i < n) {
    const c = src.charCodeAt(i);
    if (WS.has(c)) {
      i++;
      continue;
    }
    const start = i;
    const ch = src[i];
    if (ch === "%") {
      while (i < n && src[i] !== "\n" && src[i] !== "\r") i++;
      continue;
    }
    if (ch === "(") {
      skipString();
      stack.push({ s: start, e: i, kind: "other", v: "" });
      continue;
    }
    if (ch === "<") {
      if (src[i + 1] === "<") {
        // dictionary (marked content properties): skip to the matching >>
        let depth = 0;
        while (i < n) {
          if (src[i] === "<" && src[i + 1] === "<") {
            depth++;
            i += 2;
          } else if (src[i] === ">" && src[i + 1] === ">") {
            depth--;
            i += 2;
            if (depth === 0) break;
          } else if (src[i] === "(") skipString();
          else i++;
        }
      } else {
        while (i < n && src[i] !== ">") i++;
        i++;
      }
      stack.push({ s: start, e: i, kind: "other", v: "" });
      continue;
    }
    if (ch === "[" || ch === "]" || ch === "{" || ch === "}") {
      i++;
      stack.push({ s: start, e: i, kind: "other", v: ch });
      continue;
    }
    if (ch === "/") {
      i++;
      while (i < n && !WS.has(src.charCodeAt(i)) && !DELIM.has(src.charCodeAt(i))) i++;
      stack.push({ s: start, e: i, kind: "name", v: src.slice(start + 1, i) });
      continue;
    }
    while (i < n && !WS.has(src.charCodeAt(i)) && !DELIM.has(src.charCodeAt(i))) i++;
    if (i === start) {
      i++; // stray delimiter
      continue;
    }
    const word = src.slice(start, i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      stack.push({ s: start, e: i, kind: "num", v: word });
      continue;
    }
    // operator
    const nums = (k: number) => {
      const t = stack.slice(-k);
      return t.length === k && t.every((x) => x.kind === "num") ? t.map((x) => parseFloat(x.v)) : null;
    };
    const opStart = (k: number) => stack[stack.length - k].s;
    switch (word) {
      case "BI": {
        // inline image: skip binary data up to EI
        const id = src.indexOf("ID", i);
        let j = id + 3;
        while (j < n) {
          const k = src.indexOf("EI", j);
          if (k < 0) {
            j = n;
            break;
          }
          if (WS.has(src.charCodeAt(k - 1)) && (k + 2 >= n || WS.has(src.charCodeAt(k + 2)))) {
            j = k + 2;
            break;
          }
          j = k + 2;
        }
        i = j;
        break;
      }
      case "q":
        saved.push([fill, stroke]);
        break;
      case "Q":
        [fill, stroke] = saved.pop() ?? ["gray", "gray"];
        break;
      case "rg":
      case "RG": {
        const v = nums(3);
        if (v) replace(opStart(3), i, `${f(lum(v[0], v[1], v[2]))} ${word === "rg" ? "g" : "G"}`);
        if (word === "rg") fill = "gray";
        else stroke = "gray";
        break;
      }
      case "k":
      case "K": {
        const v = nums(4);
        if (v) replace(opStart(4), i, `${f(cmykGray(v[0], v[1], v[2], v[3]))} ${word === "k" ? "g" : "G"}`);
        if (word === "k") fill = "gray";
        else stroke = "gray";
        break;
      }
      case "g":
        fill = "gray";
        break;
      case "G":
        stroke = "gray";
        break;
      case "cs":
      case "CS": {
        const t = stack[stack.length - 1];
        let kind = "other";
        if (t?.kind === "name") {
          kind = t.v === "DeviceRGB" ? "rgb" : t.v === "DeviceCMYK" ? "cmyk" : t.v === "DeviceGray" ? "gray" : csKind(t.v);
          if (kind === "rgb" || kind === "cmyk") replace(t.s, i, `/DeviceGray ${word}`);
        }
        if (word === "cs") fill = kind;
        else stroke = kind;
        break;
      }
      case "sc":
      case "scn":
      case "SC":
      case "SCN": {
        const kind = word.startsWith("s") ? fill : stroke;
        if (kind === "rgb" || kind === "cmyk") {
          const k = kind === "rgb" ? 3 : 4;
          const v = nums(k);
          if (v) replace(opStart(k), i, `${f(k === 3 ? lum(v[0], v[1], v[2]) : cmykGray(v[0], v[1], v[2], v[3]))} ${word}`);
        }
        break;
      }
    }
    stack = [];
  }
  out.push(src.slice(copied));
  return out.join("");
}

// ----------------------------------------------------------------------------- whole document

const latin1 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};
const toBytes = (s: string) => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255;
  return b;
};

function csKindOf(cs: mupdf.PDFObject): "rgb" | "cmyk" | "gray" | "other" {
  if (cs.isName()) {
    const n = cs.asName();
    return n === "DeviceRGB" || n === "CalRGB" ? "rgb" : n === "DeviceCMYK" ? "cmyk" : n === "DeviceGray" ? "gray" : "other";
  }
  if (cs.isArray() && cs.length > 0) {
    const fam = cs.get(0).asName();
    if (fam === "CalRGB") return "rgb";
    if (fam === "CalGray") return "gray";
    if (fam === "ICCBased") {
      const comps = cs.get(1).get("N").asNumber();
      return comps === 3 ? "rgb" : comps === 4 ? "cmyk" : comps === 1 ? "gray" : "other";
    }
  }
  return "other";
}

export function grayscaleDocument(doc: mupdf.PDFDocument, onProgress?: (f: number) => void) {
  const done = new Set<number>();
  const once = (o: mupdf.PDFObject) => {
    if (!o.isIndirect()) return true;
    const k = o.asIndirect();
    if (done.has(k)) return false;
    done.add(k);
    return true;
  };

  const kindIn = (res: mupdf.PDFObject) => (name: string) => {
    const cs = res.isNull() ? res : res.get("ColorSpace").get(name);
    return cs.isNull() ? "other" : csKindOf(cs);
  };

  const fixImage = (ref: mupdf.PDFObject) => {
    if (!once(ref)) return;
    if (ref.get("ImageMask").isBoolean() && ref.get("ImageMask").asBoolean()) return;
    const cs = ref.get("ColorSpace");
    if (!cs.isNull() && csKindOf(cs) === "gray") return;
    let img: mupdf.Image;
    try {
      img = doc.loadImage(ref);
    } catch {
      return;
    }
    if ((img.getColorSpace()?.getNumberOfComponents() ?? 1) === 1) return;
    const pix = img.toPixmap().convertToColorSpace(mupdf.ColorSpace.DeviceGray, false);
    const filter = ref.get("Filter");
    const wasJpeg = filter.isName() && filter.asName() === "DCTDecode";
    if (wasJpeg) {
      ref.writeRawStream(pix.asJPEG(88));
      ref.put("Filter", "DCTDecode");
    } else {
      // raw gray samples; saved with Flate compression
      const w = pix.getWidth(),
        h = pix.getHeight(),
        stride = pix.getStride(),
        px = pix.getPixels();
      const raw = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) raw.set(px.subarray(y * stride, y * stride + w), y * w);
      ref.writeStream(raw);
    }
    ref.delete("DecodeParms");
    ref.delete("Decode");
    ref.put("ColorSpace", "DeviceGray");
    ref.put("BitsPerComponent", 8);
    ref.put("Width", pix.getWidth());
    ref.put("Height", pix.getHeight());
    pix.destroy();
  };

  const fixStream = (stream: mupdf.PDFObject, res: mupdf.PDFObject) => {
    try {
      const text = latin1(stream.readStream().asUint8Array());
      const outText = grayContent(text, kindIn(res));
      if (outText !== text) stream.writeStream(toBytes(outText));
    } catch {
      /* leave unreadable streams as they are */
    }
  };

  const fixResources = (res: mupdf.PDFObject, depth = 0) => {
    if (res.isNull() || depth > 10) return;
    const xo = res.get("XObject");
    if (!xo.isNull())
      xo.forEach((ref) => {
        const st = ref.get("Subtype").isName() ? ref.get("Subtype").asName() : "";
        if (st === "Image") fixImage(ref);
        else if (st === "Form" && once(ref)) {
          const r = ref.get("Resources");
          fixStream(ref, r);
          fixResources(r, depth + 1);
        }
      });
    const pat = res.get("Pattern");
    if (!pat.isNull())
      pat.forEach((p) => {
        if (p.get("PatternType").isNumber() && p.get("PatternType").asNumber() === 1 && once(p)) {
          const r = p.get("Resources");
          fixStream(p, r);
          fixResources(r, depth + 1);
        }
      });
  };

  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    onProgress?.(i / n);
    const page = doc.loadPage(i);
    const pobj = page.getObject();
    const res = pobj.getInheritable("Resources");
    // merge content streams into one (operators can be split across them) and rewrite it
    const contents = pobj.get("Contents");
    const parts: string[] = [];
    if (contents.isArray()) contents.forEach((s) => parts.push(latin1(s.readStream().asUint8Array())));
    else if (contents.isStream()) parts.push(latin1(contents.readStream().asUint8Array()));
    if (parts.length) {
      const joined = parts.join("\n");
      const out = grayContent(joined, kindIn(res));
      if (out !== joined || parts.length > 1) pobj.put("Contents", doc.addStream(toBytes(out), {}));
    }
    fixResources(res);
    // annotation appearances
    const annots = pobj.get("Annots");
    if (annots.isArray())
      annots.forEach((a) => {
        const ap = a.get("AP");
        if (ap.isNull()) return;
        for (const key of ["N", "D", "R"]) {
          const v = ap.get(key);
          const streams: mupdf.PDFObject[] = [];
          if (v.isStream()) streams.push(v);
          else if (v.isDictionary()) v.forEach((s) => s.isStream() && streams.push(s));
          for (const s of streams)
            if (once(s)) {
              const r = s.get("Resources");
              fixStream(s, r);
              fixResources(r);
            }
        }
        for (const key of ["C", "IC"]) {
          const c = a.get(key);
          if (c.isArray() && (c.length === 3 || c.length === 4)) {
            const v = [0, 1, 2, 3].slice(0, c.length).map((j) => c.get(j).asNumber());
            const g = c.length === 3 ? lum(v[0], v[1], v[2]) : cmykGray(v[0], v[1], v[2], v[3]);
            a.put(key, [g]);
          }
        }
      });
  }
}
