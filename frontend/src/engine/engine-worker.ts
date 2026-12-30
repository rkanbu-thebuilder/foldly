/// <reference lib="webworker" />
/**
 * The PDF engine (loaded by worker.ts). Files live here (in this tab's memory) and never leave the device.
 * Protocol: {id, method, args} -> {id, ok, result | error}; progress and main-thread calls are separate messages.
 */
import * as mupdf from "mupdf";
import { type Ctx, type InFile, isImageName, isPdfBytes, mimeFor, UserError, zipFiles } from "./core";
import { ENGINE_TOOLS } from "./tools";

type Stored = InFile & { id: string; doc?: mupdf.Document };
const files = new Map<string, Stored>();
let counter = 0;
const newId = () => `l${Date.now().toString(36)}${(++counter).toString(36)}`;

mupdf.setLog({ error: () => {}, warning: () => {} });

function openForView(f: Stored): mupdf.Document | null {
  if (f.doc) return f.doc;
  try {
    const doc = mupdf.Document.openDocument(f.bytes, isPdfBytes(f.bytes) ? "application/pdf" : mimeFor(f.name));
    if (doc.needsPassword() && !(f.password && doc.authenticatePassword(f.password))) return doc;
    f.doc = doc;
    return doc;
  } catch {
    return null;
  }
}

function fieldInfo(doc: mupdf.PDFDocument) {
  const fields: any[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < doc.countPages(); i++)
    for (const w of doc.loadPage(i).getWidgets()) {
      const name = w.getName();
      if (seen.has(name)) continue;
      seen.add(name);
      const type = w.getFieldType();
      let on: string | null = null;
      if (type === "checkbox" || type === "radiobutton") {
        const n = w.getObject().get("AP").get("N");
        if (n.isDictionary()) n.forEach((_v, k) => String(k) !== "Off" && (on = String(k)));
      }
      let choices: string[] = [];
      try {
        if (type === "combobox" || type === "listbox") choices = w.getOptions();
      } catch {
        /* no options */
      }
      fields.push({ name, label: w.getLabel() || name, type, value: w.getValue(), choices, page: i + 1, on });
    }
  return fields;
}

function info(f: Stored) {
  const base = { id: f.id, name: f.name, size: f.bytes.length, pages: null as number | null, encrypted: false, needs_password: false, local: true };
  const isPdf = isPdfBytes(f.bytes);
  if (!isPdf) {
    if (!isImageName(f.name)) return { ...base, kind: "other" };
    const doc = openForView(f);
    return { ...base, kind: "image", pages: doc ? doc.countPages() : 1 };
  }
  let doc: mupdf.Document;
  try {
    doc = mupdf.Document.openDocument(f.bytes, "application/pdf");
  } catch {
    return { ...base, kind: "other" };
  }
  const enc = doc.getMetaData("encryption");
  const out: any = { ...base, kind: "pdf", encrypted: !!enc && enc !== "None" };
  if (doc.needsPassword() && !(f.password && doc.authenticatePassword(f.password))) return { ...out, needs_password: true };
  f.doc = doc;
  const n = doc.countPages();
  out.pages = n;
  const md: Record<string, string> = {};
  for (const k of ["title", "author", "subject", "keywords", "creator", "producer"]) {
    const v = doc.getMetaData(`info:${k[0].toUpperCase()}${k.slice(1)}`);
    if (v) md[k] = v;
  }
  out.metadata = md;
  let hasText = false;
  const sizes: [number, number][] = [];
  for (let i = 0; i < Math.min(n, 2000); i++) {
    const page = doc.loadPage(i);
    const b = page.getBounds();
    sizes.push([Math.round((b[2] - b[0]) * 10) / 10, Math.round((b[3] - b[1]) * 10) / 10]);
    if (i < 5 && !hasText) {
      const st = page.toStructuredText("");
      hasText = !!st.asText().trim();
      st.destroy();
    }
  }
  out.has_text = hasText;
  out.page_sizes = sizes;
  out.fields = doc.asPDF() ? fieldInfo(doc.asPDF()!) : [];
  return out;
}

async function normalizeImage(name: string, bytes: Uint8Array): Promise<Uint8Array> {
  // MuPDF can't decode WebP: convert it to PNG so previews and tools work
  if (!name.toLowerCase().endsWith(".webp") || typeof OffscreenCanvas === "undefined") return bytes;
  const bmp = await createImageBitmap(new Blob([bytes.slice()], { type: "image/webp" }));
  const cv = new OffscreenCanvas(bmp.width, bmp.height);
  cv.getContext("2d")!.drawImage(bmp, 0, 0);
  return new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer());
}

// ----------------------------------------------------------------------------- calls to the main thread (OCR, office converter)

let mainCall = 0;
const pendingMain = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
function callMain(job: number, method: string, ...args: any[]) {
  const id = ++mainCall;
  return new Promise((resolve, reject) => {
    pendingMain.set(id, { resolve, reject });
    postMessage({ main: { id, job, method, args } });
  });
}

// ----------------------------------------------------------------------------- handlers

const handlers: Record<string, (...a: any[]) => any> = {
  async add(name: string, bytes: Uint8Array) {
    const id = newId();
    const lower = name.toLowerCase();
    const data = lower.endsWith(".webp") ? await normalizeImage(name, bytes) : bytes;
    const f: Stored = { id, name: lower.endsWith(".webp") ? name.replace(/\.webp$/i, ".png") : name, bytes: data };
    files.set(id, f);
    return info(f);
  },
  info(id: string) {
    const f = files.get(id);
    if (!f) throw new UserError("This file is no longer open. Please add it again.");
    return info(f);
  },
  password(id: string, pw: string) {
    const f = files.get(id);
    if (!f) throw new UserError("This file is no longer open. Please add it again.");
    const doc = mupdf.Document.openDocument(f.bytes, "application/pdf");
    if (!doc.authenticatePassword(pw)) throw new UserError("That password is incorrect.");
    f.password = pw;
    f.doc = undefined;
    return info(f);
  },
  render(id: string, page: number, width: number) {
    const f = files.get(id);
    const doc = f && openForView(f);
    if (!doc) throw new UserError("Preview not available");
    const pg = doc.loadPage(Math.max(0, Math.min(doc.countPages() - 1, page - 1)));
    const b = pg.getBounds();
    const s = width / Math.max(1, b[2] - b[0]);
    const pix = pg.toPixmap([s, 0, 0, s, -b[0] * s, -b[1] * s], mupdf.ColorSpace.DeviceRGB, false, true);
    const bytes = new Uint8Array(width > 700 ? pix.asJPEG(85) : pix.asPNG());
    pix.destroy();
    return bytes;
  },
  bytes(id: string) {
    const f = files.get(id);
    if (!f) throw new UserError("This file is no longer open.");
    return { name: f.name, bytes: f.bytes.slice() };
  },
  remove(id: string) {
    files.delete(id);
  },
  async run(tool: string, ids: string[], options: Record<string, any>, job: number) {
    const fn = ENGINE_TOOLS[tool];
    if (!fn) throw new UserError("Unknown tool.");
    const input = ids.map((id) => {
      const f = files.get(id);
      if (!f) throw new UserError("A file is no longer open. Please add it again.");
      return f;
    });
    const passwords: Record<string, string> = options._passwords ?? {};
    const ctx: Ctx = {
      files: input.map((f) => ({ name: f.name, bytes: f.bytes, password: f.password ?? passwords[f.name] ?? options.password })),
      outputs: [],
      summary: {},
      notes: [],
      progress: (fraction, label) => postMessage({ progress: { job, fraction: Math.max(0, Math.min(1, fraction)), label } }),
      callMain: (method, ...args) => callMain(job, method, ...args),
      out(name, bytes, mime) {
        this.outputs.push({ name, bytes, mime });
      },
    };
    const started = performance.now();
    await fn(ctx, options);
    if (!ctx.outputs.length) throw new UserError("No output was produced.");
    // register PDF results so they can be previewed and sent to another tool
    const results = ctx.outputs.map((o) => {
      const entry: any = { name: o.name, size: o.bytes.length, bytes: o.bytes, mime: o.mime ?? mimeFor(o.name) };
      if (o.name.toLowerCase().endsWith(".pdf")) {
        const id = newId();
        const f: Stored = { id, name: o.name, bytes: o.bytes };
        if (tool === "protect") f.password = options.user_password;
        files.set(id, f);
        entry.file_id = id;
        try {
          entry.pages = tool === "protect" ? null : openForView(f)?.countPages() ?? null;
        } catch {
          entry.pages = null;
        }
      }
      return entry;
    });
    let zip: Uint8Array | null = null;
    if (results.length > 1) zip = zipFiles(results.map((r) => ({ name: r.name, bytes: r.bytes })));
    return { files: results, zip, summary: ctx.summary, notes: ctx.notes, seconds: Math.round((performance.now() - started) / 10) / 100 };
  },
};

export async function handle(e: MessageEvent) {
  const msg = e.data;
  if (msg.mainReply) {
    const p = pendingMain.get(msg.mainReply.id);
    pendingMain.delete(msg.mainReply.id);
    if (msg.mainReply.ok) p?.resolve(msg.mainReply.result);
    else p?.reject(new UserError(msg.mainReply.error));
    return;
  }
  const { id, method, args } = msg;
  try {
    const result = await handlers[method](...args);
    postMessage({ id, ok: true, result });
  } catch (err: any) {
    const message =
      err instanceof UserError ? err.message : `Something went wrong while processing this file${err?.message ? ` (${String(err.message).slice(0, 160)})` : ""}. Try Repair PDF first.`;
    if (!(err instanceof UserError)) console.error(err);
    postMessage({ id, ok: false, error: message });
  }
}
