/** CSV -> a plain .xlsx, with every value exactly as written in the file and numbers on the right. */
import { cellValue, colName } from "./tools/excel";
import { esc, Package } from "./ooxml";

/** UTF-8 or UTF-16 when the file says or shows so, otherwise what Excel on Windows writes. */
function decode(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return new TextDecoder("windows-1252").decode(b);
  }
}

export function parseCsv(text: string): string[][] {
  const hint = /^sep=(.)\r?\n/i.exec(text);
  if (hint) text = text.slice(hint[0].length);
  // the separator is the one used most in the first line, outside quotes
  const first = (/^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)?.[0] ?? "").replace(/"(?:[^"]|"")*"/g, "");
  const count = (c: string) => first.split(c).length;
  const sep = hint?.[1] ?? [",", ";", "\t", "|"].reduce((a, c) => (count(c) > count(a) ? c : a));
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') (cell += '"'), i++;
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) rows[rows.length - 1].push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows[rows.length - 1].push(cell);
      cell = "";
      rows.push([]);
    } else cell += c;
  }
  rows[rows.length - 1].push(cell);
  while (rows.length && rows[rows.length - 1].every((v) => !v.trim())) rows.pop();
  return rows;
}

export function csvToXlsx(bytes: Uint8Array): Uint8Array {
  const rows = parseCsv(decode(bytes));
  const widths: number[] = [];
  for (const r of rows) r.forEach((v, c) => (widths[c] = Math.max(widths[c] ?? 6, Math.min(50, Math.max(...v.split("\n").map((l) => [...l].length)) + 2))));
  const M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const data = rows
    .map((r, i) => {
      const cells = r.map((v, c) => (v ? `<c r="${colName(c)}${i + 1}" s="${cellValue(v) ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>` : ""));
      return `<row r="${i + 1}">${cells.join("")}</row>`;
    })
    .join("");
  const pkg = new Package();
  pkg.rel("", "officeDocument", "xl/workbook.xml");
  const id = pkg.rel("xl/workbook.xml", "worksheet", "worksheets/sheet1.xml");
  pkg.rel("xl/workbook.xml", "styles", "styles.xml");
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
  pkg.part("xl/worksheets/sheet1.xml", `<worksheet ${M}>${cols}<sheetData>${data}</sheetData><pageSetup paperSize="9"/></worksheet>`, "spreadsheetml.worksheet");
  const xf = (h: string) => `<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"${h}/></xf>`;
  pkg.part(
    "xl/styles.xml",
    `<styleSheet ${M}><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2">${xf("")}${xf(' horizontal="right"')}</cellXfs></styleSheet>`,
    "spreadsheetml.styles",
  );
  pkg.part("xl/workbook.xml", `<workbook ${M} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="${id}"/></sheets></workbook>`, "spreadsheetml.sheet.main");
  return pkg.bytes();
}
