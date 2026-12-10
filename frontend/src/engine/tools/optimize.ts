import * as mupdf from "mupdf";
import { asBool, humanSize, num, openPdf, saveBytes, stem, UserError, type ToolFn } from "../core";
import { hasCanvas, resizePixmap } from "../media";
import { grayscaleDocument } from "../recolor";
import { forEachImage } from "./convert";

//            threshold dpi, target dpi, JPEG quality
const LEVELS: Record<string, [number, number, number]> = {
  low: [250, 220, 85],
  recommended: [170, 150, 72],
  high: [120, 100, 60],
  extreme: [85, 72, 45],
};

/** Effective resolution of each image as it is drawn (lowest dpi wins if an image is used several times). */
function imageDpis(doc: mupdf.PDFDocument) {
  const dpis = new Map<string, number>();
  const dev = new mupdf.Device({
    fillImage(image, ctm) {
      const wpt = Math.hypot(ctm[0], ctm[1]),
        hpt = Math.hypot(ctm[2], ctm[3]);
      if (wpt < 1 || hpt < 1) return;
      const w = image.getWidth(),
        h = image.getHeight();
      const dpi = Math.min(w / (wpt / 72), h / (hpt / 72));
      const key = `${w}x${h}`;
      dpis.set(key, Math.min(dpis.get(key) ?? Infinity, dpi));
    },
  });
  for (let i = 0; i < doc.countPages(); i++) {
    try {
      doc.loadPage(i).run(dev, mupdf.Matrix.identity);
    } catch {
      /* damaged page: skip */
    }
  }
  dev.close();
  return dpis;
}

async function shrinkImages(doc: mupdf.PDFDocument, threshold: number, target: number, quality: number, gray: boolean, progress: (f: number) => void) {
  const dpis = imageDpis(doc);
  const refs: mupdf.PDFObject[] = [];
  forEachImage(doc, [...Array(doc.countPages()).keys()], (ref) => refs.push(ref));
  let changed = 0,
    failed = 0;
  for (let i = 0; i < refs.length; i++) {
    progress(i / refs.length);
    const ref = refs[i];
    try {
      if (ref.get("ImageMask").isBoolean() && ref.get("ImageMask").asBoolean()) continue;
      const filter = ref.get("Filter");
      const fname = filter.isName() ? filter.asName() : filter.isArray() ? filter.get(filter.length - 1).asName() : "";
      if (["JBIG2Decode", "CCITTFaxDecode"].includes(fname)) continue;
      if (ref.get("BitsPerComponent").isNumber() && ref.get("BitsPerComponent").asNumber() === 1) continue;
      const img = doc.loadImage(ref);
      const w = img.getWidth(),
        h = img.getHeight();
      const dpi = dpis.get(`${w}x${h}`);
      if (dpi === undefined || w * h < 4096) continue;
      const srcCs = img.getColorSpace();
      const toGray = gray || (srcCs?.getNumberOfComponents() ?? 3) === 1;
      const resize = dpi > threshold;
      const needGray = gray && (srcCs?.getNumberOfComponents() ?? 1) > 1;
      // big lossless photos (scans saved as Flate) also benefit from JPEG at the same size
      const losslessPhoto = fname !== "DCTDecode" && fname !== "JPXDecode" && w * h > 250_000;
      if (!resize && !needGray && !losslessPhoto) continue;
      const cs = toGray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
      let pix = img.toPixmap();
      if (pix.getAlpha() || pix.getColorSpace()?.getName() !== cs.getName()) pix = pix.convertToColorSpace(cs, false);
      let nw = w,
        nh = h;
      if (resize) {
        const k = target / dpi;
        nw = Math.max(1, Math.round(w * k));
        nh = Math.max(1, Math.round(h * k));
        pix = hasCanvas() ? await resizePixmap(pix, nw, nh, cs) : pix.warp([[0, 0], [w, 0], [w, h], [0, h]], nw, nh);
      }
      const jpeg = pix.asJPEG(quality);
      const before = ref.readRawStream().getLength();
      if (jpeg.length >= before && !resize && !needGray) continue;
      ref.writeRawStream(jpeg);
      ref.put("Filter", "DCTDecode");
      ref.delete("DecodeParms");
      ref.delete("Decode");
      ref.put("Width", nw);
      ref.put("Height", nh);
      ref.put("ColorSpace", toGray ? "DeviceGray" : "DeviceRGB");
      ref.put("BitsPerComponent", 8);
      // shrink the transparency mask with the image
      const sm = ref.get("SMask");
      if (resize && !sm.isNull()) {
        try {
          let mpix = doc.loadImage(sm).toPixmap();
          if (mpix.getNumberOfComponents() !== 1) mpix = mpix.convertToColorSpace(mupdf.ColorSpace.DeviceGray, false);
          const mw = mpix.getWidth(),
            mh = mpix.getHeight();
          const r = hasCanvas() ? await resizePixmap(mpix, nw, nh, mupdf.ColorSpace.DeviceGray) : mpix.warp([[0, 0], [mw, 0], [mw, mh], [0, mh]], nw, nh);
          const raw = new Uint8Array(nw * nh),
            px = r.getPixels(),
            stride = r.getStride();
          for (let y = 0; y < nh; y++) raw.set(px.subarray(y * stride, y * stride + nw), y * nw);
          sm.writeStream(raw);
          sm.delete("DecodeParms");
          sm.put("Width", nw);
          sm.put("Height", nh);
          sm.put("ColorSpace", "DeviceGray");
          sm.put("BitsPerComponent", 8);
        } catch {
          /* keep the original mask */
        }
      }
      pix.destroy();
      changed++;
    } catch {
      failed++;
    }
  }
  return { changed, failed };
}

export function stripMetadata(doc: mupdf.PDFDocument, thumbnails = true) {
  const trailer = doc.getTrailer();
  trailer.delete("Info");
  const root = trailer.get("Root");
  root.delete("Metadata");
  root.delete("PieceInfo");
  if (thumbnails)
    for (let i = 0; i < doc.countPages(); i++) {
      const p = doc.loadPage(i).getObject();
      p.delete("Thumb");
      p.delete("PieceInfo");
    }
}

export const compress: ToolFn = async (ctx, o) => {
  const f = ctx.files[0];
  const doc = openPdf(f);
  let [threshold, target, quality] = LEVELS[o.level] ?? LEVELS.recommended;
  if (asBool(o.custom)) {
    target = num(o.dpi, 150);
    quality = num(o.quality, 72);
    threshold = Math.round(target * 1.15);
  }
  const { failed } = await shrinkImages(doc, threshold, target, quality, asBool(o.grayscale), (p) => ctx.progress(p * 0.85, "Optimising images"));
  if (failed) ctx.notes.push("Some images could not be recompressed and were kept as they were.");
  ctx.progress(0.88, "Optimising fonts");
  try {
    doc.subsetFonts();
  } catch {
    /* fonts that can't be subset stay as they are */
  }
  if (asBool(o.strip_metadata ?? true)) stripMetadata(doc);
  ctx.progress(0.94, "Saving");
  let out = saveBytes(doc, "garbage=deduplicate,compress,compress-fonts,compress-images,clean,objstms=yes");
  const before = f.bytes.length;
  if (out.length >= before) {
    out = f.bytes;
    ctx.notes.push("This PDF is already well optimised, so the original was kept. Try a stronger level to reduce it further.");
  }
  ctx.out(`${stem(f.name)}_compressed.pdf`, out);
  const after = out.length;
  ctx.summary.before = humanSize(before);
  ctx.summary.after = humanSize(after);
  ctx.summary.saved = `${before ? Math.round((1 - after / before) * 100) : 0}%`;
  ctx.summary.before_bytes = before;
  ctx.summary.after_bytes = after;
};

export const repair: ToolFn = (ctx) => {
  const f = ctx.files[0];
  let doc: mupdf.PDFDocument;
  try {
    doc = openPdf(f);
  } catch (e) {
    if (e instanceof UserError && /password/.test(e.message)) throw new UserError("This PDF is password-protected. Enter its password to repair it.");
    throw new UserError("This file is too badly damaged to recover any pages.");
  }
  const pages = doc.countPages();
  // re-render every page once: forces MuPDF to rebuild broken objects and drops what can't be read
  for (let i = 0; i < pages; i++) {
    try {
      doc.loadPage(i).toStructuredText("");
    } catch {
      /* unreadable page content is cleaned on save */
    }
  }
  ctx.out(`${stem(f.name)}_repaired.pdf`, saveBytes(doc, "garbage=deduplicate,compress,clean,objstms=yes"));
  ctx.summary.pages = pages;
  ctx.summary.engine = doc.wasRepaired() ? "MuPDF (rebuilt)" : "MuPDF";
};

export const grayscale: ToolFn = (ctx) => {
  const doc = openPdf(ctx.files[0]);
  grayscaleDocument(doc, (p) => ctx.progress(p, "Converting colours"));
  ctx.out(`${stem(ctx.files[0].name)}_grayscale.pdf`, saveBytes(doc, "garbage=deduplicate,compress,objstms=yes"));
  ctx.summary.pages = doc.countPages();
};

export const flatten: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const n = doc.countPages();
  if (o.mode === "raster") {
    const dpi = num(o.dpi, 200);
    const out = new mupdf.PDFDocument();
    for (let i = 0; i < n; i++) {
      ctx.progress(i / n, `Page ${i + 1}`);
      const page = doc.loadPage(i);
      const b = page.getBounds();
      const [W, H] = [b[2] - b[0], b[3] - b[1]];
      const pix = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, false, true);
      const ref = out.addImage(new mupdf.Image(pix.asJPEG(88)));
      out.insertPage(-1, out.addPage([0, 0, W, H], 0, { XObject: { Im0: ref } }, `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`));
      pix.destroy();
    }
    ctx.out(`${stem(ctx.files[0].name)}_flattened.pdf`, saveBytes(out));
  } else {
    doc.bake(true, true);
    ctx.out(`${stem(ctx.files[0].name)}_flattened.pdf`, saveBytes(doc));
  }
  ctx.summary.pages = n;
};
