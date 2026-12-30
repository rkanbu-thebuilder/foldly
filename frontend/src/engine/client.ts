/**
 * Main-thread side of the in-browser engine. Starts the worker on first use and answers its OCR requests
 * with tesseract.js (all files served from this site: /tesseract, /tessdata).
 */
import type { FileInfo, RunResult } from "../api";
import type { OcrLine } from "./core";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();
const progressListeners = new Map<number, (fraction: number, label?: string) => void>();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = async (e: MessageEvent) => {
    const m = e.data;
    if (m.progress) return progressListeners.get(m.progress.job)?.(m.progress.fraction, m.progress.label);
    if (m.main) {
      const { id, job, method, args } = m.main;
      try {
        const result = await mainHandlers[method].apply({ progress: (f, label) => progressListeners.get(job)?.(f, label) }, args);
        worker!.postMessage({ mainReply: { id, ok: true, result } });
      } catch (err: any) {
        worker!.postMessage({ mainReply: { id, ok: false, error: err?.message ?? String(err) } });
      }
      return;
    }
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.ok) p?.resolve(m.result);
    else p?.reject(new Error(m.error));
  };
  worker.onerror = (e) => {
    const err = new Error(`The PDF engine stopped unexpectedly${e.message ? ` (${e.message})` : ""}. Please refresh the page.`);
    pending.forEach((p) => p.reject(err));
    pending.clear();
    worker = null;
  };
  return worker;
}

function call<T = any>(method: string, args: any[], transfer: Transferable[] = []): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, method, args }, transfer);
  });
}

// ----------------------------------------------------------------------------- OCR on the main thread

const ocrWorkers = new Map<string, Promise<any>>();
function ocrWorker(lang: string) {
  let w = ocrWorkers.get(lang);
  if (!w) {
    w = import("tesseract.js").then(({ createWorker, OEM }) =>
      createWorker(lang, OEM.LSTM_ONLY, {
        workerPath: "/tesseract/worker.min.js",
        corePath: "/tesseract",
        langPath: "/tessdata",
        gzip: true,
        workerBlobURL: false,
      }),
    );
    w.catch(() => ocrWorkers.delete(lang));
    ocrWorkers.set(lang, w);
  }
  return w;
}

type Report = { progress: (fraction: number, label?: string) => void };

const mainHandlers: Record<string, (this: Report, ...a: any[]) => Promise<any>> = {
  async officeReady() {
    const office = await import("./office");
    return office.prepare((f, label) => this.progress(f, label));
  },
  async office(data: Uint8Array, from: string, to: string, filter: string) {
    const office = await import("./office");
    return office.convert(data, from, to, filter);
  },
  async ocr(png: Uint8Array, lang: string) {
    const w = await ocrWorker(lang);
    const { data } = await w.recognize(new Blob([png], { type: "image/png" }), {}, { blocks: true, text: false });
    // Tesseract puts zero-width joiners after Tamil virama; they break copy & search
    const clean = (t: unknown) => String(t ?? "").replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
    const box = (b: any) => [b.x0, b.y0, b.x1, b.y1];
    const lines: OcrLine[] = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs ?? [])
        for (const l of p.lines ?? []) {
          const text = clean(l.text);
          if (!text || l.confidence <= 20) continue;
          const words = (l.words ?? []).map((w: any) => ({ text: clean(w.text), bbox: box(w.bbox) })).filter((w: any) => w.text);
          lines.push({ text, bbox: box(l.bbox), words, height: l.rowAttributes?.rowHeight ?? l.rowAttributes?.row_height });
        }
    return lines;
  },
};

// ----------------------------------------------------------------------------- public API

const thumbs = new Map<string, Promise<string>>();

export const engine = {
  isLocalId: (id: string) => /^l[0-9a-z]+$/.test(id),

  async add(file: File | { name: string; bytes: Uint8Array }): Promise<FileInfo> {
    const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file.bytes;
    return call("add", [file.name, bytes], [bytes.buffer]);
  },
  info: (id: string): Promise<FileInfo> => call("info", [id]),
  password: (id: string, pw: string): Promise<FileInfo> => {
    [...thumbs.keys()].filter((k) => k.startsWith(id + ":")).forEach((k) => thumbs.delete(k));
    return call("password", [id, pw]);
  },
  bytes: (id: string): Promise<{ name: string; bytes: Uint8Array }> => call("bytes", [id]),

  /** Object URL of a rendered page (cached). */
  pageImage(id: string, page: number, width: number): Promise<string> {
    const key = `${id}:${page}:${width}`;
    let p = thumbs.get(key);
    if (!p) {
      p = call<Uint8Array>("render", [id, page, width]).then((b) => URL.createObjectURL(new Blob([b as BlobPart], { type: width > 700 ? "image/jpeg" : "image/png" })));
      p.catch(() => thumbs.delete(key));
      thumbs.set(key, p);
    }
    return p;
  },

  async run(tool: string, ids: string[], options: Record<string, any>, onProgress?: (fraction: number, label?: string) => void): Promise<RunResult> {
    const job = ++seq;
    if (onProgress) progressListeners.set(job, onProgress);
    try {
      const r = await call<any>("run", [tool, ids, options, job]);
      const files = r.files.map((f: any) => {
        const url = URL.createObjectURL(new Blob([f.bytes], { type: f.mime }));
        return { name: f.name, size: f.size, url, view: url, file_id: f.file_id, pages: f.pages };
      });
      const zipUrl = r.zip ? URL.createObjectURL(new Blob([r.zip], { type: "application/zip" })) : null;
      return {
        job: String(job),
        tool,
        files,
        download: zipUrl ?? files[0].url,
        download_name: zipUrl ? `${tool}-files.zip` : files[0].name,
        summary: r.summary,
        notes: r.notes,
        seconds: r.seconds,
      };
    } finally {
      progressListeners.delete(job);
    }
  },
};
