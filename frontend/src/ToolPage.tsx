import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CircleAlert, CloudUpload, KeyRound, Loader2, MonitorSmartphone, Plus, Upload } from "lucide-react";
import { api, type FileInfo, type RunResult, type SiteConfig, type Tool } from "./api";
import AdSlot from "./AdSlot";
import { ISOLATED, queryParam } from "./router";
import ToolGuide from "./ToolGuide";
import { CATEGORY_COLORS, ToolIcon } from "./icons";
import { isVisible, OptionsPanel } from "./Options";
import { AreaPicker, FileList, FormEditor, OrganizeEditor, PageGrid, SignPlacer, TextPlacer, Thumb, type Area, type SignItem, type TextItem } from "./Editors";
import Result from "./Result";

type Uploading = { key: string; name: string; pct: number };

function defaults(tool: Tool) {
  const v: Record<string, any> = {};
  tool.options.forEach((o) => (v[o.key] = o.default));
  return v;
}

function getPath(obj: any, path: string) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export default function ToolPage({ tool, tools, config }: { tool: Tool; tools: Tool[]; config: SiteConfig | null }) {
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [uploading, setUploading] = useState<Uploading[]>([]);
  const [values, setValues] = useState<Record<string, any>>(() => defaults(tool));
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ f: number; label?: string } | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<RunResult | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const multi = tool.max_files > 1;
  const set = useCallback((k: string, v: any) => setValues((cur) => ({ ...cur, [k]: v })), []);

  // continue-with: /<tool-slug>?file=<fileId>
  useEffect(() => {
    const fid = queryParam("file");
    if (fid && /^(l[0-9a-z]+|[a-f0-9]+)$/.test(fid))
      api.continueWith(fid, tool).then((f) => f && addInfo(f), (e) => setError(e.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const addInfo = (info: FileInfo) => {
    setFiles((cur) => (multi ? [...cur, info] : [info]));
    // prefill options (e.g. metadata editor)
    tool.options.forEach((o) => o.prefill && set(o.key, getPath(info, o.prefill) ?? ""));
  };

  const addFiles = async (list: FileList | File[]) => {
    setError("");
    setResult(null);
    if (!tool.available) return setError("This tool is coming soon. Every other tool works right now in your browser.");
    let arr = Array.from(list);
    const bad = arr.filter((f) => tool.accept.length && !tool.accept.some((ext) => f.name.toLowerCase().endsWith(ext)));
    if (bad.length) setError(`${bad.map((b) => b.name).join(", ")}: not supported here. Use ${tool.accept.join(", ")}.`);
    arr = arr.filter((f) => !bad.includes(f));
    if (!multi) arr = arr.slice(0, 1);
    const room = tool.max_files - (multi ? files.length : 0);
    if (arr.length > room) {
      setError(`This tool accepts up to ${tool.max_files} files.`);
      arr = arr.slice(0, Math.max(0, room));
    }
    await Promise.all(
      arr.map(async (f) => {
        const key = crypto.randomUUID();
        setUploading((u) => [...u, { key, name: f.name, pct: tool.engine === "browser" ? -1 : 0 }]);
        try {
          const info = await api.upload(f, tool, (pct) => setUploading((u) => u.map((x) => (x.key === key ? { ...x, pct } : x))));
          if (tool.id !== "repair" && f.name.toLowerCase().endsWith(".pdf") && info.kind !== "pdf")
            throw new Error(`“${f.name}” isn't a valid PDF. If it's damaged, try Repair PDF.`);
          addInfo(info);
        } catch (e: any) {
          setError(e.message);
        } finally {
          setUploading((u) => u.filter((x) => x.key !== key));
        }
      }),
    );
  };

  // the converter only runs on an isolated page: load it again if we got here without the headers (Back button)
  useEffect(() => {
    if (!ISOLATED.test(window.location.pathname)) return;
    if (window.crossOriginIsolated) sessionStorage.removeItem("isolate");
    else if (!sessionStorage.getItem("isolate")) {
      sessionStorage.setItem("isolate", "1");
      window.location.reload();
    }
  }, []);

  // paste files from clipboard
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => e.clipboardData?.files.length && addFiles(e.clipboardData.files);
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  const locked = files.find((f) => f.needs_password);
  const needsPrompt = locked && tool.id !== "unlock";

  const missing = useMemo(() => {
    if (files.length < tool.min_files) return tool.min_files > 1 ? `Add at least ${tool.min_files} files` : "Add a file";
    for (const o of tool.options) {
      if (!o.required || !isVisible(o, values)) continue;
      const v = values[o.key];
      if (v == null || v === "" || (Array.isArray(v) && v.length === 0)) {
        if (o.type === "placement") return tool.id === "sign" ? "Place your signature on the page" : "Click on the page to add text";
        if (o.type === "signature") return "Create your signature";
        return `Fill in “${o.label}”`;
      }
    }
    if (tool.id === "html-to-pdf" && !files.length && !(values.html || "").trim()) return "Upload a file or paste HTML";
    if (tool.id === "redact" && !(values.terms || "").trim() && !(values.presets || []).length && !(values.areas || []).length)
      return "Choose what to redact";
    return "";
  }, [files, values, tool]);

  const runTool = async () => {
    setRunning(true);
    setProgress(null);
    setError("");
    try {
      const opts = { ...values };
      if (Array.isArray(opts.items)) opts.items = opts.items.map(({ id, ...rest }: any) => rest);
      if (Array.isArray(opts.areas)) opts.areas = opts.areas.map(({ id, ...rest }: any) => rest);
      const res = await api.run(tool, files.map((f) => f.id), opts, (f, label) => setProgress({ f, label }));
      setResult(res);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  const reset = () => {
    setFiles([]);
    setResult(null);
    setError("");
    setValues(defaults(tool));
  };

  const header = (
    <div className="mb-6 flex items-start gap-4">
      <a href="/" className="btn-ghost mt-1 px-2" aria-label="Back to all tools"><ArrowLeft className="h-5 w-5" /></a>
      <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl ${CATEGORY_COLORS[tool.category]}`}><ToolIcon name={tool.icon} className="h-6 w-6" /></span>
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{tool.name}</h1>
        <p className="mt-0.5 text-slate-600 dark:text-slate-400">{tool.description}</p>
      </div>
    </div>
  );

  if (result)
    return (
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        {header}
        <Result tool={tool} tools={tools} result={result} onAgain={() => setResult(null)} onReset={reset} />
        <AdSlot config={config} slot="result" className="mt-14" />
      </div>
    );

  const pagesOpt = tool.options.find((o) => o.type === "pages" && !o.advanced);
  const showWorkspace = files.length > 0 || tool.min_files === 0;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      {header}

      {!tool.available && (
        <div className="mb-6 flex gap-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/30">
          <CircleAlert className="h-5 w-5 shrink-0" />
          <div><b>Coming soon.</b> Office conversions need our conversion server, which isn't available right now. Every other tool works right here in your browser.</div>
        </div>
      )}

      <input ref={inputRef} type="file" hidden multiple={multi} accept={tool.accept.join(",")} onChange={(e) => { e.target.files && addFiles(e.target.files); e.target.value = ""; }} />

      {!showWorkspace ? (
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
          onClick={() => inputRef.current?.click()}
          className={`card flex cursor-pointer flex-col items-center justify-center border-2 border-dashed px-6 py-20 text-center transition ${
            dragOver ? "border-brand-500 bg-brand-50/60 dark:bg-brand-500/10" : "hover:border-brand-400"
          }`}
        >
          {uploading.length ? (
            <UploadProgress items={uploading} />
          ) : (
            <>
              <span className="grid h-16 w-16 place-items-center rounded-2xl bg-brand-600 text-white shadow-lg shadow-brand-600/25"><Upload className="h-7 w-7" /></span>
              <p className="mt-5 text-lg font-semibold">{multi ? "Choose files" : "Choose a file"} or drop {multi ? "them" : "it"} here</p>
              <p className="mt-1 text-sm text-slate-500">{tool.accept.map((a) => a.slice(1).toUpperCase()).filter((v, i, a) => a.indexOf(v) === i).join(", ")} · you can also paste with Ctrl+V</p>
              <PrivacyNote tool={tool} />
              {ISOLATED.test(`/${tool.slug}`) && <p className="mt-3 max-w-md text-xs text-slate-500">The first conversion downloads the converter (about 45 MB). After that it starts right away.</p>}
            </>
          )}
          {error && <p className="mt-4 text-sm text-rose-600">{error}</p>}
        </div>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[1fr_360px]">
          <section className="card min-w-0 p-4 sm:p-6">
            {needsPrompt ? (
              <PasswordPrompt file={locked!} onUnlocked={(info) => setFiles((cur) => cur.map((f) => (f.id === info.id ? info : f)))} />
            ) : (
              <Workspace tool={tool} files={files} setFiles={setFiles} values={values} set={set} pagesKey={pagesOpt?.key} />
            )}
            {(multi || files.length === 0) && (
              <div className="mt-6 flex flex-wrap items-center gap-3">
                {uploading.length > 0 && <UploadProgress items={uploading} compact />}
                {files.length < tool.max_files && (
                  <button className="btn-outline" onClick={() => inputRef.current?.click()}><Plus className="h-4 w-4" /> {files.length ? "Add more files" : "Add a file"}</button>
                )}
                {multi && files.length > 1 && <span className="text-sm text-slate-500">Drag to change the order</span>}
              </div>
            )}
          </section>

          <aside className="card sticky top-20 flex max-h-[calc(100vh-6rem)] flex-col">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <h2 className="font-semibold">Settings</h2>
              {files.length > 0 && <button className="text-sm text-slate-500 hover:text-slate-800 dark:hover:text-white" onClick={reset}>Start over</button>}
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-5">
              <OptionsPanel options={tool.options} values={values} onChange={set} hidePages={tool.ui === "pages" && !!pagesOpt} />
            </div>
            <div className="border-t border-slate-200 p-5 dark:border-slate-800">
              {error && (
                <div className="mb-3 flex gap-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /> <span>{error}</span>
                </div>
              )}
              <button className="btn-primary h-12 w-full text-base" disabled={running || !!missing || !!needsPrompt || !tool.available} onClick={runTool}>
                {running ? <><Loader2 className="h-5 w-5 animate-spin" /> {progress ? `Working… ${Math.round(progress.f * 100)}%` : "Working…"}</> : <>{actionLabel(tool)}</>}
              </button>
              {running && progress && (
                <div className="mt-3">
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"><div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${Math.round(progress.f * 100)}%` }} /></div>
                  {progress.label && <p className="mt-1.5 text-center text-xs text-slate-500">{progress.label}</p>}
                </div>
              )}
              {missing && !running && <p className="mt-2 text-center text-xs text-slate-500">{missing}</p>}
            </div>
          </aside>
        </div>
      )}

      <AdSlot config={config} slot="tool" className="mt-14" />
      <ToolGuide tool={tool} />
    </div>
  );
}

function actionLabel(tool: Tool) {
  const map: Record<string, string> = {
    merge: "Merge PDFs", split: "Split PDF", compress: "Compress PDF", protect: "Protect PDF", unlock: "Unlock PDF",
    redact: "Redact permanently", sign: "Sign & download", ocr: "Recognise text", compare: "Compare", organize: "Save changes",
  };
  return map[tool.id] ?? (tool.category === "convert" ? `Convert to ${tool.output_label}` : tool.name);
}

function PrivacyNote({ tool }: { tool: Tool }) {
  const local = tool.engine === "browser";
  const Icon = local ? MonitorSmartphone : CloudUpload;
  return (
    <p className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
      <Icon className="h-3.5 w-3.5" />
      {local ? "Runs on your device: your files are never uploaded" : "Sent securely to our server and deleted within 1 hour"}
    </p>
  );
}

function UploadProgress({ items, compact }: { items: Uploading[]; compact?: boolean }) {
  return (
    <div className={compact ? "flex flex-1 flex-col gap-1" : "w-full max-w-sm space-y-3"}>
      {items.map((u) => (
        <div key={u.key}>
          <div className="mb-1 flex justify-between text-xs text-slate-500"><span className="truncate">{u.name}</span><span>{u.pct < 0 ? "Opening…" : `${u.pct}%`}</span></div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
            <div className={`h-full rounded-full bg-brand-600 transition-all ${u.pct < 0 ? "animate-pulse" : ""}`} style={{ width: `${u.pct < 0 ? 100 : u.pct}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function PasswordPrompt({ file, onUnlocked }: { file: FileInfo; onUnlocked: (f: FileInfo) => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      onUnlocked(await api.password(file.id, pw));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mx-auto max-w-sm py-12 text-center">
      <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"><KeyRound className="h-6 w-6" /></span>
      <h3 className="mt-4 text-lg font-semibold">“{file.name}” is password-protected</h3>
      <p className="mt-1 text-sm text-slate-500">Enter the password to open it. {file.local ? "It never leaves your device." : "It stays in server memory only."}</p>
      <input autoFocus type="password" className="input mt-5" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" />
      {err && <p className="mt-2 text-sm text-rose-600">{err}</p>}
      <button className="btn-primary mt-4 w-full" disabled={!pw || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Open file"}</button>
    </form>
  );
}

function Workspace({ tool, files, setFiles, values, set, pagesKey }: {
  tool: Tool; files: FileInfo[]; setFiles: (f: FileInfo[]) => void; values: Record<string, any>; set: (k: string, v: any) => void; pagesKey?: string;
}) {
  const f = files[0];
  if (!f) return <p className="py-10 text-center text-slate-500">{tool.min_files === 0 ? "Upload an HTML file, or paste HTML in the settings panel." : "No file yet."}</p>;
  const remove = (id: string) => setFiles(files.filter((x) => x.id !== id));

  if (tool.ui === "files" || tool.max_files > 1) return <FileList files={files} setFiles={setFiles} onRemove={remove} />;
  if (f.kind !== "pdf" || !f.pages) return <SingleFileCard file={f} onRemove={() => remove(f.id)} />;

  switch (tool.ui) {
    case "organize":
      return <OrganizeEditor file={f} onChange={(order, rotations) => { set("order", order); set("rotations", rotations); }} />;
    case "pages": {
      const opt = tool.options.find((o) => o.key === pagesKey);
      const required = !!opt?.required;
      return (
        <PageGrid file={f} spec={pagesKey ? values[pagesKey] : undefined} onSpec={pagesKey ? (s) => set(pagesKey, s) : undefined}
          mode={!pagesKey ? "view" : required ? "select-required" : "select-none-means-all"}
          rotatePreview={tool.id === "rotate" ? (values.angle === 270 ? -90 : values.angle) : 0} />
      );
    }
    case "place":
      return tool.id === "sign" ? (
        <SignPlacer file={f} signature={values.signature} items={(values.items as SignItem[]) ?? []} setItems={(i) => set("items", i)} />
      ) : (
        <TextPlacer file={f} items={(values.items as TextItem[]) ?? []} setItems={(i) => set("items", i)} />
      );
    case "redact":
      return <AreaPicker file={f} areas={(values.areas as Area[]) ?? []} setAreas={(a) => set("areas", a)} />;
    case "form":
      return <FormEditor file={f} values={values.fields ?? {}} setValues={(v) => set("fields", v)} />;
    default:
      return (
        <div>
          <SingleFileCard file={f} onRemove={() => remove(f.id)} />
          <div className="mt-6"><PageGrid file={f} mode="view" /></div>
        </div>
      );
  }
}

function SingleFileCard({ file, onRemove }: { file: FileInfo; onRemove: () => void }) {
  return (
    <div className="flex items-center gap-4 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
      <div className="w-14 shrink-0"><Thumb file={file} page={1} width={120} /></div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{file.name}</p>
        <p className="text-sm text-slate-500">
          {file.pages ? `${file.pages} page${file.pages > 1 ? "s" : ""} · ` : ""}{(file.size / 1024 / 1024).toFixed(2)} MB
          {file.kind === "pdf" && file.has_text === false && " · scanned (no text layer)"}
          {file.encrypted && " · encrypted"}
        </p>
      </div>
      <button className="btn-ghost px-3 py-1.5 text-sm" onClick={onRemove}>Change file</button>
    </div>
  );
}
