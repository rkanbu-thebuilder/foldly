// Copies/downloads the files the in-browser engine needs into public/, so the site serves everything itself
// (no CDN at runtime). Safe to re-run: existing files are skipped.
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pub = join(root, "public");
const nm = join(root, "node_modules");

const copy = (from, to) => {
  mkdirSync(dirname(to), { recursive: true });
  if (!existsSync(to) || statSync(to).size !== statSync(from).size) copyFileSync(from, to);
};

// tesseract.js worker + WASM cores (LSTM builds only)
copy(join(nm, "tesseract.js/dist/worker.min.js"), join(pub, "tesseract/worker.min.js"));
for (const f of ["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"])
  copy(join(nm, "tesseract.js-core", f), join(pub, "tesseract", f));

const downloads = [
  // Noto Sans Tamil (SIL Open Font License)
  ["fonts/NotoSansTamil-Regular.ttf", "https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io/fonts/NotoSansTamil/hinted/ttf/NotoSansTamil-Regular.ttf"],
  // Tesseract LSTM models (Apache 2.0), "best" accuracy, integer-quantised for speed
  ["tessdata/eng.traineddata.gz", "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz"],
  ["tessdata/tam.traineddata.gz", "https://cdn.jsdelivr.net/npm/@tesseract.js-data/tam@1.0.0/4.0.0_best_int/tam.traineddata.gz"],
];
for (const [rel, url] of downloads) {
  const to = join(pub, rel);
  if (existsSync(to) && statSync(to).size > 10000) continue;
  process.stdout.write(`Downloading ${rel} ... `);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, Buffer.from(await res.arrayBuffer()));
  console.log(`${Math.round(statSync(to).size / 1024)} KB`);
}
console.log("Engine assets ready in public/");
