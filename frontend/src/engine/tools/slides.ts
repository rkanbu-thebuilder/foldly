/** PDF -> PowerPoint (.pptx): each page becomes a slide with editable text over its original background. */
import * as mupdf from "mupdf";
import { asBool, num, type ToolFn } from "../core";
import { inside, type PageLayout, type Run, segText, toRows } from "../layout";
import { esc, Package } from "../ooxml";
import { loadLayouts } from "./word";

export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

/** The page as a picture; with `text` false, horizontal text is left out so it can be typed on top. */
function pagePicture(page: mupdf.Page, dpi: number, text: boolean): { bytes: Uint8Array; mime: "image/png" | "image/jpeg"; blank: boolean } {
  const b = page.getBounds();
  const s = dpi / 72;
  const [w, h] = [Math.round((b[2] - b[0]) * s), Math.round((b[3] - b[1]) * s)];
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  pix.clear(255);
  const draw = new mupdf.DrawDevice([s, 0, 0, s, -b[0] * s, -b[1] * s], pix);
  if (text) page.run(draw, mupdf.Matrix.identity);
  else {
    const flat = (t: mupdf.Text, m: mupdf.Matrix) => {
      let ok = true;
      t.walk({
        beginSpan: (_f, trm, wmode) => {
          const [a, c] = [trm[0] * m[0] + trm[1] * m[2], trm[0] * m[1] + trm[1] * m[3]];
          if (wmode || a <= 0 || Math.abs(c) > a * 0.2) ok = false;
        },
      });
      return ok;
    };
    // pass every drawing operation on, except the text
    const target = draw as any;
    const pass = Object.fromEntries(
      ["fillPath", "strokePath", "clipPath", "clipStrokePath", "clipText", "clipStrokeText", "fillShade", "fillImage", "fillImageMask", "clipImageMask", "popClip", "beginMask", "endMask", "beginGroup", "endGroup", "beginTile", "endTile"].map((k) => [
        k,
        (...args: any[]) => target[k](...args),
      ]),
    );
    const dev = new mupdf.Device({
      ...pass,
      fillText: (t: mupdf.Text, m: mupdf.Matrix, cs: mupdf.ColorSpace, c: any, a: number) => void (flat(t, m) || draw.fillText(t, m, cs, c, a)),
      strokeText: (t: mupdf.Text, st: mupdf.StrokeState, m: mupdf.Matrix, cs: mupdf.ColorSpace, c: any, a: number) => void (flat(t, m) || draw.strokeText(t, st, m, cs, c, a)),
    } as any);
    page.run(dev, mupdf.Matrix.identity);
    dev.close();
  }
  draw.close();
  const px = pix.getPixels();
  let blank = true;
  for (let i = 0; i < px.length && blank; i++) blank = px[i] === 255;
  // flat artwork is sharper and smaller as PNG, photos as JPEG
  const png = new Uint8Array(pix.asPNG());
  const jpg = png.length > 400_000 ? new Uint8Array(pix.asJPEG(90)) : null;
  pix.destroy();
  return jpg && jpg.length < png.length * 0.6 ? { bytes: jpg, mime: "image/jpeg", blank } : { bytes: png, mime: "image/png", blank };
}

const rPr = (r: Run, k: number) =>
  `<a:rPr lang="en-US" sz="${Math.max(100, Math.round(r.size * k * 100))}"${r.bold ? ' b="1"' : ""}${r.italic ? ' i="1"' : ""}${r.underline ? ' u="sng"' : ""} dirty="0"><a:solidFill><a:srgbClr val="${r.color.toUpperCase()}"/></a:solidFill><a:latin typeface="${esc(r.font)}"/><a:cs typeface="${esc(r.font)}"/></a:rPr>`;

/** Text boxes for one page, placed exactly where the text was. */
function textBoxes(l: PageLayout, k: number, dx: number, dy: number): string {
  const E = 12700 * k;
  let id = 10;
  const box = (x0: number, y0: number, w: number, h: number, align: string, paras: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${++id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(dx + x0 * E)}" y="${Math.round(dy + y0 * E)}"/><a:ext cx="${Math.round(w * E)}" cy="${Math.round(h * E)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras.replace(/ALIGN/g, align)}</p:txBody></p:sp>`;
  let out = "";
  const groups = [...l.tables.flatMap((t) => t.cells.map((c) => ({ segs: c.segs, col: c }))), { segs: l.segs.filter((s) => !l.tables.some((t) => inside(s, t, 0))), col: { x0: 0, x1: l.w } }];
  for (const g of groups) {
    // pieces far apart on one line become separate boxes
    const cols = new Map<number, typeof g.segs>();
    const rows = toRows(g.segs);
    rows.forEach((r) => r.segs.forEach((s) => {
      const key = [...cols.keys()].find((x) => {
        const last = cols.get(x)!.at(-1)!;
        return s.base - last.base > 0 && s.base - last.base < s.size * 1.9 && Math.abs(s.size - last.size) < 0.6 && (Math.abs(s.x0 - last.x0) < 2.5 || Math.abs((s.x0 + s.x1) / 2 - (last.x0 + last.x1) / 2) < 2.5);
      });
      if (key === undefined) cols.set(id++, [s]);
      else cols.get(key)!.push(s);
    }));
    for (const segs of cols.values()) {
      const x0 = Math.min(...segs.map((s) => s.x0)),
        x1 = Math.max(...segs.map((s) => s.x1));
      const n = segs.length;
      const pitch = n > 1 ? (segs[n - 1].base - segs[0].base) / (n - 1) : segs[0].size * 1.2;
      const center = n > 1 && segs.some((s) => Math.abs(s.x0 - segs[0].x0) > 3);
      const lines = segs.map((s) => s.runs.map((r) => `<a:r>${rPr(r, k)}<a:t>${esc(r.text)}</a:t></a:r>`).join("")).join("<a:br/>");
      const p = `<a:p><a:pPr algn="ALIGN"><a:lnSpc><a:spcPts val="${Math.round(pitch * k * 100)}"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef></a:pPr>${lines}</a:p>`;
      out += box(x0, segs[0].base - pitch * 0.8, x1 - x0 + 2, pitch * n, center ? "ctr" : "l", p);
    }
  }
  return out;
}

const THEME = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${'<a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
const TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const CLR = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';

export const pdfToSlides: ToolFn = async (ctx, o) => {
  const editable = (o.mode ?? "editable") === "editable";
  const dpi = num(o.quality, 200);
  const { doc, pages, layouts, name } = await loadLayouts(ctx, { ...o, ocr: editable ? (o.ocr ?? "off") : "off" }, false);
  const notes = asBool(o.notes ?? !editable);
  const pkg = new Package();
  const [W0, H0] = [layouts[0].w, layouts[0].h];
  const k0 = Math.min(1, (56 * 72) / Math.max(W0, H0)); // PowerPoint's largest slide is 56 inches
  const SW = Math.round(W0 * 12700 * k0),
    SH = Math.round(H0 * 12700 * k0);

  pkg.rel("", "officeDocument", "ppt/presentation.xml");
  const master = pkg.rel("ppt/presentation.xml", "slideMaster", "slideMasters/slideMaster1.xml");
  pkg.rel("ppt/slideMasters/slideMaster1.xml", "slideLayout", "../slideLayouts/slideLayout1.xml");
  pkg.rel("ppt/slideMasters/slideMaster1.xml", "theme", "../theme/theme1.xml");
  pkg.rel("ppt/slideLayouts/slideLayout1.xml", "slideMaster", "../slideMasters/slideMaster1.xml");
  pkg.part("ppt/theme/theme1.xml", THEME, "theme");
  pkg.part("ppt/slideMasters/slideMaster1.xml", `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${TREE}</p:spTree></p:cSld>${CLR}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`, "presentationml.slideMaster");
  pkg.part("ppt/slideLayouts/slideLayout1.xml", `<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${TREE}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`, "presentationml.slideLayout");

  const texts = layouts.map((l) => toRows(l.segs).map((r) => r.segs.map(segText).join("  ")).join("\n").trim());
  let notesMaster = "";
  if (notes && texts.some(Boolean)) {
    notesMaster = pkg.rel("ppt/presentation.xml", "notesMaster", "notesMasters/notesMaster1.xml");
    pkg.rel("ppt/notesMasters/notesMaster1.xml", "theme", "../theme/theme2.xml");
    pkg.part("ppt/theme/theme2.xml", THEME, "theme");
    pkg.part("ppt/notesMasters/notesMaster1.xml", `<p:notesMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${TREE}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr type="body" sz="quarter" idx="1"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp></p:spTree></p:cSld>${CLR}</p:notesMaster>`, "presentationml.notesMaster");
  }

  const ids: string[] = [];
  pages.forEach((p, i) => {
    ctx.progress(0.5 + (i / pages.length) * 0.5, `Slide ${i + 1} of ${pages.length}`);
    const l = layouts[i];
    const path = `ppt/slides/slide${i + 1}.xml`;
    ids.push(`<p:sldId id="${256 + i}" r:id="${pkg.rel("ppt/presentation.xml", "slide", `slides/slide${i + 1}.xml`)}"/>`);
    pkg.rel(path, "slideLayout", "../slideLayouts/slideLayout1.xml");
    // a scan with a hidden text layer stays a picture, otherwise its text would show twice
    const typed = editable && !l.hiddenText && l.segs.length > 0;
    const img = pagePicture(doc.loadPage(p), dpi, !typed);
    const k = Math.min(SW / (l.w * 12700), SH / (l.h * 12700));
    const [w, h] = [Math.round(l.w * 12700 * k), Math.round(l.h * 12700 * k)];
    const [dx, dy] = [Math.round((SW - w) / 2), Math.round((SH - h) / 2)];
    let pic = "";
    if (!img.blank) {
      const rid = pkg.rel(path, "image", `../media/${pkg.image("ppt", img.bytes, img.mime)}`);
      pic = `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Page ${p + 1}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${dx}" y="${dy}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    }
    pkg.part(path, `<p:sld ${NS}><p:cSld><p:spTree>${TREE}${pic}${typed ? textBoxes(l, k, dx, dy) : ""}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`, "presentationml.slide");
    if (notesMaster && texts[i]) {
      const np = `ppt/notesSlides/notesSlide${i + 1}.xml`;
      pkg.rel(path, "notesSlide", `../notesSlides/notesSlide${i + 1}.xml`);
      pkg.rel(np, "notesMaster", "../notesMasters/notesMaster1.xml");
      pkg.rel(np, "slide", `../slides/slide${i + 1}.xml`);
      pkg.part(np, `<p:notes ${NS}><p:cSld><p:spTree>${TREE}<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr type="body" idx="1"/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${texts[i].split("\n").map((t) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${esc(t)}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`, "presentationml.notesSlide");
    }
  });
  pkg.part("ppt/presentation.xml", `<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${master}"/></p:sldMasterIdLst>${notesMaster ? `<p:notesMasterIdLst><p:notesMasterId r:id="${notesMaster}"/></p:notesMasterIdLst>` : ""}<p:sldIdLst>${ids.join("")}</p:sldIdLst><p:sldSz cx="${SW}" cy="${SH}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`, "presentationml.presentation.main");
  ctx.out(`${name}.pptx`, pkg.bytes(), PPTX);
  ctx.summary.slides = pages.length;
  if (editable && layouts.some((l) => !l.segs.length || l.hiddenText)) ctx.notes.push("Scanned pages have no editable text, so those slides are pictures.");
};
