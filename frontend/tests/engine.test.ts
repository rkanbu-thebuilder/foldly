/** Every browser-engine tool, run in Node on real PDFs, with its output checked. Run: npx vitest run */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { beforeAll, describe, expect, it } from "vitest";
import { type Ctx, type InFile, UserError, zipFiles } from "../src/engine/core";
import { setAssetLoader } from "../src/engine/media";
import { BROWSER_TOOL_IDS } from "../src/engine/meta";
import { grayContent } from "../src/engine/recolor";
import { diffOps } from "../src/engine/tools/advanced";
import { ENGINE_TOOLS } from "../src/engine/tools";

const PUB = join(__dirname, "..", "public");
const SECRET = "Contact jane.doe@example.com or call +91 98765 43210 today.";

beforeAll(() => {
  setAssetLoader(async (p) => new Uint8Array(readFileSync(join(PUB, p))));
});

// ----------------------------------------------------------------------------- fixtures

function textPdf(pages = 5, opts: { rotateSecond?: boolean; color?: boolean } = {}): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  for (let i = 0; i < pages; i++) {
    let c = `BT /F1 20 Tf 72 762 Td (Page ${i + 1} heading) Tj ET\nBT /F1 11 Tf 72 722 Td (The quick brown fox jumps over the lazy dog number ${i + 1}.) Tj ET\n`;
    if (i === 0) c += `BT /F1 11 Tf 72 692 Td (${SECRET}) Tj ET\n`;
    if (opts.color) c += `1 0 0 rg 72 500 200 100 re f 0 0 1 RG 4 w 72 400 m 300 400 l S`;
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], opts.rotateSecond && i === 1 ? 90 : 0, { Font: { F1: font } }, c));
  }
  return save(doc);
}

function photoJpeg(w = 2400, h = 1600): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  const px = pix.getPixels();
  const stride = pix.getStride();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = y * stride + x * 3;
      px[o] = (x * 255) / w;
      px[o + 1] = (y * 255) / h;
      px[o + 2] = ((x ^ y) & 255) * 0.5 + Math.random() * 60;
    }
  return new Uint8Array(pix.asJPEG(95));
}

function imagePdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const ref = doc.addImage(new mupdf.Image(photoJpeg()));
  doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, { XObject: { Im0: ref } }, "q 500 0 0 333 47 400 cm /Im0 Do Q"));
  return save(doc);
}

const save = (doc: mupdf.PDFDocument) => new Uint8Array(doc.saveToBuffer("compress").asUint8Array());
const open = (b: Uint8Array) => mupdf.Document.openDocument(b, "application/pdf") as mupdf.PDFDocument;
const text = (b: Uint8Array, page = 0) => open(b).loadPage(page).toStructuredText("").asText();
const file = (name: string, bytes: Uint8Array, password?: string): InFile => ({ name, bytes, password });
const fixture = (n: string) => new Uint8Array(readFileSync(join(__dirname, "fixtures", n)));

async function run(tool: string, files: InFile[], o: Record<string, any> = {}, callMain?: Ctx["callMain"]) {
  const ctx: Ctx = {
    files, outputs: [], summary: {}, notes: [], progress: () => {},
    callMain: callMain ?? (async () => { throw new Error("no main"); }),
    out(name, bytes, mime) { this.outputs.push({ name, bytes, mime }); },
  };
  await ENGINE_TOOLS[tool](ctx, o);
  return ctx;
}
const pdfOut = (ctx: Ctx, i = 0) => ctx.outputs[i].bytes;

// ----------------------------------------------------------------------------- organize

describe("organize", () => {
  it("merge keeps pages and adds bookmarks", async () => {
    const ctx = await run("merge", [file("a.pdf", textPdf(2)), file("b.pdf", textPdf(3))]);
    const d = open(pdfOut(ctx));
    expect(d.countPages()).toBe(5);
    expect(d.loadOutline()!.map((o) => o.title)).toEqual(["a", "b"]);
    expect(d.loadOutline()![1].page).toBe(2);
  });
  it("merge accepts images and blank pages between", async () => {
    const ctx = await run("merge", [file("a.pdf", textPdf(1)), file("p.jpg", photoJpeg(400, 300))], { blank_between: true });
    expect(open(pdfOut(ctx)).countPages()).toBe(3);
  });
  it("split by ranges, every, each", async () => {
    const src = file("doc.pdf", textPdf(5));
    let ctx = await run("split", [src], { mode: "ranges", ranges: "1-2, 3-" });
    expect(ctx.outputs.map((o) => open(o.bytes).countPages())).toEqual([2, 3]);
    expect(ctx.outputs[0].name).toBe("doc_1_p1-2.pdf");
    ctx = await run("split", [src], { mode: "every", every: 2 });
    expect(ctx.outputs.length).toBe(3);
    ctx = await run("split", [src], { mode: "each" });
    expect(ctx.outputs.length).toBe(5);
    expect(text(ctx.outputs[3].bytes)).toContain("Page 4 heading");
    await expect(run("split", [src], { mode: "ranges", ranges: "1-5" })).rejects.toThrow(UserError);
  });
  it("split by size", async () => {
    const ctx = await run("split", [file("doc.pdf", textPdf(6))], { mode: "size", max_mb: 0.0021 });
    expect(ctx.outputs.length).toBeGreaterThan(1);
  });
  it("rotate selected pages", async () => {
    const ctx = await run("rotate", [file("d.pdf", textPdf(3))], { angle: 90, pages: "2" });
    const d = open(pdfOut(ctx));
    expect(d.loadPage(1).getObject().get("Rotate").asNumber()).toBe(90);
    expect(d.loadPage(0).getObject().get("Rotate").isNull() || d.loadPage(0).getObject().get("Rotate").asNumber() === 0).toBe(true);
  });
  it("delete, extract, organize, insert blank", async () => {
    const src = file("d.pdf", textPdf(5));
    let ctx = await run("delete-pages", [src], { pages: "2,4" });
    expect(open(pdfOut(ctx)).countPages()).toBe(3);
    expect(text(pdfOut(ctx), 1)).toContain("Page 3");
    await expect(run("delete-pages", [src], { pages: "1-5" })).rejects.toThrow("Keep at least one");
    ctx = await run("extract-pages", [src], { pages: "5,1" });
    expect(text(pdfOut(ctx), 0)).toContain("Page 5");
    ctx = await run("extract-pages", [src], { pages: "1-3", separate: true });
    expect(ctx.outputs.length).toBe(3);
    ctx = await run("organize", [src], { order: [3, 1, 2], rotations: { "1": 180 } });
    const d = open(pdfOut(ctx));
    expect(d.countPages()).toBe(3);
    expect(text(pdfOut(ctx), 0)).toContain("Page 3");
    expect(d.loadPage(1).getObject().get("Rotate").asNumber()).toBe(180);
    ctx = await run("insert-blank", [src], { position: "after", page: 2, count: 2 });
    expect(open(pdfOut(ctx)).countPages()).toBe(7);
    expect(text(pdfOut(ctx), 2).trim()).toBe("");
    ctx = await run("insert-blank", [src], { position: "every", count: 1 });
    expect(open(pdfOut(ctx)).countPages()).toBe(10);
  });
  it("n-up puts 4 pages on a sheet with their text", async () => {
    const ctx = await run("n-up", [file("d.pdf", textPdf(5, { rotateSecond: true }))], { per_sheet: 4, border: true });
    const d = open(pdfOut(ctx));
    expect(d.countPages()).toBe(2);
    const t = text(pdfOut(ctx));
    for (const n of [1, 2, 3, 4]) expect(t).toContain(`Page ${n} heading`);
  });
});

// ----------------------------------------------------------------------------- optimize

describe("optimize", () => {
  it("compress shrinks a photo-heavy PDF a lot", async () => {
    const src = imagePdf();
    const ctx = await run("compress", [file("big.pdf", src)], { level: "recommended" });
    const out = pdfOut(ctx);
    expect(out.length).toBeLessThan(src.length * 0.5);
    expect(ctx.summary.saved).toMatch(/%$/);
    const img = open(out);
    expect(img.countPages()).toBe(1);
  });
  it("compress keeps an already-small file", async () => {
    const src = textPdf(1);
    const ctx = await run("compress", [file("small.pdf", src)], {});
    expect(pdfOut(ctx).length).toBeLessThanOrEqual(src.length);
  });
  it("repair rebuilds a damaged file", async () => {
    const good = textPdf(3);
    const broken = good.slice(0, good.length - 200); // chop off the xref/trailer
    const ctx = await run("repair", [file("broken.pdf", broken)]);
    expect(open(pdfOut(ctx)).countPages()).toBe(3);
  });
  it("grayscale rewrites colour operators and keeps text", async () => {
    const ctx = await run("grayscale", [file("c.pdf", textPdf(1, { color: true }))]);
    const d = open(pdfOut(ctx));
    const content = d.loadPage(0).getObject().get("Contents").readStream().asString();
    expect(content).not.toMatch(/\brg\b|\bRG\b/);
    expect(text(pdfOut(ctx))).toContain("Page 1 heading");
    const pix = d.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
    const px = pix.getPixels(), s = pix.getStride();
    const o = (842 - 550) * s + 150 * 3; // inside the formerly red rectangle
    expect(Math.abs(px[o] - px[o + 1])).toBeLessThan(3);
  });
  it("grayContent handles strings, inline images and colour spaces", () => {
    const out = grayContent("q (a rg b) Tj 1 0 0 rg /CS0 cs 0 0 1 sc BI /W 1 ID \x00rg EI Q 0 0 0 1 K", (n) => (n === "CS0" ? "rgb" : "other"));
    expect(out).toContain("(a rg b)");
    expect(out).toContain("0.299 g");
    expect(out).toContain("/DeviceGray cs 0.114 sc");
    expect(out).toContain("\x00rg EI");
    expect(out).toContain("0 G");
  });
  it("flatten forms and raster", async () => {
    let ctx = await run("flatten", [file("f.pdf", fixture("form.pdf"))], { mode: "forms" });
    expect(open(pdfOut(ctx)).loadPage(0).getWidgets().length).toBe(0);
    ctx = await run("flatten", [file("t.pdf", textPdf(2))], { mode: "raster", dpi: 72 });
    expect(text(pdfOut(ctx)).trim()).toBe("");
    expect(open(pdfOut(ctx)).countPages()).toBe(2);
  });
});

// ----------------------------------------------------------------------------- edit

describe("edit", () => {
  it("watermark: text, tiled, behind, rotated page", async () => {
    const ctx = await run("watermark", [file("d.pdf", textPdf(2, { rotateSecond: true }))], { kind: "text", text: "CONFIDENTIAL", layout: "tiled", angle: 45 });
    expect(text(pdfOut(ctx), 0)).toContain("CONFIDENTIAL");
    expect(text(pdfOut(ctx), 1)).toContain("CONFIDENTIAL");
    const behind = await run("watermark", [file("d.pdf", textPdf(1))], { text: "DRAFT", behind: true });
    expect(text(pdfOut(behind))).toContain("DRAFT");
  });
  it("watermark: image", async () => {
    const png = (() => { const p = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 50, 20], true); p.clear(128); return new Uint8Array(p.asPNG()); })();
    const ctx = await run("watermark", [file("d.pdf", textPdf(1))], { kind: "image", image: "data:image/png;base64," + Buffer.from(png).toString("base64"), scale: 40 });
    expect(open(pdfOut(ctx)).countPages()).toBe(1);
  });
  it("page numbers at the bottom, correct position on every page", async () => {
    const ctx = await run("page-numbers", [file("d.pdf", textPdf(3, { rotateSecond: true }))], { format: "Page {n} of {total}", position: "bottom-right" });
    for (let p = 0; p < 3; p++) {
      const page = open(pdfOut(ctx)).loadPage(p);
      const hits = page.search(`Page ${p + 1} of 3`, {});
      expect(hits.length).toBe(1);
      const b = page.getBounds();
      const q = hits[0][0];
      expect(q[1]).toBeGreaterThan((b[3] - b[1]) * 0.85); // near the bottom of the visible page
      expect(q[0]).toBeGreaterThan((b[2] - b[0]) * 0.6); // right side
    }
  });
  it("add text at the clicked spot", async () => {
    const ctx = await run("add-text", [file("d.pdf", textPdf(1))], { items: [{ page: 1, x: 0.5, y: 0.5, text: "Hello there", size: 14 }] });
    const hit = open(pdfOut(ctx)).loadPage(0).search("Hello there", {})[0][0];
    expect(Math.abs(hit[0] - 297.5)).toBeLessThan(3);
    expect(Math.abs(hit[1] - 421)).toBeLessThan(6);
  });
  it("sign places a trimmed signature and date", async () => {
    const p = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 200, 80], true);
    p.clear(0);
    const px = p.getPixels();
    for (let y = 30; y < 50; y++) for (let x = 40; x < 160; x++) px[(y * 200 + x) * 4 + 3] = 255;
    const sig = "data:image/png;base64," + Buffer.from(p.asPNG()).toString("base64");
    const ctx = await run("sign", [file("d.pdf", textPdf(1))], { signature: sig, items: [{ page: 1, x: 0.1, y: 0.7, w: 0.3 }], date: true });
    expect(ctx.summary.signatures).toBe(1);
    expect(text(pdfOut(ctx))).toMatch(/\d{2} \w{3} \d{4}/);
  });
  it("crop auto trims margins; manual crops mm", async () => {
    let ctx = await run("crop", [file("d.pdf", textPdf(1))], { mode: "auto", padding: 10 });
    let b = open(pdfOut(ctx)).loadPage(0).getBounds();
    expect(b[2] - b[0]).toBeLessThan(500);
    expect(b[3] - b[1]).toBeLessThan(200);
    ctx = await run("crop", [file("d.pdf", textPdf(1))], { mode: "manual", top: 10, bottom: 10, left: 10, right: 10 });
    b = open(pdfOut(ctx)).loadPage(0).getBounds();
    expect(Math.round(b[2] - b[0])).toBe(Math.round(595 - 2 * 28.35));
  });
  it("fill form text, checkbox and dropdown", async () => {
    const ctx = await run("fill-form", [file("form.pdf", fixture("form.pdf"))], { fields: { full_name: "Ravi Kumar", agree: true, city: "Madurai" } });
    expect(ctx.summary.fields).toBe(3);
    const ws = open(pdfOut(ctx)).loadPage(0).getWidgets();
    const byName = Object.fromEntries(ws.map((w) => [w.getName(), w.getValue()]));
    expect(byName.full_name).toBe("Ravi Kumar");
    expect(byName.agree).not.toBe("Off");
    expect(byName.city).toBe("Madurai");
    await expect(run("fill-form", [file("t.pdf", textPdf(1))], {})).rejects.toThrow("no fillable");
  });
  it("metadata", async () => {
    const ctx = await run("metadata", [file("d.pdf", textPdf(1))], { title: "My Title", author: "Me" });
    const d = open(pdfOut(ctx));
    expect(d.getMetaData("info:Title")).toBe("My Title");
    expect(d.getMetaData("info:Author")).toBe("Me");
  });
});

// ----------------------------------------------------------------------------- security

describe("security", () => {
  it("protect and unlock round trip", async () => {
    const p = await run("protect", [file("d.pdf", textPdf(2))], { user_password: "s3cret", allow_print: true, allow_copy: false });
    const enc = open(pdfOut(p));
    expect(enc.needsPassword()).toBe(true);
    expect(enc.authenticatePassword("s3cret")).toBeGreaterThan(0);
    await expect(run("protect", [file("d.pdf", textPdf(1))], { user_password: "a,b" })).rejects.toThrow("commas");
    const u = await run("unlock", [file("d_protected.pdf", pdfOut(p), "s3cret")], {});
    expect(open(pdfOut(u)).needsPassword()).toBe(false);
    expect(text(pdfOut(u))).toContain("Page 1 heading");
    await expect(run("unlock", [file("d.pdf", textPdf(1))], {})).rejects.toThrow("isn't password-protected");
  });
  it("redact really removes text (terms, presets, areas, label)", async () => {
    const ctx = await run("redact", [file("d.pdf", textPdf(2))], { terms: "quick brown", presets: ["email", "phone"], label: "X", areas: [{ page: 2, x: 0, y: 0, w: 1, h: 0.2 }] });
    const t1 = text(pdfOut(ctx), 0);
    expect(t1).not.toContain("jane.doe@example.com");
    expect(t1).not.toContain("98765");
    expect(t1).not.toMatch(/quick brown/i);
    expect(t1).toContain("fox jumps");
    expect(text(pdfOut(ctx), 1)).not.toContain("Page 2 heading");
    await expect(run("redact", [file("d.pdf", textPdf(1))], { terms: "zebra" })).rejects.toThrow("Nothing matching");
  });
  it("sanitize strips metadata", async () => {
    const d = open(textPdf(1));
    d.setMetaData("info:Author", "Someone");
    const ctx = await run("sanitize", [file("d.pdf", save(d))], {});
    expect(open(pdfOut(ctx)).getMetaData("info:Author") ?? "").toBe("");
    expect(ctx.summary.removed_fields).toBeGreaterThan(0);
  });
});

// ----------------------------------------------------------------------------- convert

describe("convert", () => {
  it("pdf to images (jpg, png) and embedded", async () => {
    let ctx = await run("pdf-to-image", [file("d.pdf", textPdf(2))], { format: "jpg", dpi: 72 });
    expect(ctx.outputs.map((o) => o.name)).toEqual(["d_page1.jpg", "d_page2.jpg"]);
    expect(ctx.outputs[0].bytes[0]).toBe(0xff);
    ctx = await run("pdf-to-image", [file("d.pdf", textPdf(1))], { format: "png", dpi: 72, transparent: true });
    expect(ctx.outputs[0].bytes[1]).toBe(0x50);
    ctx = await run("pdf-to-image", [file("img.pdf", imagePdf())], { mode: "embedded" });
    expect(ctx.outputs.length).toBe(1);
    expect(ctx.outputs[0].name).toMatch(/\.jpg$/);
  });
  it("images to pdf (fit and A4)", async () => {
    let ctx = await run("image-to-pdf", [file("a.jpg", photoJpeg(800, 600)), file("b.jpg", photoJpeg(300, 600))], { page_size: "a4" });
    const d = open(pdfOut(ctx));
    expect(d.countPages()).toBe(2);
    const b0 = d.loadPage(0).getBounds();
    expect(b0[2] - b0[0]).toBeGreaterThan(b0[3] - b0[1]); // landscape for the wide photo
    ctx = await run("image-to-pdf", [file("a.jpg", photoJpeg(960, 480))], { page_size: "fit" });
    const b = open(pdfOut(ctx)).loadPage(0).getBounds();
    expect(Math.round(b[2] - b[0])).toBe(720); // 960 px at 96 dpi
  });
  it("pdf to text in reading order, with page markers", async () => {
    const ctx = await run("pdf-to-text", [file("d.pdf", textPdf(2))], {});
    const t = new TextDecoder().decode(ctx.outputs[0].bytes);
    expect(t).toContain("===== Page 2 =====");
    expect(t.indexOf("Page 1 heading")).toBeLessThan(t.indexOf("quick brown fox jumps over the lazy dog number 1"));
    const lay = await run("pdf-to-text", [file("d.pdf", textPdf(1))], { layout: true });
    expect(new TextDecoder().decode(lay.outputs[0].bytes)).toMatch(/Page\s+1\s+heading/);
  });
  it("html to pdf", async () => {
    const ctx = await run("html-to-pdf", [], { html: "<h1>Report</h1><p>" + "Lorem ipsum dolor sit amet. ".repeat(400) + "</p><script>alert(1)</script>", paper: "a4" });
    const d = open(pdfOut(ctx));
    expect(d.countPages()).toBeGreaterThan(1);
    expect(text(pdfOut(ctx))).toContain("Report");
  });
});

// ----------------------------------------------------------------------------- advanced

describe("advanced", () => {
  it("ocr adds an invisible, searchable text layer (English + Tamil)", async () => {
    const scan = (await run("flatten", [file("t.pdf", textPdf(1))], { mode: "raster", dpi: 100 })).outputs[0].bytes;
    const ocrMock = async (_m: string, _png: Uint8Array, lang: string) => {
      expect(lang).toBe("eng+tam");
      return [{ text: "Page 1 heading வணக்கம்", bbox: [250, 220, 900, 290] }];
    };
    const ctx = await run("ocr", [file("scan.pdf", scan)], { language: "eng+tam", quality: 250, output: "both" }, ocrMock as any);
    const t = text(pdfOut(ctx));
    expect(t).toContain("Page 1 heading");
    expect(t).toContain("வணக்கம்");
    expect(new TextDecoder().decode(ctx.outputs[1].bytes)).toContain("வணக்கம்");
    const hit = open(pdfOut(ctx)).loadPage(0).search("heading", {})[0][0];
    expect(hit[0]).toBeGreaterThan(60); // positioned on the page where the line was found
    // invisible: rendering is unchanged
    const before = open(scan).loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false).getPixels().slice();
    const after = open(pdfOut(ctx)).loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false).getPixels().slice();
    expect(after).toEqual(before);
  });
  it("diffOps matches difflib-style opcodes", () => {
    const { ops, ratio } = diffOps("a b c d e".split(" "), "a x c d f g".split(" "));
    expect(ops.filter((o) => o[0] !== "equal").map((o) => o[0])).toEqual(["replace", "replace"]);
    expect(ratio).toBeCloseTo((2 * 3) / 11, 5);
  });
  it("compare text marks removed and added words", async () => {
    const a = textPdf(2);
    const docB = open(textPdf(2));
    const font = docB.addSimpleFont(new mupdf.Font("Helvetica"));
    const pg = docB.loadPage(0);
    const res = pg.getObject().get("Resources");
    res.get("Font").put("F9", font);
    pg.getObject().put("Contents", docB.addStream("BT /F9 11 Tf 72 600 Td (Brand new sentence here.) Tj ET", {}));
    const ctx = await run("compare", [file("a.pdf", a), file("b.pdf", save(docB))], { mode: "text" });
    expect(ctx.summary.added).toBe(4);
    expect(ctx.summary.removed).toBeGreaterThan(10);
    expect(open(pdfOut(ctx)).countPages()).toBe(2);
  });
  it("compare visual", async () => {
    const ctx = await run("compare", [file("a.pdf", textPdf(1)), file("b.pdf", textPdf(1, { color: true }))], { mode: "visual" });
    expect(ctx.summary.changed_pages).toBe(1);
  });
});

it("zip helper", () => {
  const z = zipFiles([{ name: "a.pdf", bytes: new Uint8Array([1]) }, { name: "a.pdf", bytes: new Uint8Array([2]) }]);
  expect(z[0]).toBe(0x50);
});

it("every browser tool is implemented and tested", () => {
  expect(new Set(Object.keys(ENGINE_TOOLS))).toEqual(BROWSER_TOOL_IDS);
  expect(BROWSER_TOOL_IDS.size).toBe(29);
});
