/// <reference lib="webworker" />
/**
 * Web Worker entry. MuPDF's WebAssembly takes a moment to load, and messages that arrive meanwhile would be lost,
 * so they are queued here until the engine is ready.
 */
const queue: MessageEvent[] = [];
let handle: ((e: MessageEvent) => void) | null = null;
self.onmessage = (e) => (handle ? handle(e) : queue.push(e));

import("./engine-worker").then(
  (m) => {
    handle = m.handle;
    queue.splice(0).forEach(m.handle);
  },
  (err) => {
    const error = `The PDF engine couldn't start in this browser (${err?.message ?? err}). Please update your browser and try again.`;
    for (const e of queue.splice(0)) if (e.data?.id) postMessage({ id: e.data.id, ok: false, error });
    handle = (e) => e.data?.id && postMessage({ id: e.data.id, ok: false, error });
  },
);
