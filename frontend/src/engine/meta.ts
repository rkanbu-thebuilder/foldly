/** UI-side facts about the browser engine (no MuPDF import here, so the main bundle stays small). */
import type { Option, Tool } from "../api";

export const BROWSER_TOOL_IDS = new Set([
  "merge", "split", "rotate", "delete-pages", "extract-pages", "organize", "insert-blank", "n-up",
  "compress", "repair", "grayscale", "flatten",
  "watermark", "page-numbers", "add-text", "sign", "crop", "fill-form", "metadata",
  "protect", "unlock", "redact", "sanitize",
  "pdf-to-image", "image-to-pdf", "pdf-to-text", "html-to-pdf",
  "ocr", "compare",
  "pdf-to-word", "pdf-to-excel", "pdf-to-ppt", "word-to-pdf", "excel-to-pdf", "ppt-to-pdf",
]);

export const OCR_LANGUAGES = [
  { value: "eng", label: "English" },
  { value: "tam", label: "Tamil" },
  { value: "eng+tam", label: "English + Tamil" },
];

const option = (key: string, label: string, type: string, def: any, more: Partial<Option> = {}): Option => ({ key, label, type, default: def, ...more });
const SCAN_LANGUAGE = option("language", "Language of scanned pages", "select", "eng", { choices: OCR_LANGUAGES, advanced: true });
const FILE_PASSWORD = option("password", "Password", "password", "", { advanced: true, help: "Only if the file is password-protected. It never leaves your device." });

/** Options that only the browser engine has. */
const EXTRA: Record<string, { first?: Option[]; last?: Option[] }> = {
  "pdf-to-word": { last: [SCAN_LANGUAGE] },
  "pdf-to-excel": { last: [SCAN_LANGUAGE] },
  "pdf-to-ppt": {
    first: [option("mode", "Slides", "segmented", "editable", { choices: [{ value: "editable", label: "Editable text" }, { value: "picture", label: "Exact picture" }], help: "Editable text can be changed in PowerPoint. Exact picture looks the same as the PDF everywhere." })],
  },
  "word-to-pdf": { last: [FILE_PASSWORD] },
  "ppt-to-pdf": { last: [FILE_PASSWORD] },
  "excel-to-pdf": {
    first: [
      option("fit", "Page layout", "select", "width", { choices: [{ value: "width", label: "Fit all columns on the page" }, { value: "sheet", label: "One page per sheet" }, { value: "saved", label: "As set up in the file" }] }),
      option("orientation", "Orientation", "segmented", "auto", { choices: [{ value: "auto", label: "Auto" }, { value: "portrait", label: "Portrait" }, { value: "landscape", label: "Landscape" }], show_if: { fit: "width" } }),
    ],
    last: [FILE_PASSWORD],
  },
};

const DESCRIPTIONS: Record<string, string> = {
  ocr: "Make scanned PDFs searchable and copyable, in English and Tamil. Runs on your device.",
  "pdf-to-ppt": "Turn each page into a slide with text you can edit, over the original design.",
};

/** Adjust a server tool definition for the browser engine (options it doesn't support, wording). */
export function forBrowser(t: Tool): Tool {
  if (!BROWSER_TOOL_IDS.has(t.id)) return { ...t, engine: "server" };
  const drop: Record<string, string[]> = { compress: ["linearize"], sanitize: ["hidden_text"] };
  let options = t.options.filter((o) => !(drop[t.id] ?? []).includes(o.key));
  if (t.id === "ocr")
    options = options.map((o) => (o.key === "language" ? { ...o, choices: OCR_LANGUAGES, default: OCR_LANGUAGES.some((c) => c.value === o.default) ? o.default : "eng" } : o));
  if (t.id === "pdf-to-ppt") options = options.map((o) => (o.key === "notes" ? { ...o, default: false } : o));
  const extra = EXTRA[t.id];
  if (extra) options = [...(extra.first ?? []), ...options, ...(extra.last ?? [])];
  const description = DESCRIPTIONS[t.id] ?? t.description;
  return { ...t, options, description, engine: "browser", available: true };
}
