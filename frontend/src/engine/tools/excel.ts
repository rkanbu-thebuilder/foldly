/** PDF -> Excel (.xlsx): ruled and aligned tables with real numbers, merged cells and header styling. */
import { asBool, type ToolFn, UserError } from "../core";
import { alignedTables, bands, inside, type PageLayout, segText, shadeCells, type Table, toRows } from "../layout";
import { esc, Package } from "../ooxml";
import { loadLayouts } from "./word";

export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

type Value = { t: string; n?: number; fmt?: "int" | "dec" | "pct"; bold?: boolean; fill?: string; dark?: boolean; right?: boolean };
type Sheet = { title: string; rows: (Value | null)[][]; merges: [number, number, number, number][]; widths: number[] };

const NUM = /^[-+]?(?:\d{1,3}(?:,\d{2,3})*(?:,\d{3})|\d+)(?:\.\d+)?$/;

/** "₹1,25,000.50" -> 125000.5, "(1,200)" -> -1200, "12.5%" -> 0.125; anything else stays text. */
export function cellValue(s: string): { n: number; fmt: "int" | "dec" | "pct" } | null {
  let core = s.trim();
  const neg = /^\(.*\)$/.test(core) || /^\d.*-$/.test(core);
  core = core.replace(/^\(|\)$/g, "").replace(/-$/, "").replace(/^(-?)\s*(?:₹|rs\.?|inr|usd|eur|gbp|\$|€|£)\s*/i, "$1").replace(/\s*(₹|€|£|\/-)$/, "").replace(/−/g, "-").trim();
  const pct = core.endsWith("%");
  if (pct) core = core.slice(0, -1).trim();
  if (!NUM.test(core)) return null;
  const digits = core.replace(/\D/g, "");
  if (digits.length > 15) return null; // account and card numbers would lose digits
  if (/^[-+]?0\d/.test(core)) return null; // codes such as 00123
  let n = parseFloat(core.replace(/,/g, ""));
  if (neg) n = -n;
  if (pct) return { n: n / 100, fmt: "pct" };
  return { n, fmt: core.includes(".") ? "dec" : "int" };
}

export const colName = (i: number) => {
  let s = "";
  for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

export const pdfToExcel: ToolFn = async (ctx, o) => {
  const { layouts, pages, name } = await loadLayouts(ctx, o, false);
  const detect = o.detect ?? "auto";
  const numbers = asBool(o.numbers ?? true);

  const value = (text: string, more: Partial<Value> = {}): Value | null => {
    const t = text.replace(/\s+/g, " ").trim();
    if (!t && !more.fill) return null;
    const v = numbers ? cellValue(t) : null;
    return v ? { t, ...v, ...more } : { t, ...more };
  };
  const fromTable = (t: Table) => {
    const rows: (Value | null)[][] = Array.from({ length: t.ys.length - 1 }, () => Array(t.xs.length - 1).fill(null));
    const merges: Sheet["merges"] = [];
    for (const c of t.cells) {
      const lines = toRows(c.segs).map((r) => r.segs.map(segText).join(" "));
      const runs = c.segs.flatMap((s) => s.runs);
      rows[c.row][c.col] = value(lines.join(" "), {
        bold: runs.length > 0 && runs.every((r) => r.bold),
        fill: c.fill,
        dark: runs.length > 0 && runs.every((r) => r.color === "ffffff"),
      });
      if (c.rowSpan > 1 || c.colSpan > 1) merges.push([c.row, c.col, c.row + c.rowSpan - 1, c.col + c.colSpan - 1]);
    }
    const widths = t.xs.slice(1).map((x, i) => (x - t.xs[i]) / 5.4);
    // rows and columns without any text come from decoration
    const keepR = rows.map((r) => r.some((v) => v?.t)),
      keepC = widths.map((_, c) => rows.some((r) => r[c]?.t));
    const mapC = keepC.map(((n) => (k: boolean) => (k ? n++ : -1))(0));
    const mapR = keepR.map(((n) => (k: boolean) => (k ? n++ : -1))(0));
    const span = (map: number[], a: number, b: number) => map.slice(a, b + 1).filter((v) => v >= 0);
    return {
      rows: rows.filter((_, i) => keepR[i]).map((r) => r.filter((_, c) => keepC[c])),
      widths: widths.filter((_, c) => keepC[c]),
      merges: merges.flatMap(([r0, c0, r1, c1]) => {
        const r = span(mapR, r0, r1),
          c = span(mapC, c0, c1);
        return r.length * c.length > 1 && mapR[r0] >= 0 && mapC[c0] >= 0 ? [[r[0], c[0], r[r.length - 1], c[c.length - 1]] as [number, number, number, number]] : [];
      }),
    };
  };

  const tables: { page: number; y: number; data: ReturnType<typeof fromTable> }[] = [];
  const findTables = (l: PageLayout, page: number) => {
    const found: { y: number; t: Table }[] = [];
    if (detect !== "text") for (const t of l.tables) found.push({ y: t.y0, t });
    if (detect !== "lines") {
      const free = l.segs.filter((s) => detect === "text" || !l.tables.some((t) => inside(s, t, 0)));
      for (const b of bands(free, l.tables, l.w)) for (const c of b.cols) for (const t of alignedTables(toRows(c.segs), l.tables.length ? 3 : 2)) {
        shadeCells(t.table, l.fills);
        found.push({ y: t.table.y0, t: t.table });
      }
    }
    for (const f of found.sort((a, b) => a.y - b.y)) {
      const data = fromTable(f.t);
      if (data.rows.length >= 2 && data.rows[0].length >= 2) tables.push({ page, y: f.y, data });
    }
  };
  layouts.forEach((l, i) => findTables(l, pages[i]));
  if (!tables.length) {
    layouts.forEach((l, i) => {
      const rows = toRows(l.segs).map((r) => r.segs.map((s) => value(segText(s))));
      if (rows.length) tables.push({ page: pages[i], y: 0, data: { rows, widths: [], merges: [] } });
    });
    if (!tables.length) throw new UserError("No text was found in this PDF, so there is nothing to put in a spreadsheet.");
    ctx.notes.push("No table was found, so the text was exported line by line.");
  }

  // sheets
  const layout = o.layout ?? "sheet_per_table";
  const sheets = new Map<string, Sheet>();
  tables.forEach((t, i) => {
    const [key, title] = layout === "single" ? ["all", "Tables"] : layout === "sheet_per_page" ? [`p${t.page}`, `Page ${t.page + 1}`] : [`t${i}`, `Table ${i + 1} (p${t.page + 1})`];
    let s = sheets.get(key);
    if (!s) sheets.set(key, (s = { title, rows: [], merges: [], widths: [] }));
    if (s.rows.length) s.rows.push([], []);
    const base = s.rows.length;
    s.rows.push(...t.data.rows);
    s.merges.push(...t.data.merges.map(([a, b, c, d]) => [a + base, b, c + base, d] as [number, number, number, number]));
    t.data.rows.forEach((r) => r.forEach((v, c) => (s!.widths[c] = Math.max(s!.widths[c] ?? 8, Math.min(60, Math.max(t.data.widths[c] ?? 0, Math.min(46, [...(v?.t ?? "")].length + 2)))))));
  });

  // styles are collected while writing cells
  const fills = new Map<string, number>([["", 0]]);
  const styles = new Map<string, number>([["0|0|0|0", 0]]);
  const styleOf = (v: Value) => {
    const fill = v.fill && v.fill !== "ffffff" ? v.fill : "";
    if (!fills.has(fill)) fills.set(fill, fills.size + 1); // index 1 is reserved by Excel
    const font = (v.bold ? 1 : 0) + (v.dark && fill ? 2 : 0);
    const fmt = v.n === undefined ? 0 : v.fmt === "pct" ? 10 : v.fmt === "dec" ? 4 : 3;
    const wrap = v.n === undefined && v.t.length > 40 ? 1 : 0;
    const k = `${fmt}|${font}|${fills.get(fill)}|${wrap}`;
    if (!styles.has(k)) styles.set(k, styles.size);
    return styles.get(k)!;
  };

  const pkg = new Package();
  pkg.rel("", "officeDocument", "xl/workbook.xml");
  const M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const list: string[] = [];
  let n = 0;
  for (const s of sheets.values()) {
    n++;
    const rid = pkg.rel("xl/workbook.xml", "worksheet", `worksheets/sheet${n}.xml`);
    list.push(`<sheet name="${esc(s.title.slice(0, 31))}" sheetId="${n}" r:id="${rid}"/>`);
    const data = s.rows
      .map((r, ri) => {
        const cells = r
          .map((v, ci) => {
            if (!v) return "";
            const ref = `${colName(ci)}${ri + 1}`,
              st = styleOf(v);
            if (v.n !== undefined) return `<c r="${ref}" s="${st}"><v>${v.n}</v></c>`;
            return v.t ? `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${esc(v.t)}</t></is></c>` : `<c r="${ref}" s="${st}"/>`;
          })
          .join("");
        return cells ? `<row r="${ri + 1}">${cells}</row>` : "";
      })
      .join("");
    const cols = s.widths.length ? `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${(w ?? 9).toFixed(1)}" customWidth="1"/>`).join("")}</cols>` : "";
    const merges = s.merges.length ? `<mergeCells count="${s.merges.length}">${s.merges.map(([a, b, c, d]) => `<mergeCell ref="${colName(b)}${a + 1}:${colName(d)}${c + 1}"/>`).join("")}</mergeCells>` : "";
    const pane = layout === "sheet_per_table" && s.rows.length > 3 && !s.merges.some(([a, , c]) => a === 0 && c > 0) ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : "";
    pkg.part(`xl/worksheets/sheet${n}.xml`, `<worksheet ${M}><sheetViews><sheetView workbookViewId="0"${n === 1 ? ' tabSelected="1"' : ""}>${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${data}</sheetData>${merges}</worksheet>`, "spreadsheetml.worksheet");
  }
  const font = (b: boolean, white: boolean) => `<font>${b ? "<b/>" : ""}<sz val="11"/>${white ? '<color rgb="FFFFFFFF"/>' : ""}<name val="Calibri"/></font>`;
  const fillXml = [...fills.keys()].filter(Boolean).map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c.toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`);
  const xfs = [...styles.keys()].map((k) => {
    const [fmt, f, fill, wrap] = k.split("|");
    return `<xf numFmtId="${fmt}" fontId="${f}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top"${wrap === "1" ? ' wrapText="1"' : ""}/></xf>`;
  });
  pkg.rel("xl/workbook.xml", "styles", "styles.xml");
  pkg.part(
    "xl/styles.xml",
    `<styleSheet ${M}><fonts count="4">${font(false, false)}${font(true, false)}${font(false, true)}${font(true, true)}</fonts><fills count="${fillXml.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fillXml.join("")}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "spreadsheetml.styles",
  );
  pkg.part("xl/workbook.xml", `<workbook ${M} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${list.join("")}</sheets></workbook>`, "spreadsheetml.sheet.main");
  ctx.out(`${name}.xlsx`, pkg.bytes(), XLSX);
  ctx.summary.tables = tables.length;
  ctx.summary.sheets = sheets.size;
};
