/** UI-side facts about the browser engine (no MuPDF import here, so the main bundle stays small). */
import type { Tool } from "../api";

export const BROWSER_TOOL_IDS = new Set([
  "merge", "split", "rotate", "delete-pages", "extract-pages", "organize", "insert-blank", "n-up",
  "compress", "repair", "grayscale", "flatten",
  "watermark", "page-numbers", "add-text", "sign", "crop", "fill-form", "metadata",
  "protect", "unlock", "redact", "sanitize",
  "pdf-to-image", "image-to-pdf", "pdf-to-text", "html-to-pdf",
  "ocr", "compare",
]);

export const OCR_LANGUAGES = [
  { value: "eng", label: "English" },
  { value: "tam", label: "Tamil" },
  { value: "eng+tam", label: "English + Tamil" },
];

/** Adjust a server tool definition for the browser engine (options it doesn't support, wording). */
export function forBrowser(t: Tool): Tool {
  if (!BROWSER_TOOL_IDS.has(t.id)) return { ...t, engine: "server" };
  const drop: Record<string, string[]> = { compress: ["linearize"], sanitize: ["hidden_text"] };
  let options = t.options.filter((o) => !(drop[t.id] ?? []).includes(o.key));
  if (t.id === "ocr")
    options = options.map((o) => (o.key === "language" ? { ...o, choices: OCR_LANGUAGES, default: OCR_LANGUAGES.some((c) => c.value === o.default) ? o.default : "eng" } : o));
  const description = t.id === "ocr" ? "Make scanned PDFs searchable and copyable, in English and Tamil. Runs on your device." : t.description;
  return { ...t, options, description, engine: "browser", available: true };
}
