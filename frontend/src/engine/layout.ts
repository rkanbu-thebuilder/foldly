/**
 * Page layout analysis for the PDF -> Word / Excel / PowerPoint converters.
 * A PDF only stores positioned glyphs and lines; this rebuilds what an editor needs: styled text segments, rows,
 * paragraphs, tables (ruled or aligned), columns, pictures and drawings. Units are points, y grows downwards.
 */
import * as mupdf from "mupdf";

export type Run = { text: string; font: string; size: number; bold: boolean; italic: boolean; color: string; underline?: boolean; href?: string };
export type Box = { x0: number; y0: number; x1: number; y1: number };
/** Text on one baseline without big gaps. */
export type Seg = Box & { runs: Run[]; base: number; size: number; firstWord: number; at?: number[] }; // at: x of every character
export type Edge = { p: number; a: number; b: number; w: number; color: string }; // position, from, to, width
export type Fill = Box & { color: string };
export type Pic = Box & { bytes: Uint8Array; mime: "image/png" | "image/jpeg"; float?: boolean };
export type Cell = Box & { row: number; col: number; rowSpan: number; colSpan: number; segs: Seg[]; fill?: string };
export type Table = Box & { xs: number[]; ys: number[]; cells: Cell[]; ruled: boolean; borderColor: string; lines?: Map<number, Edge> }; // lines: a rule under row n (0 = above the first)
export type PageLayout = { w: number; h: number; segs: Seg[]; hs: Edge[]; vs: Edge[]; fills: Fill[]; pics: Pic[]; tables: Table[]; hiddenText: boolean };

export const segText = (s: Seg) => s.runs.map((r) => r.text).join("");
export const inside = (a: Box, b: Box, tol = 2) => {
  const cx = (a.x0 + a.x1) / 2,
    cy = (a.y0 + a.y1) / 2;
  return cx >= b.x0 - tol && cx <= b.x1 + tol && cy >= b.y0 - tol && cy <= b.y1 + tol;
};
const overlapsY = (a: Box, b: Box, tol = 0) => a.y0 < b.y1 - tol && a.y1 > b.y0 + tol;
const overlapsX = (a: Box, b: Box, tol = 0) => a.x0 < b.x1 - tol && a.x1 > b.x0 + tol;

// ----------------------------------------------------------------------------- fonts & colours

const FAMILY: [RegExp, string][] = [
  [/^(arial|helvetica|nimbussan|liberationsans(?!narrow)|arimo)/i, "Arial"],
  [/^(timesnewroman|times|nimbusrom|liberationserif|tinos)/i, "Times New Roman"],
  [/^(couriernew|courier|nimbusmon|liberationmono|cousine)/i, "Courier New"],
  [/^(calibri|carlito)/i, "Calibri"],
  [/^(cambria|caladea)/i, "Cambria"],
  [/^(cmr|cmbx|cmti|lmroman|sfrm)/i, "Times New Roman"],
  [/^notosanstamil/i, "Nirmala UI"],
];
const familyCache = new Map<string, string>();
export function fontFamily(raw: string): string {
  let f = familyCache.get(raw);
  if (f) return f;
  const name = raw.replace(/^[A-Z]{6}\+/, "");
  const compact = name.replace(/[\s_]/g, "");
  f = FAMILY.find(([re]) => re.test(compact))?.[1];
  if (!f) {
    f = name.split(/[-,]/)[0].replace(/(PS)?MT$|PS$/, "").replace(/_/g, " ");
    f = f.replace(/(Bold|Italic|Oblique|Regular|Light|Medium|SemiBold|Semibold|Black)+$/, "") || f;
    if (!f.includes(" ")) f = f.replace(/([a-z])([A-Z])/g, "$1 $2");
    f = f.trim();
    if (!f || /^(T3|Type3|F\d+|C\d+_|Unknown)/i.test(f)) f = "Arial";
  }
  familyCache.set(raw, f);
  return f;
}

const hx = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
export function toHex(color: number[] | undefined, n = color?.length ?? 0): string {
  if (!color || !n) return "000000";
  if (n === 1) return hx(color[0]).repeat(3);
  if (n === 4) return [0, 1, 2].map((i) => hx((1 - color[i]) * (1 - color[3]))).join("");
  return color.slice(0, 3).map(hx).join("");
}
export const luminance = (hex: string) => {
  const v = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2];
};

// ----------------------------------------------------------------------------- text

export const INDIC = /[\u0900-\u0dff]/;
const SIGN = /[\u0900-\u0903\u093a-\u094d\u0981-\u0983\u09bc-\u09cd\u0a01-\u0a03\u0a3c-\u0a4d\u0a81-\u0a83\u0abc-\u0acd\u0b01-\u0b03\u0b3c-\u0b4d\u0bbe-\u0bcd\u0c00-\u0c04\u0c3c-\u0c4d\u0c81-\u0c83\u0cbc-\u0ccd\u0d00-\u0d03\u0d3b-\u0d4d]/;
const ZERO_WIDTH = /[\u200b\ufeff\u00ad]/;

function readSegs(page: mupdf.Page, st: mupdf.StructuredText, pics: { bbox: mupdf.Rect; transform: mupdf.Matrix; image: mupdf.Image }[], turned: Box[] = []): Seg[] {
  const segs: Seg[] = [];
  let cur: Seg | null = null;
  let horizontal = true;
  let lastX = 0;
  let wordOpen = true;
  let space = false; // a space was read but not written yet
  let lastC = "";
  let newLine = false;
  const end = () => {
    space = false;
    if (cur) {
      const last = cur.runs[cur.runs.length - 1];
      if (last) last.text = last.text.replace(/\s+$/, "");
      cur.runs = cur.runs.filter((r) => r.text);
      if (cur.runs.length) {
        if (wordOpen) cur.firstWord = cur.x1 - cur.x0;
        cur.size = mainSize(cur.runs);
        segs.push(cur);
      }
    }
    cur = null;
  };
  st.walk({
    onImageBlock: (bbox, transform, image) => void pics.push({ bbox, transform, image }),
    beginLine: (_b, wmode, dir) => {
      newLine = true;
      horizontal = wmode === 0 && dir[0] > 0.98;
      if (!horizontal) turned.push({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    },
    onChar: (c, origin, font, size, q, color) => {
      if (!horizontal && c.trim()) {
        const t = turned[turned.length - 1];
        for (let k = 0; k < 8; k += 2) {
          t.x0 = Math.min(t.x0, q[k]);
          t.x1 = Math.max(t.x1, q[k]);
          t.y0 = Math.min(t.y0, q[k + 1]);
          t.y1 = Math.max(t.y1, q[k + 1]);
        }
      }
      if (!horizontal || ZERO_WIDTH.test(c) || c === "\ufffd") return;
      if (c === "\u00a0" || c === "\t") c = " ";
      if (c.charCodeAt(0) < 32) return;
      const x0 = Math.min(q[0], q[4]),
        x1 = Math.max(q[2], q[6]),
        y0 = Math.min(q[1], q[3]),
        y1 = Math.max(q[5], q[7]);
      if (c === " ") {
        // a guessed space inside a syllable is as wide as the gap; a typed one is narrow
        if (cur && !(SIGN.test(lastC) && x1 - x0 > size * 0.45)) space = true;
        return;
      }
      // PDFs often store a whole Indic syllable on its first glyph, which leaves a hole after a vowel sign
      const hole = SIGN.test(lastC) && INDIC.test(c) && x0 - lastX < size * 1.7 && x0 - lastX > -size;
      // a wide jump starts a new segment (columns, tabs, table cells)
      if (cur && !(hole && Math.abs(origin[1] - cur.base) < 1) && (newLine || x0 - lastX > size * 1.7 || lastX - x0 > size * 3)) end();
      newLine = false;
      if (space && cur) {
        cur.runs[cur.runs.length - 1].text += " ";
        cur.at!.push(lastX);
        if (wordOpen) {
          cur.firstWord = cur.x1 - cur.x0;
          wordOpen = false;
        }
      }
      space = false;
      lastC = c;
      const name = font.getName();
      const style = {
        font: fontFamily(name),
        size: Math.round(size * 2) / 2,
        bold: font.isBold() || /bold|black|heavy|demi/i.test(name),
        italic: font.isItalic() || /italic|oblique/i.test(name),
        color: toHex(color as number[]),
      };
      if (!cur) {
        cur = { x0, y0, x1, y1, base: origin[1], size, firstWord: 0, at: [], runs: [{ text: c, ...style }] };
        wordOpen = true;
      } else {
        const r = cur.runs[cur.runs.length - 1];
        if (r.font === style.font && r.size === style.size && r.bold === style.bold && r.italic === style.italic && r.color === style.color) r.text += c;
        else cur.runs.push({ text: c, ...style });
        cur.x1 = Math.max(cur.x1, x1);
        cur.y0 = Math.min(cur.y0, y0);
        cur.y1 = Math.max(cur.y1, y1);
      }
      for (let k = 0; k < c.length; k++) cur.at!.push(x0);
      lastX = x1;
    },
  });
  end();
  // web links
  for (const l of page.getLinks()) {
    const uri = l.getURI();
    if (!/^(https?|mailto):/i.test(uri)) continue;
    const b = l.getBounds();
    const box = { x0: b[0], y0: b[1], x1: b[2], y1: b[3] };
    for (const s of segs) if (overlapsY(s, box, 2) && overlapsX(s, box, 1)) splitRuns(s, box.x0, box.x1, (r) => void (r.href = uri));
  }
  return segs;
}

const mainSize = (runs: Run[]) => {
  const by = new Map<number, number>();
  for (const r of runs) by.set(r.size, (by.get(r.size) ?? 0) + r.text.length);
  return [...by].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 11;
};

/** Apply `fn` to the characters of the segment that sit between x0 and x1. */
function splitRuns(s: Seg, x0: number, x1: number, fn: (r: Run) => void) {
  const full = segText(s);
  const total = full.length;
  const at = s.at && s.at.length >= total ? s.at : Array.from(full, (_, i) => s.x0 + ((s.x1 - s.x0) * i) / total);
  const mid = (i: number) => (at[i] + (i + 1 < total ? at[i + 1] : s.x1)) / 2;
  let a = 0;
  while (a < total && (mid(a) < x0 || full[a] === " ")) a++;
  let b = total;
  while (b > a && (mid(b - 1) > x1 || full[b - 1] === " ")) b--;
  if (b <= a) return;
  const out: Run[] = [];
  let pos = 0;
  for (const r of s.runs) {
    const cut = [0, Math.max(0, Math.min(r.text.length, a - pos)), Math.max(0, Math.min(r.text.length, b - pos)), r.text.length];
    for (let k = 0; k < 3; k++) {
      const text = r.text.slice(cut[k], cut[k + 1]);
      if (!text) continue;
      const part = { ...r, text };
      if (k === 1) fn(part);
      out.push(part);
    }
    pos += r.text.length;
  }
  s.runs = out;
}

// ----------------------------------------------------------------------------- vector graphics

type Shape = Box & { complex: boolean };

function readVectors(page: mupdf.Page, W: number, H: number) {
  const hs: Edge[] = [],
    vs: Edge[] = [],
    fills: Fill[] = [],
    shapes: Shape[] = [];
  let hidden = 0,
    shown = 0;
  const rgb = (cs: mupdf.ColorSpace, c: number[]) => {
    const n = cs.getNumberOfComponents();
    if (cs.isRGB() || cs.isGray() || cs.isCMYK()) return toHex(c, n);
    return n === 1 ? hx(1 - c[0]).repeat(3) : "808080";
  };
  const subpaths = (path: mupdf.Path, m: mupdf.Matrix) => {
    const subs: { pts: [number, number][]; curved: boolean; closed: boolean }[] = [];
    const t = (x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const cur = () => subs[subs.length - 1];
    path.walk({
      moveTo: (x, y) => void subs.push({ pts: [t(x, y)], curved: false, closed: false }),
      lineTo: (x, y) => void cur()?.pts.push(t(x, y)),
      curveTo: (x1, y1, x2, y2, x3, y3) => {
        const c = cur();
        if (!c) return;
        c.pts.push(t(x1, y1), t(x2, y2), t(x3, y3));
        c.curved = true;
      },
      closePath: () => void (cur() && (cur().closed = true)),
    });
    return subs.filter((s) => s.pts.length > 1);
  };
  const boxOf = (pts: [number, number][]): Box => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of pts) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    return { x0, y0, x1, y1 };
  };
  const offPage = (b: Box) => b.x1 < 0 || b.y1 < 0 || b.x0 > W || b.y0 > H;
  const isRect = (s: { pts: [number, number][]; curved: boolean }, b: Box) =>
    !s.curved && s.pts.length <= 6 && s.pts.every(([x, y]) => (Math.abs(x - b.x0) < 0.6 || Math.abs(x - b.x1) < 0.6) && (Math.abs(y - b.y0) < 0.6 || Math.abs(y - b.y1) < 0.6));
  const addH = (y: number, a: number, b: number, w: number, color: string) => b - a > 3 && hs.push({ p: y, a, b, w, color });
  const addV = (x: number, a: number, b: number, w: number, color: string) => b - a > 3 && vs.push({ p: x, a, b, w, color });

  const dev = new mupdf.Device({
    fillText: () => void shown++,
    strokeText: () => void shown++,
    ignoreText: () => void hidden++,
    fillPath: (path, _eo, ctm, cs, color, alpha) => {
      if (alpha < 0.05) return;
      const c = rgb(cs, color);
      for (const s of subpaths(path, ctm)) {
        const b = boxOf(s.pts);
        if (offPage(b)) continue;
        const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
        if (isRect(s, b)) {
          if (h <= 3 && w > 3 * h) addH((b.y0 + b.y1) / 2, b.x0, b.x1, h, c);
          else if (w <= 3 && h > 3 * w) addV((b.x0 + b.x1) / 2, b.y0, b.y1, w, c);
          else {
            fills.push({ ...b, color: c });
            if (c !== "ffffff") shapes.push({ ...b, complex: false });
          }
        } else if (c !== "ffffff" || w * h < W * H * 0.5) {
          shapes.push({ ...b, complex: true });
          if (w > 60 && h > 10) fills.push({ ...b, color: c }); // rounded box behind text
        }
      }
    },
    strokePath: (path, stroke, ctm, cs, color, alpha) => {
      if (alpha < 0.05) return;
      const c = rgb(cs, color);
      const lw = Math.max(0.25, stroke.getLineWidth() * Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])));
      for (const s of subpaths(path, ctm)) {
        const b = boxOf(s.pts);
        if (offPage(b)) continue;
        const pts = s.closed ? [...s.pts, s.pts[0]] : s.pts;
        const axis = !s.curved && pts.every((p, i) => !i || Math.abs(p[0] - pts[i - 1][0]) < 0.6 || Math.abs(p[1] - pts[i - 1][1]) < 0.6);
        if (!axis) {
          shapes.push({ ...b, complex: true });
          continue;
        }
        for (let i = 1; i < pts.length; i++) {
          const [p, q] = [pts[i - 1], pts[i]];
          if (Math.abs(p[1] - q[1]) < 0.6) addH(p[1], Math.min(p[0], q[0]), Math.max(p[0], q[0]), lw, c);
          else addV(p[0], Math.min(p[1], q[1]), Math.max(p[1], q[1]), lw, c);
        }
        if (pts.length > 6) shapes.push({ ...b, complex: true });
      }
    },
    fillShade: (_s, ctm) => void shapes.push({ x0: ctm[4], y0: ctm[5], x1: ctm[4], y1: ctm[5], complex: false }),
  });
  page.run(dev, mupdf.Matrix.identity);
  dev.close();
  return { hs, vs, fills, shapes, hidden, shown };
}

/** Join touching pieces of the same line (tables are often drawn cell by cell). */
function joinEdges(edges: Edge[]): Edge[] {
  const out: Edge[] = [];
  for (const e of [...edges].sort((a, b) => a.p - b.p || a.a - b.a)) {
    const m = out.find((o) => Math.abs(o.p - e.p) < 1.5 && e.a <= o.b + 2 && e.b >= o.a - 2);
    if (m) {
      m.a = Math.min(m.a, e.a);
      m.b = Math.max(m.b, e.b);
      m.w = Math.max(m.w, e.w);
    } else out.push({ ...e });
  }
  return out;
}

const cluster = (values: number[], tol: number) => {
  const out: number[][] = [];
  for (const v of [...values].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && v - last[last.length - 1] <= tol) last.push(v);
    else out.push([v]);
  }
  return out.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
};

// ----------------------------------------------------------------------------- tables with lines

function ruledTables(segs: Seg[], hs0: Edge[], vs0: Edge[], fills: Fill[]): Table[] {
  // coloured cell backgrounds also mark cell borders
  const fh: Edge[] = [],
    fv: Edge[] = [];
  for (const f of fills) {
    if (f.x1 - f.x0 < 12 || f.y1 - f.y0 < 7) continue;
    fh.push({ p: f.y0, a: f.x0, b: f.x1, w: 0, color: f.color }, { p: f.y1, a: f.x0, b: f.x1, w: 0, color: f.color });
    fv.push({ p: f.x0, a: f.y0, b: f.y1, w: 0, color: f.color }, { p: f.x1, a: f.y0, b: f.y1, w: 0, color: f.color });
  }
  const hs = joinEdges([...hs0.filter((e) => e.b - e.a > 8), ...fh]);
  const vs = joinEdges([...vs0.filter((e) => e.b - e.a > 5), ...fv]);
  if (hs.length < 2 || vs.length < 2) return [];
  // connected groups of crossing lines
  const T = 3;
  const parent = Array.from({ length: hs.length + vs.length }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  hs.forEach((h, i) =>
    vs.forEach((v, j) => {
      if (v.p >= h.a - T && v.p <= h.b + T && h.p >= v.a - T && h.p <= v.b + T) parent[find(i)] = find(hs.length + j);
    }),
  );
  const groups = new Map<number, { h: Edge[]; v: Edge[] }>();
  hs.forEach((h, i) => {
    const g = groups.get(find(i)) ?? { h: [], v: [] };
    g.h.push(h);
    groups.set(find(i), g);
  });
  vs.forEach((v, j) => {
    const g = groups.get(find(hs.length + j)) ?? { h: [], v: [] };
    g.v.push(v);
    groups.set(find(hs.length + j), g);
  });

  const tables: Table[] = [];
  for (const g of groups.values()) {
    const xs = cluster(g.v.map((v) => v.p), T),
      ys = cluster(g.h.map((h) => h.p), T);
    if (xs.length < 2 || ys.length < 2 || (xs.length - 1) * (ys.length - 1) < 2) continue;
    const R = ys.length - 1,
      C = xs.length - 1;
    if (R * C > 20000) continue;
    const covers = (edges: Edge[], p: number, a: number, b: number) => {
      let sum = 0;
      for (const e of edges) if (Math.abs(e.p - p) <= T) sum += Math.max(0, Math.min(e.b, b) - Math.max(e.a, a));
      return sum >= (b - a) * 0.6;
    };
    // merge elementary cells that have no line between them
    const id = Array.from({ length: R }, () => new Int32Array(C).fill(-1));
    const cells: Cell[] = [];
    for (let r = 0; r < R; r++)
      for (let c = 0; c < C; c++) {
        if (id[r][c] >= 0) continue;
        let cs = 1;
        while (c + cs < C && id[r][c + cs] < 0 && !covers(g.v, xs[c + cs], ys[r], ys[r + 1])) cs++;
        let rs = 1;
        const open = (row: number) => {
          for (let k = 0; k < cs; k++) if (id[row][c + k] >= 0 || covers(g.h, ys[row], xs[c + k], xs[c + k + 1])) return false;
          for (let k = 1; k < cs; k++) if (covers(g.v, xs[c + k], ys[row], ys[row + 1])) return false;
          return true;
        };
        while (r + rs < R && open(r + rs)) rs++;
        const cell: Cell = { row: r, col: c, rowSpan: rs, colSpan: cs, x0: xs[c], y0: ys[r], x1: xs[c + cs], y1: ys[r + rs], segs: [] };
        for (let i = 0; i < rs; i++) for (let k = 0; k < cs; k++) id[r + i][c + k] = cells.length;
        cells.push(cell);
      }
    const box = { x0: xs[0], y0: ys[0], x1: xs[C], y1: ys[R] };
    let text = 0;
    for (const s of segs) {
      if (!inside(s, box, 0)) continue;
      const c = cells.find((k) => inside(s, k, 0));
      if (c) {
        c.segs.push(s);
        text++;
      }
    }
    const used = cells.filter((c) => c.segs.length);
    if (cells.length < 2 || !text || used.length < Math.max(2, cells.length * 0.25)) continue;
    // a page frame or a box with prose is not a table
    if (used.length < 3 && used.some((c) => c.segs.length > 12)) continue;
    for (const c of cells) {
      const f = fills.filter((q) => q.color !== "ffffff" && q.x0 <= c.x0 + 4 && q.x1 >= c.x1 - 4 && q.y0 <= c.y0 + 4 && q.y1 >= c.y1 - 4).pop();
      if (f) c.fill = f.color;
    }
    const real = [...g.h, ...g.v].filter((e) => e.w > 0);
    tables.push({ ...box, xs, ys, cells, ruled: real.length > 0, borderColor: real[0]?.color ?? "" });
  }
  // keep the outermost of nested grids
  return tables.filter((t) => !tables.some((o) => o !== t && o.x0 <= t.x0 + 1 && o.x1 >= t.x1 - 1 && o.y0 <= t.y0 + 1 && o.y1 >= t.y1 - 1 && o.cells.length >= t.cells.length));
}

// ----------------------------------------------------------------------------- rows, aligned tables, columns

export type Row = Box & { segs: Seg[]; base: number };

export function toRows(segs: Seg[]): Row[] {
  const rows: Row[] = [];
  for (const s of [...segs].sort((a, b) => a.base - b.base || a.x0 - b.x0)) {
    const r = rows.slice(-3).find((q) => Math.abs(q.base - s.base) < Math.max(2, s.size * 0.35) && !q.segs.some((o) => overlapsX(o, s, 1)));
    if (r) {
      r.segs.push(s);
      r.x0 = Math.min(r.x0, s.x0);
      r.x1 = Math.max(r.x1, s.x1);
      r.y0 = Math.min(r.y0, s.y0);
      r.y1 = Math.max(r.y1, s.y1);
    } else rows.push({ x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, base: s.base, segs: [s] });
  }
  for (const r of rows) r.segs.sort((a, b) => a.x0 - b.x0);
  return rows.sort((a, b) => a.base - b.base);
}

const mergeIntervals = (list: [number, number][], gap: number) => {
  const out: [number, number][] = [];
  for (const [a, b] of [...list].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a - last[1] < gap) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
};

/** Tables without lines: runs of rows whose pieces line up in the same columns. */
/** A plain coloured box as a picture. */
export function solid(f: Fill): Pic {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 8, 8], false);
  const px = pix.getPixels();
  for (let i = 0; i < px.length; i++) px[i] = parseInt(f.color.slice((i % 3) * 2, (i % 3) * 2 + 2), 16);
  const bytes = new Uint8Array(pix.asPNG());
  pix.destroy();
  return { x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1, bytes, mime: "image/png" };
}

const MARKER = /^([•●○▪■◦‣∙·➢➤✓✔❖\uf0b7\uf0a7\uf0d8-]|\(?[0-9a-zA-Z]{1,3}[.)])$/;
const listItem = (r: Row) => r.segs.length === 2 && MARKER.test(segText(r.segs[0]));

export function alignedTables(rows: Row[], minRows = 3): { from: number; to: number; table: Table }[] {
  const out: { from: number; to: number; table: Table }[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].segs.length < 2 || listItem(rows[i])) {
      i++;
      continue;
    }
    let j = i;
    let cols = rows[i].segs.map((s) => [s.x0, s.x1] as [number, number]);
    let last = i;
    while (j + 1 < rows.length) {
      const next = rows[j + 1];
      const pitch = next.base - rows[j].base;
      const sameShape = next.segs.length >= 3 && next.segs.length === rows[j].segs.length; // roomy rows
      if (pitch > Math.max(34, next.segs[0].size * 3.2) * (sameShape ? 1.6 : 1)) break;
      const merged = mergeIntervals([...cols, ...next.segs.map((s) => [s.x0, s.x1] as [number, number])], 3);
      if (merged.length < Math.max(2, Math.min(cols.length, 3))) break;
      if (next.segs.length < 2 && !(last === j || last === j - 1)) break;
      if (merged.length < cols.length - 1 || listItem(next)) break;
      cols = merged;
      j++;
      if (next.segs.length >= 2) last = j;
    }
    const block = rows.slice(i, last + 1);
    const multi = block.filter((r) => r.segs.length >= 2).length;
    const count = block.reduce((n, r) => n + r.segs.length, 0);
    if (cols.length >= 2 && multi >= minRows && count >= block.length * cols.length * 0.45) {
      const x = [cols[0][0] - 3];
      for (let k = 1; k < cols.length; k++) x.push((cols[k - 1][1] + cols[k][0]) / 2);
      x.push(cols[cols.length - 1][1] + 3);
      const y = [block[0].y0 - 2];
      for (let k = 1; k < block.length; k++) y.push((block[k - 1].y1 + block[k].y0) / 2);
      y.push(block[block.length - 1].y1 + 2);
      const cells: Cell[] = [];
      block.forEach((r, ri) => {
        for (let c = 0; c < cols.length; c++)
          cells.push({ row: ri, col: c, rowSpan: 1, colSpan: 1, x0: x[c], x1: x[c + 1], y0: y[ri], y1: y[ri + 1], segs: r.segs.filter((s) => (s.x0 + s.x1) / 2 >= x[c] && (s.x0 + s.x1) / 2 < x[c + 1]) });
      });
      out.push({ from: i, to: last, table: { x0: x[0], y0: y[0], x1: x[cols.length], y1: y[block.length], xs: x, ys: y, cells, ruled: false, borderColor: "" } });
      i = last + 1;
    } else i++;
  }
  return out;
}

export type Band = Box & { cols: { x0: number; x1: number; segs: Seg[] }[] };

/** Split a page into full-width bands and multi-column bands, top to bottom. */
export function bands(segs: Seg[], blockers: Box[], W: number): Band[] {
  const whole = (list: Seg[]): Band => {
    const b = bbox(list);
    return { ...b, cols: [{ x0: b.x0, x1: b.x1, segs: list }] };
  };
  if (!segs.length) return [];
  const all = [...segs].sort((a, b) => a.y0 - b.y0);
  let best: { x: number; list: Seg[]; y0: number; y1: number } | null = null;
  for (let x = W * 0.22; x <= W * 0.78; x += 3) {
    let run: Seg[] = [];
    let above: Seg | null = null; // the last full-width line before this run
    const flush = () => {
      // the short last line of a full-width paragraph isn't the top of a column
      let prev = above;
      while (prev && run.length && run[0].base - prev.base < run[0].size * 1.8 && Math.abs(run[0].size - prev.size) < 0.6 && !run.some((s) => s !== run[0] && overlapsY(s, run[0], 2))) prev = run.shift()!;
      const left = run.filter((s) => s.x1 <= x),
        right = run.filter((s) => s.x0 >= x);
      const prose = (side: Seg[]) => {
        if (side.length < 5) return false;
        const b = bbox(side);
        const w = b.x1 - b.x0;
        const wide = side.filter((s) => s.x1 - s.x0 > w * 0.6).length;
        return w > W * 0.14 && wide >= side.length * 0.45 && side.reduce((n, s) => n + segText(s).length, 0) / side.length > 12;
      };
      if (left.length && right.length && (prose(left) || prose(right)) && left.length > 3 && right.length > 3) {
        const [l, r] = [bbox(left), bbox(right)];
        const shared = Math.min(l.y1, r.y1) - Math.max(l.y0, r.y0);
        if (r.x0 - l.x1 >= 9 && shared > 50 && (!best || run.length > best.list.length)) best = { x, list: [...run], y0: Math.min(l.y0, r.y0), y1: Math.max(l.y1, r.y1) };
      }
      run = [];
    };
    for (const s of all) {
      const crossing = s.x0 < x - 1 && s.x1 > x + 1;
      const blocked = blockers.some((b) => b.x0 < x && b.x1 > x && run.length > 0 && b.y0 >= bbox(run).y0 && b.y0 < s.y0);
      if (crossing || blocked) flush();
      if (crossing) above = s;
      if (!crossing) run.push(s);
    }
    flush();
  }
  if (!best) return [whole(all)];
  const found = best as { x: number; list: Seg[]; y0: number; y1: number };
  const set = new Set(found.list);
  const above = all.filter((s) => !set.has(s) && s.y0 < found.y0),
    below = all.filter((s) => !set.has(s) && s.y0 >= found.y0);
  const iv = mergeIntervals(found.list.map((s) => [s.x0, s.x1]), 9);
  // tiny intervals (indents, bullets) belong to the column on their right
  const cols: [number, number][] = [];
  for (let i = 0; i < iv.length; i++) {
    if (iv[i][1] - iv[i][0] < W * 0.08 && i + 1 < iv.length) iv[i + 1][0] = iv[i][0];
    else cols.push(iv[i]);
  }
  const band: Band = { ...bbox(found.list), cols: cols.map(([x0, x1]) => ({ x0, x1, segs: found.list.filter((s) => (s.x0 + s.x1) / 2 >= x0 && (s.x0 + s.x1) / 2 <= x1) })) };
  return [...(above.length ? bands(above, blockers, W) : []), band, ...(below.length ? bands(below, blockers, W) : [])];
}

export function bbox(list: Box[]): Box {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of list) {
    x0 = Math.min(x0, s.x0);
    y0 = Math.min(y0, s.y0);
    x1 = Math.max(x1, s.x1);
    y1 = Math.max(y1, s.y1);
  }
  return { x0, y0, x1, y1 };
}

// ----------------------------------------------------------------------------- paragraphs

export type Para = Box & {
  lines: Row[];
  align: "left" | "center" | "right" | "justify";
  left: number; // indent of the body lines from the column edge
  first: number; // extra indent of the first line (negative = hanging)
  pitch: number; // distance between baselines
  size: number;
  bullet: boolean;
};

export const BULLET = /^[•●○▪■◦‣∙·➢➤✓✔❖\uf0b7\uf0a7\uf0d8-]\s*(?=\S)/;
const NUMBERED = /^(\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|[ivx]{1,4}[.)])\s+/;

/** `right` is where the text of this column really ends (it can be narrower than the column). */
export function paragraphs(rows: Row[], col: { x0: number; x1: number }, right = col.x1): Para[] {
  const out: Para[] = [];
  const width = col.x1 - col.x0;
  const isList = (r: Row) => {
    const t = r.segs.map(segText).join(" ");
    return (BULLET.test(t) && !/^-\d/.test(t)) || NUMBERED.test(t) || (r.segs.length > 1 && /^[•●○▪■◦‣∙·➢➤✓✔❖\uf0b7\uf0a7\uf0d8]$/.test(segText(r.segs[0])));
  };
  const centered = (r: Row) => Math.abs((r.x0 + r.x1) / 2 - (col.x0 + col.x1) / 2) < Math.max(4, width * 0.012) && r.x0 - col.x0 > 8;
  let cur: Row[] = [];
  const flush = () => {
    if (!cur.length) return;
    const b = bbox(cur);
    const size = cur[0].segs[0].size;
    const n = cur.length;
    const pitch = n > 1 ? (cur[n - 1].base - cur[0].base) / (n - 1) : 0;
    const t0 = cur[0].segs.map(segText).join(" ");
    const bullet = isList(cur[0]) && !NUMBERED.test(t0);
    let align: Para["align"] = "left";
    if (cur.every((r) => r.segs.length === 1) && !isList(cur[0])) {
      if (cur.every(centered)) align = "center";
      else if (cur.every((r) => col.x1 - r.x1 < 3 && r.x0 - col.x0 > width * 0.25)) align = "right";
      else if (n > 1 && cur.slice(0, n > 2 ? -1 : n).every((r) => right - r.x1 < 4)) align = "justify";
    }
    const body = n > 1 ? Math.min(...cur.slice(1).map((r) => r.x0)) : cur[0].x0;
    out.push({ ...b, lines: cur, align, left: Math.max(0, body - col.x0), first: cur[0].x0 - body, pitch, size, bullet });
    cur = [];
  };
  for (const r of rows) {
    const p = cur[cur.length - 1];
    if (p) {
      const s = r.segs[0];
      const pitch = r.base - p.base;
      const prevPitch = cur.length > 1 ? cur[1].base - cur[0].base : 0;
      const sameSize = Math.abs(s.size - p.segs[0].size) <= Math.max(0.6, s.size * 0.06);
      const both = centered(p) && centered(r);
      // did the previous line stop early although the next word would have fitted?
      const roomLeft = right - p.x1 > s.firstWord + s.size * 0.5;
      const styleBreak = p.segs[0].runs.every((q) => q.bold) !== r.segs[0].runs.every((q) => q.bold) && roomLeft;
      const indentJump = r.x0 - Math.min(...cur.map((q) => q.x0)) > s.size * 0.9 && cur.length > 1;
      const listBody = isList(cur[0]) && cur.length === 1 && r.x0 > cur[0].x0 + 3;
      const join =
        sameSize && pitch > 0 && pitch < s.size * 2 && (!prevPitch || Math.abs(pitch - prevPitch) < s.size * 0.25) && p.segs.length === (isList(cur[0]) && cur.length === 1 ? p.segs.length : 1) &&
        r.segs.length === 1 && !isList(r) && !styleBreak && (both ? pitch < s.size * 1.5 : !roomLeft) && !(indentJump && !listBody && !both);
      if (!join) flush();
    }
    cur.push(r);
  }
  flush();
  return out;
}

// ----------------------------------------------------------------------------- pictures

/** Draw one placed image on its own (keeps masks, crops and rotation). */
function pictureOf(bbox: mupdf.Rect, transform: mupdf.Matrix, image: mupdf.Image, W: number, H: number): Pic | null {
  const box = { x0: bbox[0], y0: bbox[1], x1: bbox[2], y1: bbox[3] };
  const [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
  if (w < 3 || h < 3 || image.getImageMask()) return null;
  const s = Math.min(Math.max(image.getWidth() / w, image.getHeight() / h, 1), 2200 / Math.max(w, h), 300 / 72 + 2);
  const [pw, ph] = [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
  const masked = !!image.getMask();
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, pw, ph], masked);
  pix.clear(masked ? 0 : 255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  const m = transform;
  dev.fillImage(image, [m[0] * s, m[1] * s, m[2] * s, m[3] * s, (m[4] - box.x0) * s, (m[5] - box.y0) * s], 1);
  dev.close();
  const jpeg = !masked && pw * ph > 40000;
  const bytes = new Uint8Array(jpeg ? pix.asJPEG(88) : pix.asPNG());
  pix.destroy();
  return { x0: Math.max(0, box.x0), y0: Math.max(0, box.y0), x1: Math.min(W, box.x1), y1: Math.min(H, box.y1), bytes, mime: jpeg ? "image/jpeg" : "image/png" };
}

export function renderRegion(page: mupdf.Page, b: Box, dpi = 200): Pic {
  const s = dpi / 72;
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.max(1, Math.round((b.x1 - b.x0) * s)), Math.max(1, Math.round((b.y1 - b.y0) * s))], false);
  pix.clear(255);
  const m: mupdf.Matrix = [s, 0, 0, s, -b.x0 * s, -b.y0 * s];
  const dev = new mupdf.DrawDevice(m, pix);
  page.run(dev, mupdf.Matrix.identity);
  dev.close();
  const bytes = new Uint8Array(pix.asPNG());
  pix.destroy();
  return { ...b, bytes, mime: "image/png" };
}

/** Charts, logos and diagrams drawn with vectors: groups of shapes that are neither tables nor text boxes. */
function drawings(shapes: Shape[], tables: Table[], segs: Seg[], W: number, H: number): Box[] {
  const list = shapes.filter((s) => (s.x1 - s.x0) * (s.y1 - s.y0) < W * H * 0.6 && (s.x1 - s.x0 > 0.5 || s.y1 - s.y0 > 0.5) && !tables.some((t) => inside(s, t)));
  if (!list.some((s) => s.complex) && list.length < 4) return [];
  if (list.length > 6000) return [];
  let groups: (Box & { n: number; complex: number })[] = [];
  const G = 7;
  for (const s of list) {
    let g = { x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, n: 1, complex: s.complex ? 1 : 0 };
    for (;;) {
      const hit = groups.filter((o) => o.x0 < g.x1 + G && o.x1 > g.x0 - G && o.y0 < g.y1 + G && o.y1 > g.y0 - G);
      if (!hit.length) break;
      groups = groups.filter((o) => !hit.includes(o));
      for (const o of hit) g = { x0: Math.min(g.x0, o.x0), y0: Math.min(g.y0, o.y0), x1: Math.max(g.x1, o.x1), y1: Math.max(g.y1, o.y1), n: g.n + o.n, complex: g.complex + o.complex };
    }
    groups.push(g);
  }
  return groups.filter((g) => {
    const [w, h] = [g.x1 - g.x0, g.y1 - g.y0];
    if (w < 14 || h < 14 || w * h > W * H * 0.75) return false;
    if (g.complex < 1 && g.n < 4) return false;
    const inner = segs.filter((s) => inside(s, g, 0));
    const chars = inner.reduce((n, s) => n + segText(s).length, 0);
    if (g.complex <= 2 && inner.length) return false; // a rounded box around text
    return chars < 260 && chars / (w * h) < 0.012;
  });
}

// ----------------------------------------------------------------------------- the whole page

export function analyzePage(page: mupdf.Page, opts: { pictures?: boolean; ocr?: { text: string; rect: mupdf.Rect; size?: number }[] } = {}): PageLayout {
  const b = page.getBounds();
  const [W, H] = [b[2] - b[0], b[3] - b[1]];
  const rawPics: { bbox: mupdf.Rect; transform: mupdf.Matrix; image: mupdf.Image }[] = [];
  const st = page.toStructuredText("preserve-images");
  const turned: Box[] = [];
  let segs = readSegs(page, st, rawPics, turned);
  st.destroy();
  segs = segs.filter((s) => s.x1 > 0 && s.x0 < W && s.y1 > 0 && s.y0 < H);
  const v = readVectors(page, W, H);
  if (opts.ocr)
    segs = opts.ocr.map(({ text, rect, size: known }) => {
      const h = rect[3] - rect[1];
      const size = Math.max(6, Math.round(Math.max(known ?? 0, h * (/[a-z\u0b80-\u0bff]/.test(text) ? 0.78 : 1.1)) * 2) / 2);
      const w = rect[2] - rect[0];
      return { x0: rect[0], y0: rect[1], x1: rect[2], y1: rect[3], base: rect[3] - h * 0.22, size, firstWord: (w * (text.split(" ")[0]?.length ?? 1)) / Math.max(1, text.length), runs: [{ text, font: /[\u0b80-\u0bff]/.test(text) ? "Nirmala UI" : "Arial", size, bold: false, italic: false, color: "000000" }] };
    });
  const hiddenText = !!opts.ocr || (v.hidden > 0 && v.shown <= v.hidden * 0.1);
  if (hiddenText) segs.forEach((s) => s.runs.forEach((r) => (r.color = "000000")));

  const tables = ruledTables(segs, v.hs, v.vs, v.fills);
  const pics: Pic[] = [];
  if (opts.pictures) {
    for (const p of rawPics) {
      const area = (p.bbox[2] - p.bbox[0]) * (p.bbox[3] - p.bbox[1]);
      if (hiddenText && area > W * H * 0.5) continue; // the scan itself: its text was recognised
      const pic = pictureOf(p.bbox, p.transform, p.image, W, H);
      if (pic) pics.push(pic);
    }
    for (const g of drawings(v.shapes, tables, segs, W, H)) {
      const box = { x0: Math.max(0, g.x0 - 2), y0: Math.max(0, g.y0 - 2), x1: Math.min(W, g.x1 + 2), y1: Math.min(H, g.y1 + 2) };
      if (pics.some((p) => inside(p, box) || inside(box, p))) continue;
      // include axis labels that touch the drawing
      segs = segs.filter((s) => !inside(s, box, 0));
      v.hs = v.hs.filter((e) => !(e.p > box.y0 && e.p < box.y1 && e.a > box.x0 - 3 && e.b < box.x1 + 3));
      v.fills = v.fills.filter((f) => !inside(f, box));
      pics.push(renderRegion(page, box));
    }
  }
  if (opts.pictures && !hiddenText) {
    // sideways text can't flow with the page, so it is kept as a small picture
    for (const t of turned) {
      const box = { x0: Math.max(0, t.x0 - 1), y0: Math.max(0, t.y0 - 1), x1: Math.min(W, t.x1 + 1), y1: Math.min(H, t.y1 + 1) };
      const area = (box.x1 - box.x0) * (box.y1 - box.y0);
      if (!(area > 4) || area > W * H * 0.15 || pics.some((p) => inside(box, p)) || segs.some((s) => s.x0 < box.x1 && s.x1 > box.x0 && s.y0 < box.y1 && s.y1 > box.y0)) continue;
      pics.push({ ...renderRegion(page, box), float: true });
    }
  }
  // thin lines right under text are underlines
  const free = joinEdges(v.hs).filter((e) => !tables.some((t) => t.ruled && e.p >= t.y0 - 3 && e.p <= t.y1 + 3 && e.a >= t.x0 - 4 && e.b <= t.x1 + 4));
  const rules: Edge[] = [];
  for (const e of free) {
    const under = e.w <= 2 ? segs.filter((s) => e.p > s.base - 0.5 && e.p < s.base + s.size * 0.32 && e.a < s.x1 - 1 && e.b > s.x0 + 1 && e.a > s.x0 - 3 && e.b < s.x1 + 3) : [];
    if (under.length) under.forEach((s) => splitRuns(s, e.a, e.b, (r) => void (r.underline = true)));
    else rules.push(e);
  }
  return { w: W, h: H, segs, hs: rules, vs: v.vs, fills: v.fills, pics, tables, hiddenText };
}

/** Background colours for cells of a table found by alignment (a coloured header row, striped rows). */
export function shadeCells(t: Table, fills: Fill[]) {
  if (t.ruled) return;
  for (const c of t.cells) {
    if (c.fill) continue;
    const box = c.segs.length ? bbox(c.segs) : { x0: (c.x0 + c.x1) / 2, x1: (c.x0 + c.x1) / 2, y0: (c.y0 + c.y1) / 2, y1: (c.y0 + c.y1) / 2 };
    const f = fills.filter((q) => q.x0 <= box.x0 + 2 && q.x1 >= box.x1 - 2 && q.y0 <= box.y0 + 3 && q.y1 >= box.y1 - 3).pop();
    if (f && f.color !== "ffffff") c.fill = f.color;
  }
}
