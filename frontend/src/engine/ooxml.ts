/** Small helpers to write Office Open XML files (docx, xlsx, pptx) without a heavy library. */
import { zipSync } from "fflate";

const enc = new TextEncoder();
export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const esc = (s: string) =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT_OFFICE = "application/vnd.openxmlformats-officedocument.";

/** An Office file being built: parts, their content types and their relationships. */
export class Package {
  private parts: Record<string, Uint8Array> = {};
  private types: string[] = [];
  private rels = new Map<string, string[]>();
  private media = 0;

  part(path: string, xml: string, contentType: string) {
    this.parts[path] = enc.encode(xml.startsWith("<?xml") ? xml : XML + xml);
    this.types.push(`<Override PartName="/${path}" ContentType="${contentType.startsWith("application/") ? contentType : CT_OFFICE + contentType + "+xml"}"/>`);
  }
  /** Link `from` (a part path, "" for the package) to a target; returns the relationship id. */
  rel(from: string, type: string, target: string, external = false): string {
    const list = this.rels.get(from) ?? [];
    const id = `rId${list.length + 1}`;
    const uri = type.startsWith("http") ? type : `${OFFICE_REL}/${type}`;
    list.push(`<Relationship Id="${id}" Type="${uri}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ""}/>`);
    this.rels.set(from, list);
    return id;
  }
  image(dir: string, bytes: Uint8Array, mime: string) {
    const name = `image${++this.media}.${mime === "image/jpeg" ? "jpg" : "png"}`;
    this.parts[`${dir}/media/${name}`] = bytes;
    return name;
  }
  bytes(): Uint8Array {
    const files: Record<string, any> = {};
    files["[Content_Types].xml"] = enc.encode(
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>${this.types.join("")}</Types>`,
    );
    for (const [from, list] of this.rels) {
      const at = from.lastIndexOf("/");
      const path = from ? `${from.slice(0, at + 1)}_rels/${from.slice(at + 1)}.rels` : "_rels/.rels";
      files[path] = enc.encode(`${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.join("")}</Relationships>`);
    }
    for (const [k, v] of Object.entries(this.parts)) files[k] = /\.(png|jpg)$/.test(k) ? [v, { level: 0 }] : v;
    return zipSync(files, { level: 6 });
  }
}
