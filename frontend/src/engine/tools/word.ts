/** PDF -> Word (.docx): real paragraphs, tables, columns, pictures, headers and page numbers. */
import * as mupdf from "mupdf";
import { type Ctx, openPdf, parsePages, stem, type ToolFn, UserError, type OcrLine } from "../core";
import {
  alignedTables, analyzePage, type Band, bands, bbox, type Box, BULLET, type Cell, type Edge, type Fill, INDIC, inside, type PageLayout, type Para, paragraphs,
  type Pic, type Row, type Run, type Seg, segText, shadeCells, solid, type Table, toRows,
} from "../layout";
import { esc, Package } from "../ooxml";
import { pageText } from "./convert";

export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** OCR reads straight across a table row: cut the line wherever the gap is much wider than a space. */
export function ocrPieces(l: OcrLine): OcrLine[] {
  const [, top, , bottom] = l.bbox;
  const wide = (l.height ?? bottom - top) * 1.1;
  const out: OcrLine[] = [];
  let right = -Infinity;
  for (const w of l.words ?? []) {
    const last = out[out.length - 1];
    if (last && w.bbox[0] - right < wide) {
      last.text += ` ${w.text}`;
      last.bbox[2] = Math.max(last.bbox[2], w.bbox[2]);
    } else out.push({ text: w.text, bbox: [w.bbox[0], top, w.bbox[2], bottom], height: l.height });
    right = w.bbox[2];
  }
  return out.length > 1 ? out : [l];
}

/** Analyse the chosen pages; scanned ones are read with OCR first. */
export async function loadLayouts(ctx: Ctx, o: Record<string, any>, pictures: boolean) {
  const f = ctx.files[0];
  const doc = openPdf(f);
  const pages = parsePages(o.pages, doc.countPages());
  const lang = ["eng", "tam", "eng+tam"].includes(o.language) ? o.language : "eng";
  const layouts: PageLayout[] = [];
  let scanned = 0;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const page = doc.loadPage(p);
    let read: { text: string; rect: mupdf.Rect; size?: number }[] | undefined;
    const empty = !pageText(page).trim();
    if (empty && (o.ocr ?? "auto") === "auto" && hasInk(page)) {
      ctx.progress(i / pages.length, `Reading scanned page ${p + 1}`);
      const s = 250 / 72;
      const pix = page.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true);
      const png = new Uint8Array(pix.asPNG());
      pix.destroy();
      const lines: OcrLine[] = await ctx.callMain("ocr", png, lang);
      if (lines.length) {
        read = lines.flatMap(ocrPieces).map((l) => ({ text: l.text, rect: l.bbox.map((v) => v / s) as mupdf.Rect, size: l.height && l.height / s }));
        scanned++;
      }
    } else ctx.progress(i / pages.length, `Page ${p + 1} of ${doc.countPages()}`);
    layouts.push(analyzePage(page, { pictures, ocr: read }));
  }
  if (scanned) ctx.notes.push(`${scanned === 1 ? "A page was" : `${scanned} pages were`} scanned, so the text was recognised with OCR. Please check names and numbers.`);
  return { doc, pages, layouts, name: stem(f.name) };
}

function hasInk(page: mupdf.Page) {
  const pix = page.toPixmap(mupdf.Matrix.scale(0.25, 0.25), mupdf.ColorSpace.DeviceGray, false, true);
  const px = pix.getPixels();
  let dark = false;
  for (let i = 0; i < px.length && !dark; i++) dark = px[i] < 170;
  pix.destroy();
  return dark;
}

// ----------------------------------------------------------------------------- headers and footers

type Strip = { rows: Row[]; numberAt?: { row: number; start: number; len: number }; firstPage: boolean; start: number };

/** Find lines that repeat at the top / bottom of the pages and take them out of the body. */
function takeStrip(layouts: PageLayout[], where: "top" | "bottom"): Strip | null {
  if (layouts.length < 2) return null;
  const per = layouts.map((l) => {
    const zone = l.segs.filter((s) => (where === "top" ? s.y1 < l.h * 0.09 : s.y0 > l.h * 0.91) && !l.tables.some((t) => inside(s, t)));
    return toRows(zone);
  });
  const key = (r: Row) => r.segs.map(segText).join(" ").replace(/\d+/g, "#") + "@" + Math.round(r.base / 6);
  const count = new Map<string, number>();
  per.forEach((rows) => new Set(rows.map(key)).forEach((k) => count.set(k, (count.get(k) ?? 0) + 1)));
  const need = Math.max(2, Math.ceil(layouts.length * 0.6));
  const good = new Set([...count].filter(([, n]) => n >= need).map(([k]) => k));
  if (!good.size) return null;
  const sample = per.findIndex((rows, i) => i > 0 && rows.some((r) => good.has(key(r))));
  if (sample < 0) return null;
  const rows = per[sample].filter((r) => good.has(key(r)));
  const strip: Strip = { rows, firstPage: per[0].some((r) => good.has(key(r))), start: 1 };
  // which number follows the page count? anything else that changes stays in the body
  const keep: Row[] = [];
  rows.forEach((r) => {
    const texts = per.map((list) => list.find((q) => key(q) === key(r))).map((q) => q && q.segs.map(segText).join("\t"));
    const mine = r.segs.map(segText).join("\t");
    if (texts.every((t) => t === undefined || t === mine)) return void keep.push(r);
    const groups = [...mine.matchAll(/\d+/g)];
    for (let g = 0; g < groups.length; g++) {
      const offs = texts.map((t, i) => (t === undefined ? null : +([...t.matchAll(/\d+/g)][g]?.[0] ?? NaN) - i)).filter((v) => v !== null);
      const rest = texts.every((t) => t === undefined || [...t.matchAll(/\d+/g)].every((m, k) => k === g || m[0] === groups[k][0]));
      if (rest && offs.every((v) => v === offs[0])) {
        strip.numberAt = { row: keep.length, start: groups[g].index!, len: groups[g][0].length };
        strip.start = offs[0]!;
        return void keep.push(r);
      }
    }
  });
  if (!keep.length) return null;
  const keys = new Set(keep.map(key));
  strip.rows = keep;
  layouts.forEach((l, i) => {
    const gone = new Set(per[i].filter((r) => keys.has(key(r))).flatMap((r) => r.segs));
    l.segs = l.segs.filter((s) => !gone.has(s));
  });
  return strip;
}

// ----------------------------------------------------------------------------- XML pieces

const tw = (pt: number) => Math.round(pt * 20);
const emu = (pt: number) => Math.max(1, Math.round(pt * 12700));

function rPr(r: Run) {
  const f = esc(r.font);
  return `<w:rPr><w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}" w:eastAsia="${f}"/>${r.bold ? "<w:b/><w:bCs/>" : ""}${r.italic ? "<w:i/><w:iCs/>" : ""}${r.color !== "000000" ? `<w:color w:val="${r.color}"/>` : ""}<w:sz w:val="${Math.round(r.size * 2)}"/><w:szCs w:val="${Math.round(r.size * 2)}"/>${r.underline ? '<w:u w:val="single"/>' : ""}</w:rPr>`;
}

/** Text of a paragraph as runs, joining its lines (and words split by a hyphen). */
export function joinLines(lines: Row[], tab = "\t"): Run[] {
  const out: Run[] = [];
  const push = (r: Run) => {
    const l = out[out.length - 1];
    if (l && l.font === r.font && l.size === r.size && l.bold === r.bold && l.italic === r.italic && l.color === r.color && l.underline === r.underline && l.href === r.href) l.text += r.text;
    else out.push({ ...r });
  };
  lines.forEach((row, i) => {
    row.segs.forEach((s, k) => {
      if (k) push({ ...s.runs[0], text: tab, underline: undefined, href: undefined });
      s.runs.forEach(push);
    });
    const next = lines[i + 1];
    const last = out[out.length - 1];
    if (!next || !last) return;
    const nextText = segText(next.segs[0]);
    if (/[a-z]-$/.test(last.text) && /^[a-z]/.test(nextText)) last.text = last.text.slice(0, -1);
    else if (!/[\u3000-\u9fff]$/.test(last.text)) last.text += " ";
  });
  return out;
}

class Word {
  pkg = new Package();
  body: string[] = [];
  private pic = 0;
  part = "word/document.xml";

  run(r: Run): string {
    const inner = r.text
      .split("\t")
      .map((t) => (t ? `<w:t xml:space="preserve">${esc(t)}</w:t>` : ""))
      .join("<w:tab/>");
    const x = `<w:r>${rPr(r)}${inner}</w:r>`;
    if (!r.href) return x;
    return `<w:hyperlink r:id="${this.pkg.rel(this.part, "hyperlink", r.href, true)}">${x}</w:hyperlink>`;
  }

  drawing(p: Pic, anchor?: { x: number; dy: number; behind: boolean }): string {
    const name = this.pkg.image("word", p.bytes, p.mime);
    const rid = this.pkg.rel(this.part, "image", `media/${name}`);
    const id = ++this.pic;
    const [cx, cy] = [emu(p.x1 - p.x0), emu(p.y1 - p.y0)];
    const graphic = `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
    const common = `<wp:docPr id="${id}" name="Picture ${id}"/><wp:cNvGraphicFramePr/>${graphic}`;
    if (!anchor) return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>${common}</wp:inline></w:drawing></w:r>`;
    return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${id}" behindDoc="${anchor.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${Math.round(anchor.x * 12700)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${Math.round(anchor.dy * 12700)}</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>${common}</wp:anchor></w:drawing></w:r>`;
  }

  /** One paragraph. `colLeft`/`colRight` are the edges of the text column it sits in. */
  para(p: Para, colLeft: number, colRight: number, before: number, opts: { shade?: string; pageBreak?: boolean; prefix?: string; align?: string; right?: number } = {}): string {
    const first = p.lines[0];
    let runs = joinLines(p.lines);
    let left = p.left,
      hang = p.first;
    let num = "";
    if (p.bullet) {
      // a real list item: drop the drawn bullet
      const textX = first.segs.length > 1 ? first.segs[1].x0 : p.lines.length > 1 && p.first < -2 ? colLeft + p.left : first.x0 + p.size * 1.2;
      left = textX - colLeft;
      hang = first.x0 - textX;
      const whole = runs.map((r) => r.text).join("");
      let cut = (BULLET.exec(whole)?.[0] ?? whole.slice(0, 1)).length;
      if (whole[cut] === "\t") cut++;
      runs = runs.map((r) => {
        const n = Math.min(cut, r.text.length);
        cut -= n;
        return { ...r, text: r.text.slice(n) };
      }).filter((r) => r.text);
      num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
    }
    const indic = runs.some((r) => INDIC.test(r.text));
    const pitch = p.pitch || p.size * 1.2;
    const segs = first.segs;
    const tabs =
      p.lines.length === 1 && segs.length > 1 && !p.bullet
        ? `<w:tabs>${segs.slice(1).map((s, k) => (k === segs.length - 2 && colRight - s.x1 < 5 ? `<w:tab w:val="right" w:pos="${tw(colRight - colLeft)}"/>` : `<w:tab w:val="left" w:pos="${tw(s.x0 - colLeft)}"/>`)).join("")}</w:tabs>`
        : "";
    const align = opts.align ?? p.align;
    const flat = align === "center" || align === "right";
    const ind = flat ? "" : `<w:ind w:left="${tw(left)}"${hang < -1 ? ` w:hanging="${tw(-hang)}"` : hang > 1 ? ` w:firstLine="${tw(hang)}"` : ""}${opts.right ? ` w:right="${tw(opts.right)}"` : ""}/>`;
    const spacing = `<w:spacing w:before="${tw(Math.max(0, before))}" w:after="0" w:line="${tw(pitch)}" w:lineRule="${indic ? "atLeast" : "exact"}"/>`;
    const ppr = `<w:pPr>${opts.pageBreak ? "<w:pageBreakBefore/>" : ""}${num}${opts.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${opts.shade}"/>` : ""}${tabs}${spacing}${ind}${align !== "left" ? `<w:jc w:val="${align === "justify" ? "both" : align}"/>` : ""}</w:pPr>`;
    return `<w:p>${ppr}${opts.prefix ?? ""}${runs.map((r) => this.run(r)).join("")}</w:p>`;
  }

  tiny(before = 0, pageBreak = false, inner = "", extra = "") {
    return `<w:p><w:pPr>${pageBreak ? "<w:pageBreakBefore/>" : ""}<w:spacing w:before="${tw(Math.max(0, before))}" w:after="0" w:line="20" w:lineRule="exact"/>${extra}<w:rPr><w:sz w:val="2"/></w:rPr></w:pPr>${inner}</w:p>`;
  }

  table(t: Table, colLeft: number): string {
    const R = t.ys.length - 1,
      C = t.xs.length - 1;
    const at: (Cell | undefined)[][] = Array.from({ length: R }, () => Array(C));
    for (const c of t.cells) for (let r = 0; r < c.rowSpan; r++) for (let k = 0; k < c.colSpan; k++) at[c.row + r][c.col + k] = c;
    const line = t.ruled ? `w:val="single" w:sz="4" w:space="0" w:color="${t.borderColor || "000000"}"` : 'w:val="nil"';
    const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} ${line}/>`).join("");
    let x = `<w:tbl><w:tblPr><w:tblW w:w="${tw(t.x1 - t.x0)}" w:type="dxa"/><w:tblInd w:w="${tw(t.x0 - colLeft)}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${t.xs.slice(1).map((v, i) => `<w:gridCol w:w="${tw(v - t.xs[i])}"/>`).join("")}</w:tblGrid>`;
    const edge = (e?: Edge) => `w:val="single" w:sz="${Math.max(2, Math.round((e?.w ?? 1) * 8))}" w:space="0" w:color="${e?.color ?? "000000"}"`;
    const borderOf = (c: Cell) => {
      const [a, b] = [c.row === 0 ? t.lines?.get(0) : undefined, t.lines?.get(c.row + c.rowSpan)];
      return a || b ? `<w:tcBorders>${a ? `<w:top ${edge(a)}/>` : ""}${b ? `<w:bottom ${edge(b)}/>` : ""}</w:tcBorders>` : "";
    };
    for (let r = 0; r < R; r++) {
      const head = r === 0 && R > 3 && t.cells.filter((c) => c.row === 0).every((c) => c.fill || c.segs.every((s) => s.runs.every((q) => q.bold)));
      x += `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${tw(t.ys[r + 1] - t.ys[r])}" w:hRule="atLeast"/>${head ? "<w:tblHeader/>" : ""}</w:trPr>`;
      for (let c = 0; c < C; ) {
        const cell = at[r][c];
        if (!cell) {
          x += `<w:tc><w:tcPr><w:tcW w:w="${tw(t.xs[c + 1] - t.xs[c])}" w:type="dxa"/></w:tcPr>${this.tiny()}</w:tc>`;
          c++;
          continue;
        }
        const start = cell.row === r;
        const rows = start ? toRows(cell.segs) : [];
        const box = rows.length ? bbox(rows) : null;
        const gapTop = box ? box.y0 - cell.y0 : 0,
          gapBottom = box ? cell.y1 - box.y1 : 0;
        const mid = box && Math.abs(gapTop - gapBottom) < Math.max(3, (cell.y1 - cell.y0) * 0.15);
        const vAlign = mid ? '<w:vAlign w:val="center"/>' : box && gapBottom < gapTop * 0.4 ? '<w:vAlign w:val="bottom"/>' : "";
        x += `<w:tc><w:tcPr><w:tcW w:w="${tw(cell.x1 - cell.x0)}" w:type="dxa"/>${cell.colSpan > 1 ? `<w:gridSpan w:val="${cell.colSpan}"/>` : ""}${cell.rowSpan > 1 ? (start ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>") : ""}${borderOf(cell)}${cell.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${cell.fill}"/>` : ""}${vAlign}</w:tcPr>`;
        if (!box) x += this.tiny();
        else {
          let bottom = cell.y0;
          paragraphs(rows, cell, cell.x1 - 3).forEach((p, i) => {
            const pitch = p.pitch || p.size * 1.2;
            const top = p.lines[0].base - pitch * 0.8;
            const l = p.x0 - cell.x0,
              g = cell.x1 - p.x1;
            const single = p.lines.every((q) => q.segs.length === 1) && !p.bullet;
            const align = !single ? "left" : Math.abs(l - g) < 4 && l > 6 && p.lines.every((q) => Math.abs((q.x0 + q.x1) / 2 - (cell.x0 + cell.x1) / 2) < 4) ? "center" : g < l * 0.45 && l > 10 ? "right" : "left";
            let xml = this.para(p, cell.x0, cell.x1, i === 0 ? (mid || vAlign ? 0 : Math.max(0, top - cell.y0)) : top - bottom, { align });
            if (align === "right") xml = xml.replace('<w:jc w:val="right"/>', `<w:ind w:right="${tw(Math.max(2, g))}"/><w:jc w:val="right"/>`);
            x += xml;
            bottom = p.lines[p.lines.length - 1].base + pitch * 0.2;
          });
        }
        x += "</w:tc>";
        c = cell.col + cell.colSpan;
      }
      x += "</w:tr>";
    }
    return x + "</w:tbl>";
  }
}

// ----------------------------------------------------------------------------- page flow

type Block = { y0: number } & ({ kind: "para"; p: Para } | { kind: "table"; t: Table } | { kind: "pic"; pic: Pic } | { kind: "rule"; e: Edge });
type FlowCol = { x0: number; x1: number; textRight: number; blocks: Block[] };
type Flow = { y0: number; cols: FlowCol[] };

/** Text next to a picture or text drawn over it: the picture must float. */
const floats = (p: Pic, l: PageLayout) =>
  p.float ||
  l.segs.some((s) => s.y0 < p.y1 - 3 && s.y1 > p.y0 + 3 && !l.tables.some((t) => inside(s, t) && !inside(p, t))) || l.tables.some((t) => inside(p, t) || (t.y0 < p.y1 - 3 && t.y1 > p.y0 + 3));

export function pageFlow(l: PageLayout, L: number, R: number): { flows: Flow[]; floating: Pic[] } {
  const free = l.segs.filter((s) => !l.tables.some((t) => inside(s, t, 0)));
  const floating = l.pics.filter((p) => floats(p, l));
  const inline = l.pics.filter((p) => !floating.includes(p));
  const list: Band[] = bands(free, [...l.tables, ...inline], l.w);
  const flows: Flow[] = list.map((b) => {
    const multi = b.cols.length > 1;
    return {
      y0: b.y0,
      cols: b.cols.map((c) => {
        const textRight = Math.max(...c.segs.map((s) => s.x1));
        const col: FlowCol = { x0: multi ? c.x0 : L, x1: multi ? c.x1 : R, textRight, blocks: [] };
        const rows = toRows(c.segs);
        let from = 0;
        const plain = (to: number) => {
          if (to > from) for (const p of paragraphs(rows.slice(from, to), col, textRight)) col.blocks.push({ kind: "para", y0: p.y0, p });
        };
        for (const t of alignedTables(rows)) {
          plain(t.from);
          shadeCells(t.table, l.fills);
          col.blocks.push({ kind: "table", y0: t.table.y0, t: t.table });
          from = t.to + 1;
        }
        plain(rows.length);
        return col;
      }),
    };
  });
  const place = (b: Block, box: Box) => {
    const cx = (box.x0 + box.x1) / 2;
    for (const f of flows) {
      const y1 = Math.max(...f.cols.flatMap((c) => c.blocks.map((k) => (k.kind === "para" ? k.p.y1 : k.kind === "table" ? k.t.y1 : k.y0))));
      if (box.y0 < f.y0 - 2 || box.y0 > y1 + 2) continue;
      const col = f.cols.length === 1 ? f.cols[0] : f.cols.find((c) => cx >= c.x0 - 6 && cx <= c.x1 + 6 && box.x1 - box.x0 <= c.x1 - c.x0 + 20);
      if (col) return void col.blocks.push(b);
    }
    // on its own: join a neighbouring single-column flow, or start one
    const before = flows.filter((f) => f.y0 <= box.y0).sort((a, b2) => b2.y0 - a.y0)[0];
    if (before?.cols.length === 1) before.cols[0].blocks.push(b);
    else flows.push({ y0: box.y0, cols: [{ x0: L, x1: R, textRight: R, blocks: [b] }] });
    flows.sort((a, b2) => a.y0 - b2.y0);
  };
  for (const t of l.tables) place({ kind: "table", y0: t.y0, t }, t);
  for (const p of inline) place({ kind: "pic", y0: p.y0, pic: p }, p);
  for (const e of l.hs) if (e.b - e.a > 40 && !l.pics.some((p) => e.p > p.y0 && e.p < p.y1 && e.a >= p.x0 - 3 && e.b <= p.x1 + 3) && !tableRule(flows, e)) place({ kind: "rule", y0: e.p, e }, { x0: e.a, x1: e.b, y0: e.p, y1: e.p });
  for (const f of flows) for (const c of f.cols) c.blocks.sort((a, b) => a.y0 - b.y0);
  return { flows, floating };
}

/** Lines above, inside or below a table without a grid belong to its rows. */
function tableRule(flows: Flow[], e: Edge): boolean {
  for (const f of flows)
    for (const c of f.cols)
      for (const b of c.blocks) {
        if (b.kind !== "table" || b.t.ruled) continue;
        const t = b.t;
        const near = t.ys.reduce((best, y, i) => (Math.abs(y - e.p) < Math.abs(t.ys[best] - e.p) ? i : best), 0);
        if (e.p < t.y0 - 12 || e.p > t.y1 + 12 || e.b - e.a < (t.x1 - t.x0) * 0.6) continue;
        (t.lines ??= new Map()).set(near, e);
        return true;
      }
  return false;
}

const shadeOf = (box: Box, fills: Fill[]) => fills.filter((f) => f.x0 <= box.x0 + 2 && f.x1 >= box.x1 - 2 && f.y0 <= box.y0 + 3 && f.y1 >= box.y1 - 3).pop();

/** Right indent that makes the lines break where the PDF breaks them. */
function wrapRight(p: Para, c: FlowCol): number {
  if (p.lines.length < 2) return 0;
  const longest = Math.max(...p.lines.map((r) => r.x1));
  const limit = Math.min(...p.lines.slice(0, -1).map((r, i) => r.x1 + p.size * 0.25 + p.lines[i + 1].segs[0].firstWord));
  if (p.align === "justify") return Math.max(0, c.x1 - longest - 1);
  if (c.x1 < limit) return 0;
  return Math.max(0, c.x1 - (limit > longest ? longest + (limit - longest) * 0.6 : longest + 2));
}

export const pdfToWord: ToolFn = async (ctx, o) => {
  const { pages, layouts, name } = await loadLayouts(ctx, o, true);
  if (!layouts.some((l) => l.segs.length || l.pics.length)) throw new UserError("These pages are empty, so there is nothing to convert.");
  const header = takeStrip(layouts, "top"),
    footer = takeStrip(layouts, "bottom");
  const w = new Word();

  // shared margins keep the whole document in one section where possible
  const things = (l: PageLayout): Box[] => [...l.segs, ...l.tables, ...l.pics.filter((p) => !floats(p, l))];
  const sizes = new Map<string, { L: number; R: number; T: number; B: number }>();
  const sizeKey = (l: PageLayout) => `${Math.round(l.w)}x${Math.round(l.h)}`;
  for (const l of layouts) {
    const list = things(l);
    if (!list.length) continue;
    const b = bbox(list);
    const m = sizes.get(sizeKey(l)) ?? { L: Infinity, R: -Infinity, T: Infinity, B: -Infinity };
    m.L = Math.min(m.L, Math.max(0, b.x0));
    m.R = Math.max(m.R, Math.min(l.w, b.x1));
    m.T = Math.min(m.T, Math.max(0, b.y0 - 2));
    m.B = Math.max(m.B, Math.min(l.h, b.y1));
    sizes.set(sizeKey(l), m);
  }

  type Section = { key: string; l: PageLayout; cols: { x0: number; x1: number }[]; type: "nextPage" | "continuous"; xml: string[]; lead: number };
  const sections: Section[] = [];
  layouts.forEach((l, pi) => {
    const m = sizes.get(sizeKey(l)) ?? { L: 72, R: l.w - 72, T: 72, B: l.h - 72 };
    const { flows, floating } = pageFlow(l, m.L, m.R);
    // a coloured panel behind several lines (a sidebar, a cover) is drawn once, behind the text
    const panels = l.fills.filter((f) => f.color !== "ffffff" && f.y1 - f.y0 > 60 && !l.tables.some((t) => inside(f, t, 3)) && l.segs.filter((s) => inside(s, f, 2)).length > 2);
    l.fills = l.fills.filter((f) => !panels.includes(f));
    let fresh = true; // still at the top of the page
    let bottom = m.T;
    const anchors = [...panels.map(solid), ...floating].map((p) => w.drawing(p, { x: p.x0, dy: p.y0, behind: true })).join("");
    if (!flows.length) flows.push({ y0: m.T, cols: [{ x0: m.L, x1: m.R, textRight: m.R, blocks: [] }] });
    flows.forEach((f, fi) => {
      const single = f.cols.length === 1;
      let sec = sections[sections.length - 1];
      let pageBreak = false;
      if (single && sec && sec.key === sizeKey(l) && sec.cols.length === 1) pageBreak = fresh;
      else {
        sec = { key: sizeKey(l), l, cols: single ? [{ x0: m.L, x1: m.R }] : f.cols, type: fresh ? "nextPage" : "continuous", xml: [], lead: 0 };
        sections.push(sec);
      }
      let prefix = fi === 0 ? anchors : "";
      if (pageBreak && !(f.cols[0].blocks[0]?.kind === "para")) {
        sec.xml.push(w.tiny(0, true, prefix));
        pageBreak = false;
        prefix = "";
      } else if (prefix && f.cols[0].blocks[0]?.kind !== "para") {
        sec.xml.push(w.tiny(0, false, prefix));
        prefix = "";
      }
      // space above a group of columns goes before the section, so every column starts level
      if (!single) {
        const top = Math.min(...f.cols.map((c) => (c.blocks[0]?.kind === "para" ? c.blocks[0].p.lines[0].base - (c.blocks[0].p.pitch || c.blocks[0].p.size * 1.2) * 0.8 : c.blocks[0]?.y0 ?? Infinity)));
        if (top > bottom && top < Infinity && sec.type === "continuous") {
          sec.lead = top - bottom;
          bottom = top;
        }
      }
      const start = bottom;
      let deepest = bottom;
      f.cols.forEach((c, ci) => {
        bottom = start;
        if (ci) prefix = '<w:r><w:br w:type="column"/></w:r>';
        c.blocks.forEach((b) => {
          if (b.kind === "para") {
            const p = b.p;
            const pitch = p.pitch || p.size * 1.2;
            const shade = shadeOf(p, l.fills);
            const top = p.lines[0].base - pitch * 0.8;
            sec.xml.push(w.para(p, c.x0, c.x1, top - bottom, { shade: shade && shade.color !== "ffffff" ? shade.color : undefined, pageBreak, prefix, right: wrapRight(p, c) }));
            bottom = Math.max(bottom, p.lines[p.lines.length - 1].base + pitch * 0.2);
            prefix = "";
          } else {
            if (prefix) {
              sec.xml.push(w.tiny(0, false, prefix));
              prefix = "";
            }
            if (b.kind === "table") {
              sec.xml.push(w.tiny(b.t.y0 - bottom - 1), w.table(b.t, c.x0));
              bottom = Math.max(bottom, b.t.y1);
            } else if (b.kind === "pic") {
              const p = b.pic;
              const mid = Math.abs((p.x0 + p.x1) / 2 - (c.x0 + c.x1) / 2) < 6;
              sec.xml.push(`<w:p><w:pPr><w:spacing w:before="${tw(Math.max(0, p.y0 - bottom))}" w:after="0"/>${mid ? '<w:jc w:val="center"/>' : `<w:ind w:left="${tw(Math.max(0, p.x0 - c.x0))}"/>`}</w:pPr>${w.drawing(p)}</w:p>`);
              bottom = Math.max(bottom, p.y1 + 1);
            } else {
              const e = b.e;
              const bdr = `<w:pBdr><w:bottom w:val="single" w:sz="${Math.max(2, Math.round(e.w * 8))}" w:space="0" w:color="${e.color}"/></w:pBdr>`;
              sec.xml.push(`<w:p><w:pPr>${bdr}<w:spacing w:before="${tw(Math.max(0, e.p - bottom - 1))}" w:after="0" w:line="20" w:lineRule="exact"/><w:ind w:left="${tw(Math.max(0, e.a - c.x0))}" w:right="${tw(Math.max(0, c.x1 - e.b))}"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>`);
              bottom = Math.max(bottom, e.p);
            }
          }
          pageBreak = false;
        });
        deepest = Math.max(deepest, bottom);
      });
      bottom = deepest;
      if (prefix && !sec.xml.length) sec.xml.push(w.tiny(0, false, prefix));
      fresh = false;
    });
    void pi;
  });

  // header / footer parts
  const strip = (s: Strip | null, kind: "header" | "footer") => {
    if (!s) return "";
    const path = `word/${kind}1.xml`;
    w.part = path;
    const m = [...sizes.values()][0];
    const xml = s.rows
      .map((r, i) => {
        const [p] = paragraphs([r], { x0: m.L, x1: m.R });
        p.bullet = false;
        let x = w.para(p, m.L, m.R, 0);
        if (s.numberAt?.row === i) {
          // swap the printed number for a live page number
          let pos = 0;
          const { start, len } = s.numberAt;
          x = x.replace(/<w:tab\/>(?!<\/w:tabs>)|<w:t xml:space="preserve">([^<]*)<\/w:t>/g, (all, t: string | undefined) => {
            if (t === undefined) {
              pos++;
              return all;
            }
            const plain = t.replace(/&(amp|lt|gt|quot);/g, "?");
            const at = start - pos;
            pos += plain.length;
            if (at < 0 || at + len > plain.length || plain.length !== t.length) return all;
            const T = (v: string) => (v ? `<w:t xml:space="preserve">${v}</w:t>` : "");
            return `${T(t.slice(0, at))}<w:fldChar w:fldCharType="begin"/><w:instrText xml:space="preserve"> PAGE </w:instrText><w:fldChar w:fldCharType="separate"/>${T(t.slice(at, at + len))}<w:fldChar w:fldCharType="end"/>${T(t.slice(at + len))}`;
          });
        }
        return x;
      })
      .join("");
    const tag = kind === "header" ? "hdr" : "ftr";
    w.pkg.part(path, `<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${xml}</w:${tag}>`, `wordprocessingml.${kind}`);
    w.part = "word/document.xml";
    return `<w:${kind}Reference w:type="default" r:id="${w.pkg.rel(w.part, kind, `${kind}1.xml`)}"/>`;
  };
  const refs = strip(header, "header") + strip(footer, "footer");
  const titlePg = (header && !header.firstPage) || (footer && !footer.firstPage);
  const start = footer?.numberAt ? footer.start : header?.numberAt ? header.start : 1;

  const sectPr = (s: Section, i: number) => {
    const m = sizes.get(s.key) ?? { L: 72, R: s.l.w - 72, T: 72, B: s.l.h - 72 };
    const W = tw(s.l.w),
      H = tw(s.l.h);
    const multi = s.cols.length > 1;
    const left = multi ? s.cols[0].x0 : m.L,
      right = multi ? s.cols[s.cols.length - 1].x1 : m.R;
    const cols = multi
      ? `<w:cols w:num="${s.cols.length}" w:equalWidth="0">${s.cols.map((c, k) => `<w:col w:w="${tw(c.x1 - c.x0 + 1)}"${k + 1 < s.cols.length ? ` w:space="${tw(s.cols[k + 1].x0 - c.x1 - 1)}"` : ""}/>`).join("")}</w:cols>`
      : '<w:cols w:space="720"/>';
    // leave slack at the bottom: a replacement font can make the text a little longer
    const bottomRoom = Math.max(footer ? s.l.h - Math.min(...footer.rows.map((r) => r.y0)) + 4 : 14, Math.min(72, (s.l.h - m.B) * 0.5));
    const hd = header ? Math.max(10, Math.min(...header.rows.map((r) => r.y0))) : 20,
      ft = footer ? Math.max(10, s.l.h - Math.max(...footer.rows.map((r) => r.y1))) : 14;
    return `<w:sectPr>${i === 0 ? refs : ""}<w:type w:val="${i === 0 ? "nextPage" : s.type}"/><w:pgSz w:w="${W}" w:h="${H}"${W > H ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${tw(m.T)}" w:right="${tw(Math.max(0, s.l.w - right - 2))}" w:bottom="${tw(bottomRoom)}" w:left="${tw(left)}" w:header="${tw(hd)}" w:footer="${tw(ft)}" w:gutter="0"/>${i === 0 && start !== 1 && start >= 0 ? `<w:pgNumType w:start="${start}"/>` : ""}${cols}${i === 0 && titlePg ? "<w:titlePg/>" : ""}</w:sectPr>`;
  };
  let bodyXml = "";
  sections.forEach((s, i) => {
    bodyXml += s.xml.join("");
    bodyXml += i < sections.length - 1 ? (sections[i + 1].lead > 1 ? w.tiny(sections[i + 1].lead - 1) : "") + w.tiny().replace("</w:pPr>", `${sectPr(s, i)}</w:pPr>`) : (s.xml[s.xml.length - 1]?.endsWith("</w:tbl>") ? w.tiny() : "") + sectPr(s, i);
  });

  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
  const main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  w.pkg.rel("", "officeDocument", "word/document.xml");
  w.pkg.part("word/document.xml", `<w:document ${NS}><w:body>${bodyXml}</w:body></w:document>`, "wordprocessingml.document.main");
  w.pkg.rel("word/document.xml", "styles", "styles.xml");
  w.pkg.part("word/styles.xml", `<w:styles ${main}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/></w:tblPr></w:style></w:styles>`, "wordprocessingml.styles");
  w.pkg.rel("word/document.xml", "numbering", "numbering.xml");
  w.pkg.part("word/numbering.xml", `<w:numbering ${main}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`, "wordprocessingml.numbering");
  w.pkg.rel("word/document.xml", "settings", "settings.xml");
  w.pkg.part("word/settings.xml", `<w:settings ${main}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`, "wordprocessingml.settings");
  ctx.out(`${name}.docx`, w.pkg.bytes(), DOCX);
  ctx.summary.pages = pages.length;
};

export type { Seg };
