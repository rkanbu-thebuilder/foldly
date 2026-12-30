/** LibreOffice (WebAssembly) in its own worker: Word, Excel and PowerPoint files to PDF, on this device. */
import type { Manifest } from "./office-loader";

type Report = (fraction: number, label?: string) => void;
let ready: Promise<Worker> | null = null;
let blobs: Promise<{ dir: string; wasm: string; data: string }> | null = null;
let idle = 0;
let seq = 0;

const NO_DOWNLOAD = "The converter could not be downloaded. Check your internet connection and try again.";

/** Download (first time only) and unpack. */
function files(report: Report) {
  blobs ??= (async () => {
    const res = await fetch("/office/manifest.json", { cache: "no-cache" }).catch(() => null);
    if (!res?.ok) throw new Error(NO_DOWNLOAD);
    const manifest: Manifest = await res.json();
    const loader = new Worker(new URL("./office-loader.ts", import.meta.url), { type: "module" });
    try {
      return await new Promise<{ dir: string; wasm: string; data: string }>((resolve, reject) => {
        loader.onerror = () => reject(new Error(NO_DOWNLOAD));
        loader.onmessage = ({ data: m }) => {
          if (m.error) reject(new Error(m.error === "download" || /fetch|network/i.test(m.error) ? NO_DOWNLOAD : `The converter could not be unpacked (${m.error}).`));
          else if (m.wasm) resolve({ dir: manifest.dir, wasm: URL.createObjectURL(m.wasm), data: URL.createObjectURL(m.data) });
          else {
            const mb = (n: number) => Math.round(n / 1e6);
            report((m.got / m.total) * 0.4, m.cached ? "Starting the converter" : `Getting the converter, first time only: ${mb(m.got)} of ${mb(m.total)} MB`);
          }
        };
        loader.postMessage(manifest);
      });
    } finally {
      loader.terminate();
    }
  })();
  blobs.catch(() => (blobs = null));
  return blobs;
}

/** Send one request to the converter worker and wait for its answer. */
function ask(w: Worker, message: Record<string, unknown>, done: string, transfer: Transferable[] = []): Promise<any> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const off = () => {
      w.removeEventListener("message", on);
      w.removeEventListener("error", fail);
    };
    const on = ({ data: m }: MessageEvent) => {
      if (m.id !== id || (m.type !== done && m.type !== "error")) return;
      off();
      if (m.type === done) resolve(m);
      else reject(new Error(m.error || "unknown error"));
    };
    const fail = (e: ErrorEvent) => {
      off();
      reject(new Error(e.message || "the converter stopped"));
    };
    w.addEventListener("message", on);
    w.addEventListener("error", fail);
    w.postMessage({ ...message, id }, transfer);
  });
}

function stop() {
  const r = ready;
  ready = null;
  r?.then((w) => w.terminate(), () => {});
}

export async function prepare(report: Report) {
  window.clearTimeout(idle);
  if (!window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined")
    throw new Error("This browser can't run the office converter. Please use an up-to-date Chrome, Edge, Firefox or Safari, and refresh the page.");
  ready ??= (async () => {
    const f = await files(report);
    report(0.42, "Starting the converter");
    const base = `${window.location.origin}/office/${f.dir}/`;
    // its helper threads load the script again: from memory that always works, even where nested workers can't fetch
    const res = await fetch(`${base}soffice.js`).catch(() => null);
    if (!res?.ok) throw new Error(NO_DOWNLOAD);
    const script = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: "text/javascript" }));
    const w = new Worker(`${base}convert.worker.js`);
    try {
      await ask(w, { type: "init", sofficeJs: script, sofficeWasm: f.wasm, sofficeData: f.data, sofficeWorkerJs: `${base}soffice.worker.js` }, "ready");
    } catch (e: any) {
      w.terminate();
      console.error(e);
      throw new Error("The converter could not start. It needs about 1 GB of free memory: close other tabs or apps, or try on a computer.");
    }
    return w;
  })();
  ready.catch(() => (ready = null));
  await ready;
  report(0.5);
}

export async function convert(data: Uint8Array, from: string, to: string, filterOptions: string): Promise<Uint8Array> {
  await prepare(() => {});
  const w = await ready!;
  try {
    const r = await ask(w, { type: "convert", inputData: data, inputExt: from, outputFormat: to, filterOptions: filterOptions || undefined }, "result");
    return r.data;
  } catch (e: any) {
    stop(); // start clean next time
    const text = String(e?.message ?? e);
    console.error("office converter:", text);
    // what it says for files with the old Office 97-2003 protection
    if (/password|encrypt|detection aborted/i.test(text)) throw new Error("This file is password-protected. Open it in Office, remove the password, and try again.");
    if (/memory|allocat/i.test(text)) throw new Error("This file is too big for the memory available. Close other tabs, or try on a computer.");
    throw new Error("This file could not be converted. It may be damaged, or not the type its name says.");
  } finally {
    // it holds a lot of memory: let go when it isn't being used
    window.clearTimeout(idle);
    idle = window.setTimeout(stop, 180_000);
  }
}
