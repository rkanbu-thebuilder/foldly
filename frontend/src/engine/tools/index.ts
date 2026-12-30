import type { ToolFn } from "../core";
import { compare, ocr } from "./advanced";
import { htmlToPdf, imageToPdf, pdfToImage, pdfToText } from "./convert";
import { addText, crop, fillForm, metadata, pageNumbers, sign, watermark } from "./edit";
import { compress, flatten, grayscale, repair } from "./optimize";
import { deletePages, extractPages, insertBlank, merge, nUp, organize, rotate, split } from "./organize";
import { officeToPdf } from "./office";
import { pdfToExcel } from "./excel";
import { protect, redact, sanitize, unlock } from "./security";
import { pdfToSlides } from "./slides";
import { pdfToWord } from "./word";

/** Tools that run entirely in the browser. Keep in sync with BROWSER_TOOL_IDS in ../meta.ts. */
export const ENGINE_TOOLS: Record<string, ToolFn> = {
  merge, split, rotate, "delete-pages": deletePages, "extract-pages": extractPages, organize, "insert-blank": insertBlank, "n-up": nUp,
  compress, repair, grayscale, flatten,
  watermark, "page-numbers": pageNumbers, "add-text": addText, sign, crop, "fill-form": fillForm, metadata,
  protect, unlock, redact, sanitize,
  "pdf-to-image": pdfToImage, "image-to-pdf": imageToPdf, "pdf-to-text": pdfToText, "html-to-pdf": htmlToPdf,
  "pdf-to-word": pdfToWord, "pdf-to-excel": pdfToExcel, "pdf-to-ppt": pdfToSlides,
  "word-to-pdf": officeToPdf, "excel-to-pdf": officeToPdf, "ppt-to-pdf": officeToPdf,
  ocr, compare,
};
