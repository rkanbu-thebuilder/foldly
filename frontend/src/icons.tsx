import {
  Code, Combine, Contrast, Crop, Eraser, FileOutput, FilePlus, FileText, FileType, GitCompare, Grid2x2, Hash, Image,
  ImagePlus, Info, Layers, LayoutGrid, Lock, Minimize2, PenTool, Presentation, RotateCw, ScanText, Scissors, Sheet,
  ShieldCheck, Stamp, TextCursorInput, Trash2, Type, Unlock, Wrench, type LucideIcon,
} from "lucide-react";

const MAP: Record<string, LucideIcon> = {
  combine: Combine, scissors: Scissors, "rotate-cw": RotateCw, "trash-2": Trash2, "file-output": FileOutput,
  "layout-grid": LayoutGrid, "file-plus": FilePlus, "grid-2x2": Grid2x2, "minimize-2": Minimize2, wrench: Wrench,
  contrast: Contrast, layers: Layers, stamp: Stamp, hash: Hash, type: Type, "pen-tool": PenTool, crop: Crop,
  "text-cursor-input": TextCursorInput, info: Info, lock: Lock, unlock: Unlock, eraser: Eraser, "shield-check": ShieldCheck,
  "file-text": FileText, sheet: Sheet, presentation: Presentation, image: Image, "image-plus": ImagePlus,
  "file-type": FileType, code: Code, "scan-text": ScanText, "git-compare": GitCompare,
};

export const CATEGORY_COLORS: Record<string, string> = {
  organize: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  optimize: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  edit: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  security: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300",
  convert: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  advanced: "bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-500/15 dark:text-fuchsia-300",
};

export function ToolIcon({ name, className }: { name: string; className?: string }) {
  const I = MAP[name] ?? FileText;
  return <I className={className} strokeWidth={1.8} />;
}
