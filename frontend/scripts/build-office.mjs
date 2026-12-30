// Prepares LibreOffice (WebAssembly) for the site: Office -> PDF runs on the visitor's device with it.
// Takes the published build, drops what a converter never uses, adds fonts for Indian languages,
// compresses everything and cuts it into pieces that static hosts accept (Cloudflare: 25 MB a file).
// Safe to re-run: it does nothing when public/office is up to date.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, gunzipSync, zstdCompressSync } from "node:zlib";

const RECIPE = 3; // raise after changing what goes in
const PKG = "https://registry.npmjs.org/@matbee/libreoffice-converter/-/libreoffice-converter-2.7.2.tgz";
const SHA512 = "eb64bcb8b885bf06d7882bb721f90ed5c0e34f2656532e6794cb13ae68f797e1b9cdfe5f41c829bf37d10d1f7021df9b76e6abaefd756436fc3a5cf9ce3e3324";
const FONT_URL = "https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io/fonts";
const SCRIPTS = ["Tamil", "Devanagari", "Telugu", "Kannada", "Malayalam", "Bengali", "Gujarati", "Gurmukhi", "Sinhala"];
const PIECE = 20 * 1024 * 1024;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public/office");
const cache = join(root, "node_modules/.cache/office");
const name = `lo-2.7.2-${RECIPE}`;
const manifestPath = join(out, "manifest.json");

if (existsSync(manifestPath)) {
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (m.dir === name && [...m.wasm.files, ...m.data.files].every((f) => existsSync(join(out, name, f)))) {
    console.log("Office converter ready in public/office");
    process.exit(0);
  }
}

async function download(url, file, sha512) {
  const to = join(cache, file);
  if (!existsSync(to) || statSync(to).size < 1000) {
    console.log(`Downloading ${file} ...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, Buffer.from(await res.arrayBuffer()));
  }
  const bytes = readFileSync(to);
  if (sha512 && createHash("sha512").update(bytes).digest("hex") !== sha512) {
    rmSync(to);
    throw new Error(`${file}: the download does not match its checksum. Run the build again.`);
  }
  return bytes;
}

/** The few files we need from a .tgz. */
function untar(tgz, wanted) {
  const tar = gunzipSync(tgz);
  const files = {};
  for (let o = 0; o + 512 <= tar.length; ) {
    const path = tar.toString("utf8", o, o + 100).replace(/\0.*$/s, "");
    const size = parseInt(tar.toString("ascii", o + 124, o + 136), 8) || 0;
    if (wanted.includes(path)) files[path] = tar.subarray(o + 512, o + 512 + size);
    o += 512 + Math.ceil(size / 512) * 512;
  }
  for (const w of wanted) if (!files[w]) throw new Error(`${w} is missing from the LibreOffice package`);
  return files;
}

const P = "package/";
const src = untar(await download(PKG, "libreoffice-converter-2.7.2.tgz", SHA512), ["wasm/soffice.js", "wasm/soffice.wasm", "wasm/soffice.data", "wasm/soffice.worker.js", "dist/browser.worker.global.js"].map((f) => P + f));

// --- the virtual disk -------------------------------------------------------------------
let js = src[`${P}wasm/soffice.js`].toString("utf8");
const at = js.indexOf("loadPackage({files:[");
if (at < 0) throw new Error("soffice.js has no file list");
const from = at + "loadPackage(".length;
let end = from;
for (let depth = 0; ; end++) {
  if (js[end] === "{") depth++;
  else if (js[end] === "}" && --depth === 0) break;
}
const list = JSON.parse(js.slice(from, end + 1).replace(/([{,])(files|filename|start|end|remote_package_size):/g, '$1"$2":'));

const KEEP_FONTS = /^(Liberation|Carlito|Caladea|DejaVuSans(-Bold)?\.ttf|DejaVuSansMono(-Bold)?\.ttf|NotoSans-|NotoSansArabic|NotoSansHebrew|opens___)/;
// dialogs stay: LibreOffice opens some of them (scroll bars, for one) even without a screen
const drop = (f) => {
  const base = f.split("/").pop();
  if (/\.(ttf|otf|ttc)$/i.test(f)) return !KEEP_FONTS.test(base);
  return f.startsWith("/android/") || /\/ui\/notebookbar[^/]*$/.test(f) || /\/images_[^/]*\.zip$/.test(f);
};
const data = src[`${P}wasm/soffice.data`];
const parts = [];
const files = [];
let pos = 0;
const add = (filename, bytes) => {
  files.push({ filename, start: pos, end: pos + bytes.length });
  parts.push(bytes);
  pos += bytes.length;
};
for (const f of list.files) if (!drop(f.filename)) add(f.filename, data.subarray(f.start, f.end));
for (const s of SCRIPTS)
  for (const w of ["Regular", "Bold"]) {
    const file = `NotoSans${s}-${w}.ttf`;
    add(`/instdir/share/fonts/truetype/${file}`, await download(`${FONT_URL}/NotoSans${s}/hinted/ttf/${file}`, file));
  }
const disk = Buffer.concat(parts);
js = js.slice(0, from) + JSON.stringify({ files, remote_package_size: disk.length }) + js.slice(end + 1);

// LibreOffice starts one helper thread per processor core, but a thread can only start from the ready-made pool while
// it is busy: with too few it waits forever. Tell it there are two cores, and keep a few threads more than it needs.
const patch = (from, to) => {
  if (!js.includes(from)) throw new Error(`soffice.js changed: "${from}" not found`);
  js = js.replaceAll(from, to);
};
patch('ENV.SAL_LOG="+WARN"', 'ENV.SAL_LOG="-WARN-INFO";ENV.MAX_CONCURRENCY="2"');
patch("navigator[\"hardwareConcurrency\"]", "2");
patch("pthreadPoolSize=4", "pthreadPoolSize=8");

// --- the conversion worker, without its debug output -----------------------------------------
let worker = src[`${P}dist/browser.worker.global.js`].toString("utf8").replace(/\/\/# sourceMappingURL=.*\s*$/, "");
if (!worker.includes("+ALL")) throw new Error("the converter worker changed: check the logging patch");
worker = `console.log=console.info=console.debug=()=>{};\n${worker.replaceAll("+ALL", "-WARN-INFO")}`;

// --- write ------------------------------------------------------------------------------
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, name), { recursive: true });
const pack = (label, bytes) => {
  console.log(`Compressing ${label} (${Math.round(bytes.length / 1e6)} MB), this takes a minute ...`);
  const z = zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_windowLog]: 24, [constants.ZSTD_c_enableLongDistanceMatching]: 1 } });
  const names = [];
  for (let i = 0; i * PIECE < z.length; i++) {
    names.push(`${label}.${i}.bin`);
    writeFileSync(join(out, name, names[i]), z.subarray(i * PIECE, (i + 1) * PIECE));
  }
  return { files: names, packed: z.length, size: bytes.length };
};
const manifest = { dir: name, wasm: pack("wasm", src[`${P}wasm/soffice.wasm`]), data: pack("data", disk) };
writeFileSync(join(out, name, "soffice.js"), js);
writeFileSync(join(out, name, "soffice.worker.js"), src[`${P}wasm/soffice.worker.js`]);
writeFileSync(join(out, name, "convert.worker.js"), worker);
writeFileSync(
  join(out, name, "LICENSE.txt"),
  "LibreOffice, compiled to WebAssembly by @matbee/libreoffice-converter 2.7.2.\nLicensed under the Mozilla Public License 2.0: https://www.mozilla.org/MPL/2.0/\nSource: https://github.com/LibreOffice/core and https://www.npmjs.com/package/@matbee/libreoffice-converter\nFonts: Liberation, Carlito, Caladea and Noto (SIL Open Font License 1.1), DejaVu (Bitstream Vera licence).\nChanges: unused toolbars, icons and fonts removed, Noto Sans fonts for Indian languages added.\n",
);
writeFileSync(manifestPath, JSON.stringify(manifest));
console.log(`Office converter ready: ${((manifest.wasm.packed + manifest.data.packed) / 1e6).toFixed(1)} MB to download`);
