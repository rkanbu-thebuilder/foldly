/// <reference lib="webworker" />
/** Fetches the packed LibreOffice files (kept in the browser's cache) and unpacks them into Blobs. */
import { Decompress } from "fzstd";

type Part = { files: string[]; packed: number; size: number };
export type Manifest = { dir: string; wasm: Part; data: Part };

async function open(url: string, cache: Cache | null): Promise<Response> {
  const hit = await cache?.match(url);
  if (hit) return hit;
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error("download");
  // keep a copy for next time; a full disk only means downloading again
  const copy = res.clone();
  cache?.put(url, copy).catch(() => {});
  return res;
}

async function unpack(part: Part, base: string, cache: Cache | null, type: string, onBytes: (n: number) => void): Promise<Blob> {
  const blobs: Blob[] = [];
  let held: Uint8Array[] = [];
  let size = 0;
  const flush = () => {
    blobs.push(new Blob(held as BlobPart[]));
    held = [];
    size = 0;
  };
  const z = new Decompress((chunk) => {
    held.push(chunk.slice());
    size += chunk.length;
    if (size > 8e6) flush();
  });
  for (let i = 0; i < part.files.length; i++) {
    const reader = (await open(base + part.files[i], cache)).body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onBytes(value.length);
      z.push(value, false);
    }
  }
  z.push(new Uint8Array(0), true);
  flush();
  const blob = new Blob(blobs, { type });
  if (blob.size !== part.size) throw new Error("download");
  return blob;
}

self.onmessage = async (e: MessageEvent<Manifest>) => {
  const m = e.data;
  const base = `/office/${m.dir}/`;
  try {
    let cache: Cache | null = null;
    try {
      for (const k of await caches.keys()) if (k.startsWith("office-") && k !== `office-${m.dir}`) await caches.delete(k);
      cache = await caches.open(`office-${m.dir}`);
    } catch {
      /* private window: no cache */
    }
    const cached = !!(await cache?.match(base + m.data.files[0]));
    let got = 0;
    let told = 0;
    const total = m.wasm.packed + m.data.packed;
    const onBytes = (n: number) => {
      got += n;
      if (got - told > 4e5 || got === total) postMessage({ got: (told = got), total, cached });
    };
    const wasm = await unpack(m.wasm, base, cache, "application/wasm", onBytes);
    const data = await unpack(m.data, base, cache, "application/octet-stream", onBytes);
    postMessage({ wasm, data });
  } catch (err: any) {
    postMessage({ error: err?.message ?? String(err) });
  }
};
