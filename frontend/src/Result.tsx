import { ArrowRight, Check, Download, FileText, Info, RefreshCw, Settings2 } from "lucide-react";
import { apiUrl, formatBytes, toolHref, type RunResult, type Tool } from "./api";
import { ToolIcon } from "./icons";
import { Thumb } from "./Editors";

const LABELS: Record<string, string> = {
  pages: "Pages", files: "Files", deleted: "Pages removed", redactions: "Areas redacted", tables: "Tables found", sheets: "Sheets",
  slides: "Slides", images: "Images", dpi: "Resolution (dpi)", characters: "Characters", ocr_pages: "Pages recognised", fields: "Fields filled",
  signatures: "Signatures", items: "Text boxes", removed: "Words removed", added: "Words added", similarity: "Similarity",
  changed_pages: "Changed pages", encryption: "Encryption", engine: "Repaired with", removed_fields: "Metadata fields removed",
  source_pages: "Original pages",
};

const NEXT = ["compress", "merge", "sign", "watermark", "page-numbers", "protect", "organize", "ocr", "pdf-to-word", "split"];

export default function Result({ tool, tools, result, onAgain, onReset }: { tool: Tool; tools: Tool[]; result: RunResult; onAgain: () => void; onReset: () => void }) {
  const s = result.summary;
  const pdf = result.files.find((f) => f.file_id);
  const chips = Object.entries(s).filter(([k]) => LABELS[k] && s[k] !== undefined && s[k] !== null);
  const next = NEXT.filter((id) => id !== tool.id).map((id) => tools.find((t) => t.id === id)).filter(Boolean).slice(0, 6) as Tool[];

  return (
    <div className="space-y-6">
      <div className="card overflow-hidden">
        <div className="flex flex-col items-center px-6 pt-10 pb-8 text-center">
          <span className="grid h-14 w-14 place-items-center rounded-full bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
            <Check className="h-7 w-7" strokeWidth={2.5} />
          </span>
          <h2 className="mt-4 text-2xl font-bold">Done!</h2>
          {s.before && s.after ? (
            <p className="mt-2 text-lg text-slate-600 dark:text-slate-300">
              {s.before} → <b className="text-slate-900 dark:text-white">{s.after}</b>
              {s.saved && s.saved !== "0%" && <span className="ml-2 rounded-full bg-emerald-100 px-2.5 py-0.5 text-sm font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">−{s.saved}</span>}
            </p>
          ) : (
            <p className="mt-1 text-slate-500">
              {result.files.length > 1 ? `${result.files.length} files ready` : result.files[0].name} · {formatBytes(result.files.reduce((a, f) => a + f.size, 0))} · {result.seconds}s
            </p>
          )}
          <a href={apiUrl(result.download)} download={result.download_name} className="btn-primary mt-6 h-13 px-8 text-base">
            <Download className="h-5 w-5" /> Download {result.files.length > 1 ? "all (ZIP)" : tool.output_label === "Images" ? "image" : tool.output_label}
          </a>
          {chips.length > 0 && (
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              {chips.map(([k, v]) => (
                <span key={k} className="rounded-full bg-slate-100 px-3 py-1 text-sm text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {LABELS[k]}: <b className="text-slate-900 dark:text-white">{String(v)}</b>
                </span>
              ))}
            </div>
          )}
          {result.notes.map((n) => (
            <p key={n} className="mt-4 flex max-w-lg items-start gap-2 rounded-xl bg-sky-50 p-3 text-left text-sm text-sky-800 dark:bg-sky-500/10 dark:text-sky-200">
              <Info className="mt-0.5 h-4 w-4 shrink-0" /> {n}
            </p>
          ))}
        </div>

        {result.files.length > 1 && (
          <div className="border-t border-slate-200 px-6 py-4 dark:border-slate-800">
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {result.files.map((f) => (
                <li key={f.url} className="flex items-center gap-3 py-2.5 text-sm">
                  <FileText className="h-4 w-4 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="text-slate-500">{formatBytes(f.size)}</span>
                  <a href={apiUrl(f.url)} download={f.name} className="btn-ghost px-2 py-1"><Download className="h-4 w-4" /></a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {pdf?.file_id && pdf.pages ? (
          <div className="border-t border-slate-200 bg-slate-50 px-6 py-6 dark:border-slate-800 dark:bg-slate-900/50">
            <p className="mb-3 text-sm font-medium text-slate-600 dark:text-slate-400">Preview{result.files.length > 1 ? ` of ${pdf.name}` : ""}</p>
            <div className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6">
              {Array.from({ length: Math.min(pdf.pages, 12) }, (_, i) => (
                <a key={i} href={pdf.view ?? apiUrl(`${pdf.url}?inline=true`)} target="_blank" rel="noreferrer" className="block">
                  <Thumb file={{ id: pdf.file_id!, name: pdf.name, size: pdf.size, pages: pdf.pages!, kind: "pdf" }} page={i + 1} />
                  <span className="mt-1 block text-center text-xs text-slate-500">{i + 1}</span>
                </a>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap justify-center gap-3">
        <button className="btn-outline" onClick={onAgain}><Settings2 className="h-4 w-4" /> Change settings & redo</button>
        <button className="btn-outline" onClick={onReset}><RefreshCw className="h-4 w-4" /> Start over with a new file</button>
      </div>

      {pdf?.file_id && (
        <div>
          <p className="mb-3 text-center text-sm font-medium text-slate-500">Keep working on this file</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {next.map((t) => (
              <a key={t.id} href={toolHref(t, pdf.file_id)} className="card group flex items-center gap-3 px-4 py-3 text-sm font-medium transition hover:border-brand-300">
                <ToolIcon name={t.icon} className="h-4.5 w-4.5 text-slate-500" /> {t.name}
                <ArrowRight className="ml-auto h-4 w-4 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand-500" />
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
