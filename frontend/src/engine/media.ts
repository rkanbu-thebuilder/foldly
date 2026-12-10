/** Browser helpers (OffscreenCanvas) for images and text the PDF standard fonts can't show (e.g. Tamil). */
import * as mupdf from "mupdf";
import { UserError } from "./core";
import { type Family, imageStamp, isWinAnsi, Stamp, vectorTextStamp } from "./draw";

export const hasCanvas = () => typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap !== "undefined";

// ----------------------------------------------------------------------------- static assets (fonts, OCR data)

let loader: (path: string) => Promise<Uint8Array> = async (path) => {
  const base = (globalThis as any).location?.origin ?? "";
  const res = await fetch(base + path);
  if (!res.ok) throw new UserError(`A required file could not be loaded (${path}). Check your connection and try again.`);
  return new Uint8Array(await res.arrayBuffer());
};
export const setAssetLoader = (fn: typeof loader) => (loader = fn);
const assetCache = new Map<string, Promise<Uint8Array>>();
export function asset(path: string) {
  let p = assetCache.get(path);
  if (!p) {
    p = loader(path);
    assetCache.set(path, p);
    p.catch(() => assetCache.delete(path));
  }
  return p;
}

export const TAMIL_FONT = "/fonts/NotoSansTamil-Regular.ttf";
let tamilFont: Promise<mupdf.Font> | null = null;
export const getTamilFont = () => (tamilFont ??= asset(TAMIL_FONT).then((b) => new mupdf.Font("NotoSansTamil", b)));

let faceLoaded: Promise<void> | null = null;
async function ensureCanvasFont() {
  const fonts = (globalThis as any).fonts as FontFaceSet | undefined;
  if (!fonts || typeof FontFace === "undefined") return;
  faceLoaded ??= (async () => {
    const data = await asset(TAMIL_FONT);
    const face = new FontFace("Noto Sans Tamil", data.slice().buffer);
    await face.load();
    fonts.add(face);
  })().catch(() => {});
  await faceLoaded;
}

// ----------------------------------------------------------------------------- text

const CSS_FAMILY: Record<Family, string> = {
  sans: `"Noto Sans Tamil", "Segoe UI", Arial, "Noto Sans", sans-serif`,
  serif: `Georgia, "Times New Roman", "Noto Sans Tamil", serif`,
  mono: `Consolas, "Courier New", "Noto Sans Tamil", monospace`,
};

/** Text as a stamp: vector for Latin text, a sharp (288 dpi) image for other scripts so shaping is always right. */
export async function textStamp(text: string, size: number, color: number[] = [0, 0, 0], opacity = 1, family: Family = "sans", bold = false,
  align: "left" | "center" | "right" = "left"): Promise<Stamp> {
  if (isWinAnsi(text)) return vectorTextStamp(text, size, color, opacity, family, bold, align);
  if (!hasCanvas()) throw new UserError("This text needs a browser to be drawn.");
  await ensureCanvasFont();
  const k = 4; // pixels per point
  const lines = text.split("\n");
  const font = `${bold ? "bold " : ""}${size * k}px ${CSS_FAMILY[family] ?? CSS_FAMILY.sans}`;
  const probe = new OffscreenCanvas(8, 8).getContext("2d")!;
  probe.font = font;
  const widths = lines.map((l) => probe.measureText(l).width);
  const lineH = size * 1.35 * k;
  const W = Math.ceil(Math.max(...widths) + size * 0.2 * k),
    H = Math.ceil(lineH * lines.length);
  const cv = new OffscreenCanvas(Math.max(1, W), Math.max(1, H));
  const c = cv.getContext("2d")!;
  c.font = font;
  c.fillStyle = `rgb(${color.map((v) => Math.round(v * 255)).join(",")})`;
  c.textBaseline = "alphabetic";
  lines.forEach((l, i) => {
    const x = align === "center" ? (W - widths[i]) / 2 : align === "right" ? W - widths[i] : size * 0.1 * k;
    c.fillText(l, x, i * lineH + size * 1.05 * k);
  });
  const png = new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer());
  const s = imageStamp(png, opacity);
  return new Stamp(W / k, H / k, (doc) => {
    const x = s.xobject(doc);
    return { content: `q ${W / k / s.w} 0 0 ${H / k / s.h} 0 0 cm /S0 Do Q`, resources: { XObject: { S0: x } } };
  });
}

// ----------------------------------------------------------------------------- images

/** JPEG EXIF orientation (1 = normal). */
export function jpegOrientation(b: Uint8Array): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1],
      len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) {
      const t = i + 10,
        le = b[t] === 0x49;
      const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 2 ** 24 : b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
      const ifd = t + u32(t + 4);
      const n = u16(ifd);
      for (let e = 0; e < n; e++) if (u16(ifd + 2 + e * 12) === 0x0112) return u16(ifd + 2 + e * 12 + 8);
      return 1;
    }
    if (marker === 0xda) return 1;
    i += 2 + len;
  }
  return 1;
}

export async function decodeBitmap(bytes: Uint8Array, mime: string): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(new Blob([bytes.slice()], { type: mime }), { imageOrientation: "from-image" } as any);
  } catch {
    throw new UserError("This image could not be read. Use JPG, PNG or WebP.");
  }
}

/** Draw a bitmap (optionally resized) on white and encode it. */
export async function encodeBitmap(bmp: ImageBitmap | OffscreenCanvas, w: number, h: number, type = "image/jpeg", quality = 0.9, white = true) {
  const cv = new OffscreenCanvas(w, h);
  const c = cv.getContext("2d")!;
  if (white) {
    c.fillStyle = "#fff";
    c.fillRect(0, 0, w, h);
  }
  c.imageSmoothingQuality = "high";
  c.drawImage(bmp as any, 0, 0, w, h);
  return new Uint8Array(await (await cv.convertToBlob({ type, quality })).arrayBuffer());
}

/** mupdf pixmap -> canvas (RGB or gray pixmaps without alpha, or RGBA). */
export function pixmapToCanvas(pix: mupdf.Pixmap): OffscreenCanvas {
  const w = pix.getWidth(),
    h = pix.getHeight(),
    n = pix.getNumberOfComponents() + pix.getAlpha(),
    stride = pix.getStride();
  const src = pix.getPixels();
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = y * stride + x * n,
        d = (y * w + x) * 4;
      if (n >= 3) {
        data[d] = src[s];
        data[d + 1] = src[s + 1];
        data[d + 2] = src[s + 2];
        data[d + 3] = n === 4 ? src[s + 3] : 255;
      } else {
        data[d] = data[d + 1] = data[d + 2] = src[s];
        data[d + 3] = n === 2 ? src[s + 1] : 255;
      }
    }
  const cv = new OffscreenCanvas(w, h);
  cv.getContext("2d")!.putImageData(new ImageData(data, w, h), 0, 0);
  return cv;
}

/** Resize RGB/gray pixels with the browser's high-quality scaler; returns a pixmap in `cs`. */
export async function resizePixmap(pix: mupdf.Pixmap, nw: number, nh: number, cs: mupdf.ColorSpace): Promise<mupdf.Pixmap> {
  const src = pixmapToCanvas(pix);
  const bmp = await createImageBitmap(src, { resizeWidth: nw, resizeHeight: nh, resizeQuality: "high" });
  const cv = new OffscreenCanvas(nw, nh);
  const c = cv.getContext("2d")!;
  c.drawImage(bmp, 0, 0);
  const rgba = c.getImageData(0, 0, nw, nh).data;
  const out = new mupdf.Pixmap(cs, [0, 0, nw, nh], false);
  const px = out.getPixels();
  const n = cs.getNumberOfComponents(),
    stride = out.getStride();
  for (let y = 0; y < nh; y++)
    for (let x = 0; x < nw; x++) {
      const s = (y * nw + x) * 4,
        d = y * stride + x * n;
      if (n === 1) px[d] = Math.round(0.299 * rgba[s] + 0.587 * rgba[s + 1] + 0.114 * rgba[s + 2]);
      else {
        px[d] = rgba[s];
        px[d + 1] = rgba[s + 1];
        px[d + 2] = rgba[s + 2];
      }
    }
  return out;
}
