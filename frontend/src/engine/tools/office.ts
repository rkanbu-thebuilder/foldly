/** Word / Excel / PowerPoint -> PDF with LibreOffice (WebAssembly), which runs in its own worker. */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { csvToXlsx } from "../csv";
import { isLocked, unlockOffice } from "../unlock-office";
import { stem, type ToolFn, UserError } from "../core";

export const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();

/** Text files don't say how they are encoded: mark UTF-8 ones, so Tamil and other scripts survive. */
function withBom(b: Uint8Array): Uint8Array {
  if ((b[0] === 0xef && b[1] === 0xbb) || (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return b;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return b;
  }
  const out = new Uint8Array(b.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(b, 3);
  return out;
}

/** Roughly how many characters fit side by side in the columns that are used. */
function sheetWidth(x: string): number {
  const last = Math.max(0, ...[...(/<sheetData>[\s\S]*<\/sheetData>/.exec(x)?.[0] ?? "").slice(0, 200_000).matchAll(/<c r="([A-Z]+)\d/g)].map((m) => [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)));
  let total = last * 8.5;
  for (const [t] of x.matchAll(/<col\b[^>]*>/g)) {
    const at = (k: string) => +(new RegExp(`\\s${k}="([^"]*)"`).exec(t)?.[1] ?? 0);
    const n = Math.min(last, at("max")) - at("min") + 1;
    if (n > 0) total += n * ((/\shidden="(1|true)"/.test(t) ? 0 : at("width") || 8.5) - 8.5);
  }
  return total;
}

/** Ask Excel's own page setup to fit every column on the page, so wide sheets aren't cut into strips. */
export function fitSheets(bytes: Uint8Array, orientation: string): Uint8Array {
  const files = unzipSync(bytes);
  for (const path of Object.keys(files)) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(path)) continue;
    let x = strFromU8(files[path]);
    const setup = /<pageSetup\b[^>]*?(\/>|>[\s\S]*?<\/pageSetup>)/.exec(x)?.[0] ?? "";
    let attrs = (/<pageSetup\b([^>]*?)\/?>/.exec(setup)?.[1] ?? "").replace(/\s(?:scale|fitToWidth|fitToHeight|r:id)="[^"]*"/g, "");
    if (orientation !== "auto") attrs = attrs.replace(/\sorientation="[^"]*"/, "") + ` orientation="${orientation}"`;
    else if (!/\sorientation=/.test(attrs) && sheetWidth(x) > 110) attrs += ' orientation="landscape"';
    const next = `<pageSetup${attrs} fitToWidth="1" fitToHeight="0"/>`;
    if (setup) x = x.replace(setup, next);
    else {
      // schema order: after the margins (or the cells), before header/footer and drawings
      const at = /<(headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(x)?.index ?? x.lastIndexOf("</worksheet>");
      if (at < 0) continue;
      x = x.slice(0, at) + next + x.slice(at);
    }
    if (/<pageSetUpPr\b/.test(x)) x = x.replace(/<pageSetUpPr\b[^>]*\/>/, '<pageSetUpPr fitToPage="1"/>');
    else if (/<sheetPr\b[^>]*\/>/.test(x)) x = x.replace(/<sheetPr\b([^>]*)\/>/, '<sheetPr$1><pageSetUpPr fitToPage="1"/></sheetPr>');
    else if (x.includes("</sheetPr>")) x = x.replace("</sheetPr>", '<pageSetUpPr fitToPage="1"/></sheetPr>');
    else x = x.replace(/(<worksheet\b[^>]*>)/, '$1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
    files[path] = strToU8(x);
  }
  return zipSync(files, { level: 1 });
}

export const officeToPdf: ToolFn = async (ctx, o) => {
  const sheetTool = o.fit !== undefined;
  await ctx.callMain("officeReady"); // first half of the progress bar
  for (let i = 0; i < ctx.files.length; i++) {
    const f = ctx.files[i];
    const n = ctx.files.length;
    ctx.progress(0.5 + (i / n) * 0.5, n > 1 ? `Converting ${f.name} (${i + 1} of ${n})` : "Converting");
    let bytes = f.bytes;
    let kind = ext(f.name);
    if (bytes.length < 4) throw new UserError(`“${f.name}” is empty.`);
    const convert = (data: Uint8Array, from: string, to: string, filter = "") => ctx.callMain("office", data, from, to, filter) as Promise<Uint8Array>;
    if (isLocked(bytes)) {
      if (!o.password) throw new UserError(`“${f.name}” is password-protected. Type its password in the settings (Advanced options) and try again.`);
      const open = await unlockOffice(bytes, o.password);
      if (open === "password") throw new UserError(`That password didn't open “${f.name}”.`);
      if (open === "method") throw new UserError(`“${f.name}” uses an old kind of password protection. Open it in Office, remove the password, and try again.`);
      bytes = open;
    }
    if (kind === "txt") bytes = withBom(bytes);
    if (kind === "csv") {
      bytes = csvToXlsx(bytes);
      kind = "xlsx";
    }
    let filter = "";
    if (sheetTool && o.fit === "sheet") filter = '{"SinglePageSheets":{"type":"boolean","value":"true"}}';
    else if (sheetTool && o.fit === "width") {
      if (kind !== "xlsx" || !(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        bytes = await convert(bytes, kind, "xlsx");
        kind = "xlsx";
      }
      bytes = fitSheets(bytes, o.orientation ?? "auto");
    }
    const pdf = await convert(bytes, kind, "pdf", filter);
    ctx.out(`${stem(f.name)}.pdf`, pdf);
  }
  ctx.summary.files = ctx.files.length;
};
