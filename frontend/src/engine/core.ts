/** Shared helpers for the in-browser PDF engine (runs inside a Web Worker, also testable in Node). */
import * as mupdf from "mupdf";
import { zipSync } from "fflate";

/** An error whose message is safe and helpful to show to the user. */
/** A line of recognised text, in pixels of the picture that was read; height is the line's font height. */
export type OcrLine = { text: string; bbox: number[]; words?: { text: string; bbox: number[] }[]; height?: number };

export class UserError extends Error {}

export type InFile = { name: string; bytes: Uint8Array; password?: string };
export type OutFile = { name: string; bytes: Uint8Array; mime?: string };

export type Ctx = {
  files: InFile[];
  outputs: OutFile[];
  summary: Record<string, any>;
  notes: string[];
  progress: (fraction: number, label?: string) => void;
  /** call the main thread (used for OCR, which runs tesseract.js there) */
  callMain: (method: string, ...args: any[]) => Promise<any>;
  out: (name: string, bytes: Uint8Array, mime?: string) => void;
};

export type ToolFn = (ctx: Ctx, o: Record<string, any>) => void | Promise<void>;

export const stem = (name: string) => (name.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "") || "document");

export function humanSize(n: number) {
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return i === 0 ? `${n.toFixed(0)} B` : `${n.toFixed(1)} ${units[i]}`;
}

export const asBool = (v: any) => v === true || v === 1 || (typeof v === "string" && ["1", "true", "yes", "on"].includes(v.toLowerCase()));

export const num = (v: any, d: number) => {
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : d;
};

export function hexToRgb(hex: any, fallback: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return fallback;
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** '1-3, 5, 8-', 'all', 'odd', 'even', 'last' -> 0-based indices (ordered, unique). */
export function parsePages(spec: any, count: number, defaultAll = true): number[] {
  if (spec == null || (typeof spec === "string" && !spec.trim())) {
    if (defaultAll) return [...Array(count).keys()];
    throw new UserError("Please choose at least one page.");
  }
  if (Array.isArray(spec)) spec = spec.join(",");
  const s = String(spec).toLowerCase().replace(/\s+/g, "");
  if (s === "all" || s === "*") return [...Array(count).keys()];
  if (s === "odd") return [...Array(count).keys()].filter((i) => i % 2 === 0);
  if (s === "even") return [...Array(count).keys()].filter((i) => i % 2 === 1);
  const out: number[] = [];
  for (let part of s.split(/[,;]/).filter(Boolean)) {
    part = part.replace(/last|end/g, String(count));
    let rng: number[];
    const m = /^(\d*)-(\d*)$/.exec(part);
    if (m) {
      const a = m[1] ? +m[1] : 1;
      const b = m[2] ? +m[2] : count;
      rng = [];
      if (a > b) for (let p = a; p >= b; p--) rng.push(p);
      else for (let p = a; p <= b; p++) rng.push(p);
    } else if (/^\d+$/.test(part)) rng = [+part];
    else throw new UserError(`"${part}" is not a valid page range. Use something like 1-3, 5, 8-`);
    for (const p of rng) {
      if (p < 1 || p > count) throw new UserError(`Page ${p} does not exist. This document has ${count} page${count !== 1 ? "s" : ""}.`);
      if (!out.includes(p - 1)) out.push(p - 1);
    }
  }
  if (!out.length) throw new UserError("Please choose at least one page.");
  return out;
}

export function isPdfBytes(b: Uint8Array) {
  const head = new TextDecoder("latin1").decode(b.subarray(0, 1024));
  return head.includes("%PDF");
}

export function openPdf(f: InFile, password?: string): mupdf.PDFDocument {
  let doc: mupdf.Document;
  try {
    doc = mupdf.Document.openDocument(f.bytes, "application/pdf");
  } catch {
    throw new UserError(`“${f.name}” isn't a valid PDF or is badly damaged. Try Repair PDF.`);
  }
  if (doc.needsPassword()) {
    const pw = password ?? f.password;
    if (!pw || !doc.authenticatePassword(pw)) throw new UserError(`“${f.name}” is password-protected. Enter the correct password to continue.`);
  }
  const pdf = doc.asPDF();
  if (!pdf) throw new UserError(`“${f.name}” isn't a PDF.`);
  if (pdf.countPages() === 0) throw new UserError(`“${f.name}” has no pages.`);
  return pdf;
}

export const SAVE_DEFAULT = "garbage=compact,compress,objstms=yes";
export const SAVE_CLEAN = "garbage=deduplicate,compress,compress-fonts,clean,objstms=yes";

export function saveBytes(doc: mupdf.PDFDocument, options = SAVE_DEFAULT): Uint8Array {
  const buf = doc.saveToBuffer(options);
  const bytes = new Uint8Array(buf.asUint8Array()); // copy out of WASM memory
  buf.destroy();
  return bytes;
}

export function decodeDataUrl(data: any): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (!data || typeof data !== "string") throw new UserError("Please add an image.");
  const b64 = data.startsWith("data:") ? data.slice(data.indexOf(",") + 1) : data;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    throw new UserError("The image could not be read.");
  }
}

export const PAPER: Record<string, [number, number]> = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a3: [841.89, 1190.55] };

export const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp", ".gif"];
export const isImageName = (n: string) => IMAGE_EXT.some((e) => n.toLowerCase().endsWith(e));

export function mimeFor(name: string) {
  const e = name.toLowerCase().split(".").pop();
  return (
    { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp",
      tif: "image/tiff", tiff: "image/tiff", txt: "text/plain;charset=utf-8", zip: "application/zip", html: "text/html", htm: "text/html",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" } as Record<string, string>
  )[e ?? ""] ?? "application/octet-stream";
}

export const pageSize = (page: mupdf.Page) => {
  const b = page.getBounds();
  return [b[2] - b[0], b[3] - b[1]] as [number, number];
};

/** ZIP without recompression for already-compressed formats (fast), deflate for the rest. */
export function zipFiles(files: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const used = new Set<string>();
  const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  for (const f of files) {
    let name = f.name;
    for (let i = 2; used.has(name); i++) name = f.name.replace(/(\.[^.]+)?$/, `_${i}$1`);
    used.add(name);
    const stored = /\.(jpe?g|png|webp|zip)$/i.test(name);
    entries[name] = [f.bytes, { level: stored ? 0 : 6 }];
  }
  return zipSync(entries);
}
