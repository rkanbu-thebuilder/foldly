import * as mupdf from "mupdf";
import { asBool, hexToRgb, openPdf, parsePages, saveBytes, stem, UserError, type ToolFn } from "../core";
import { PageWriter } from "../draw";
import { textStamp } from "../media";
import { stripMetadata } from "./optimize";

const PATTERNS: Record<string, string> = {
  email: String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`,
  phone: String.raw`(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)[\s.-]?)?\d{3,5}[\s.-]?\d{3,5}(?:[\s.-]?\d{2,4})?(?!\w)`,
  url: String.raw`(?:https?://|www\.)[^\s<>"']+`,
  card: String.raw`(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)`,
  aadhaar: String.raw`(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)`,
  pan: String.raw`\b[A-Z]{5}\d{4}[A-Z]\b`,
  date: String.raw`\b(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2})\b`,
};

// PDF permission bits (PDF 1.7, table 22); the high bits must be set
const PERM = { print: 4, modify: 8, copy: 16, annotate: 32, form: 256, accessibility: 512, assemble: 1024, printHq: 2048 };

export const protect: ToolFn = (ctx, o) => {
  const userPw = String(o.user_password ?? "");
  if (!userPw) throw new UserError("Enter a password.");
  const doc = openPdf(ctx.files[0]);
  let ownerPw = String(o.owner_password ?? "");
  if (!ownerPw) {
    const rnd = crypto.getRandomValues(new Uint8Array(18));
    ownerPw = btoa(String.fromCharCode(...rnd)).replace(/[+/=]/g, "x");
  }
  if (/,/.test(userPw + ownerPw)) throw new UserError("Passwords can't contain commas. Please choose another password.");
  let bits = PERM.accessibility;
  if (asBool(o.allow_print ?? true)) bits |= PERM.print | PERM.printHq;
  if (asBool(o.allow_copy ?? true)) bits |= PERM.copy;
  if (asBool(o.allow_modify)) bits |= PERM.modify | PERM.assemble;
  if (asBool(o.allow_annotate ?? true)) bits |= PERM.annotate | PERM.form;
  const p = (0xfffff0c0 | bits) >> 0;
  const method = o.encryption === "aes128" ? "aes-128" : "aes-256";
  const out = saveBytes(doc, `encrypt=${method},user-password=${userPw},owner-password=${ownerPw},permissions=${p},garbage=compact,compress`);
  ctx.out(`${stem(ctx.files[0].name)}_protected.pdf`, out);
  ctx.summary.encryption = method === "aes-256" ? "AES-256" : "AES-128";
};

export const unlock: ToolFn = (ctx, o) => {
  const f = ctx.files[0];
  const doc = openPdf(f, o.password || f.password);
  const enc = doc.getMetaData("encryption");
  if (!enc || enc === "None") throw new UserError("This PDF isn't password-protected. There's nothing to unlock.");
  ctx.out(`${stem(f.name)}_unlocked.pdf`, saveBytes(doc, "decrypt,garbage=compact,compress,objstms=yes"));
};

function removeJavaScript(doc: mupdf.PDFDocument) {
  const root = doc.getTrailer().get("Root");
  const names = root.get("Names");
  if (!names.isNull()) names.delete("JavaScript");
  const oa = root.get("OpenAction");
  if (oa.isDictionary() && oa.get("S").isName() && oa.get("S").asName() === "JavaScript") root.delete("OpenAction");
  root.delete("AA");
  for (let i = 0; i < doc.countPages(); i++) {
    const p = doc.loadPage(i).getObject();
    p.delete("AA");
    const annots = p.get("Annots");
    if (annots.isArray())
      annots.forEach((a) => {
        a.delete("AA");
        const act = a.get("A");
        if (act.isDictionary() && act.get("S").isName() && ["JavaScript", "Launch"].includes(act.get("S").asName())) a.delete("A");
      });
  }
}

function removeAttachments(doc: mupdf.PDFDocument) {
  const names = doc.getTrailer().get("Root").get("Names");
  if (!names.isNull()) names.delete("EmbeddedFiles");
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    for (const a of page.getAnnotations()) if (a.getType() === "FileAttachment") page.deleteAnnotation(a);
  }
}

export const redact: ToolFn = async (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const terms = String(o.terms ?? "").split(/[\r\n]+/).map((t) => t.trim()).filter(Boolean);
  const patterns = (o.presets ?? []).filter((p: string) => p in PATTERNS).map((p: string) => new RegExp(PATTERNS[p], "g"));
  if (String(o.regex ?? "").trim()) {
    try {
      patterns.push(new RegExp(o.regex, "g"));
    } catch (e: any) {
      throw new UserError(`The custom pattern is not valid: ${e.message}`);
    }
  }
  const areas: any[] = o.areas ?? [];
  if (!terms.length && !patterns.length && !areas.length) throw new UserError("Tell me what to redact: type words, pick a category, or drag boxes on the page.");
  const fill = hexToRgb(o.color, [0, 0, 0]);
  const label = String(o.label ?? "").trim();
  const labelColor = fill[0] + fill[1] + fill[2] < 1.5 ? [1, 1, 1] : [0, 0, 0];
  const pages = parsePages(o.pages, doc.countPages());
  let count = 0,
    textless = 0;
  for (let k = 0; k < pages.length; k++) {
    const pno = pages[k];
    ctx.progress(k / pages.length, `Page ${pno + 1}`);
    const page = doc.loadPage(pno);
    const st = page.toStructuredText("");
    const text = st.asText();
    st.destroy();
    if (!text.trim()) textless++;
    const found = new Set(terms);
    for (const re of patterns)
      for (const m of text.matchAll(re)) {
        const s = m[0].trim();
        if (s && !s.includes("\n") && s.length >= 3) found.add(s);
      }
    const rects: mupdf.Rect[] = [];
    for (const s of found)
      for (const hit of page.search(s, {}))
        for (const q of hit) rects.push([Math.min(q[0], q[4]), Math.min(q[1], q[3]), Math.max(q[2], q[6]), Math.max(q[5], q[7])]);
    const b = page.getBounds();
    const W = b[2] - b[0],
      H = b[3] - b[1];
    for (const a of areas) {
      if (Math.floor(Number(a.page)) - 1 !== pno) continue;
      rects.push([b[0] + a.x * W, b[1] + a.y * H, b[0] + (a.x + a.w) * W, b[1] + (a.y + a.h) * H]);
    }
    if (!rects.length) continue;
    for (const r of rects) page.createAnnotation("Redact").setRect(r);
    page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
    // our own boxes, so colour and label are exactly what the user chose
    const w = new PageWriter(doc, page);
    for (const r of rects) {
      const vr: mupdf.Rect = [r[0] - b[0], r[1] - b[1], r[2] - b[0], r[3] - b[1]];
      w.fillRect(vr, fill);
      if (label) {
        const h = vr[3] - vr[1];
        const ls = await textStamp(label, Math.max(4, h * 0.6), labelColor, 1, "sans", true);
        const pad = h * 0.15;
        w.stamp(ls, [vr[0] + pad, vr[1] + pad, vr[2] - pad, vr[3] - pad]);
      }
    }
    w.commit();
    count += rects.length;
  }
  if (count === 0) {
    if (textless === pages.length)
      throw new UserError("This PDF looks scanned (no selectable text), so words can't be found. Run OCR first, or drag boxes over the areas to remove.");
    throw new UserError("Nothing matching was found, so nothing was redacted.");
  }
  if (asBool(o.clean ?? true)) {
    stripMetadata(doc);
    removeJavaScript(doc);
    removeAttachments(doc);
  }
  ctx.out(`${stem(ctx.files[0].name)}_redacted.pdf`, saveBytes(doc, "garbage=deduplicate,compress,clean,objstms=yes"));
  ctx.summary.redactions = count;
};

export const sanitize: ToolFn = (ctx, o) => {
  const doc = openPdf(ctx.files[0]);
  const infoKeys = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"];
  const before = infoKeys.filter((k) => doc.getMetaData(`info:${k}`)).length;
  if (asBool(o.metadata ?? true)) stripMetadata(doc, false);
  if (asBool(o.thumbnails ?? true))
    for (let i = 0; i < doc.countPages(); i++) doc.loadPage(i).getObject().delete("Thumb");
  if (asBool(o.javascript ?? true)) removeJavaScript(doc);
  if (asBool(o.attachments ?? true)) removeAttachments(doc);
  if (asBool(o.links))
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.loadPage(i);
      for (const l of page.getLinks()) page.deleteLink(l);
    }
  ctx.out(`${stem(ctx.files[0].name)}_clean.pdf`, saveBytes(doc, "garbage=deduplicate,compress,clean,objstms=yes"));
  ctx.summary.removed_fields = asBool(o.metadata ?? true) ? before : 0;
};
