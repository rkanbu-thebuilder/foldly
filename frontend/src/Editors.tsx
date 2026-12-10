import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, FileText, GripVertical, Lock, MousePointerClick, RotateCcw, RotateCw, Trash2, Undo2, X } from "lucide-react";
import { formatBytes, usePageImage, type FileInfo } from "./api";
import { parseSpec, toSpec } from "./pages";

// ----------------------------------------------------------------------------- thumbnails

export function Thumb({ file, page, width = 220, rotate = 0, className = "" }: { file: FileInfo; page: number; width?: number; rotate?: number; className?: string }) {
  const [loaded, setLoaded] = useState(false);
  const src = usePageImage(file.id, page, width);
  if (file.needs_password)
    return <div className={`grid aspect-[3/4] place-items-center rounded-lg bg-slate-100 text-slate-400 dark:bg-slate-800 ${className}`}><Lock className="h-6 w-6" /></div>;
  if (file.kind && file.kind !== "pdf" && file.kind !== "image")
    return <div className={`grid aspect-[3/4] place-items-center rounded-lg bg-slate-100 text-slate-400 dark:bg-slate-800 ${className}`}><FileText className="h-8 w-8" /></div>;
  return (
    <div className={`relative overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-slate-200 dark:ring-slate-700 ${loaded ? "" : "aspect-[3/4] animate-pulse bg-slate-100 dark:bg-slate-800"} ${className}`}>
      <img
        src={src}
        alt={`Page ${page}`}
        loading="lazy"
        draggable={false}
        onLoad={() => setLoaded(true)}
        className="block h-auto w-full transition-transform duration-300"
        style={{ transform: rotate ? `rotate(${rotate}deg) scale(${rotate % 180 ? 0.75 : 1})` : undefined }}
      />
    </div>
  );
}

// ----------------------------------------------------------------------------- page picker grid

export function PageGrid({
  file,
  spec,
  onSpec,
  mode,
  rotatePreview = 0,
}: {
  file: FileInfo;
  spec?: string;
  onSpec?: (s: string) => void;
  mode: "select-none-means-all" | "select-required" | "view";
  rotatePreview?: number;
}) {
  const count = file.pages ?? 0;
  const sel = parseSpec(spec, count);
  const all = spec?.trim().toLowerCase() === "all";
  const highlightAll = mode === "select-none-means-all" && (all || sel.size === 0);
  const lastClicked = useRef<number | null>(null);

  const toggle = (p: number, shift: boolean) => {
    if (!onSpec) return;
    const next = new Set(all ? [] : sel);
    if (shift && lastClicked.current) {
      const [a, b] = [Math.min(lastClicked.current, p), Math.max(lastClicked.current, p)];
      for (let i = a; i <= b; i++) next.add(i);
    } else if (next.has(p)) next.delete(p);
    else next.add(p);
    lastClicked.current = p;
    onSpec(next.size === 0 && mode === "select-none-means-all" ? "all" : toSpec(next, count));
  };

  return (
    <div>
      {mode !== "view" && onSpec && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input
            className="input max-w-xs"
            value={spec ?? ""}
            placeholder="Click pages or type e.g. 1-3, 5"
            onChange={(e) => onSpec(e.target.value)}
          />
          <button className="btn-ghost px-3 py-2" onClick={() => onSpec(mode === "select-none-means-all" ? "all" : toSpec(new Set(Array.from({ length: count }, (_, i) => i + 1)), count))}>Select all</button>
          <button className="btn-ghost px-3 py-2" onClick={() => onSpec(mode === "select-none-means-all" ? "all" : "")}>Clear</button>
          <button className="btn-ghost px-3 py-2" onClick={() => onSpec(toSpec(new Set(Array.from({ length: count }, (_, i) => i + 1).filter((i) => i % 2 === 1)), count))}>Odd</button>
          <button className="btn-ghost px-3 py-2" onClick={() => onSpec(toSpec(new Set(Array.from({ length: count }, (_, i) => i + 1).filter((i) => i % 2 === 0)), count))}>Even</button>
          <span className="ml-auto text-sm text-slate-500">
            {highlightAll ? `All ${count} pages` : `${sel.size} of ${count} selected`} · Shift-click to select a range
          </span>
        </div>
      )}
      <div className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {Array.from({ length: count }, (_, i) => i + 1).map((p) => {
          const on = highlightAll || sel.has(p);
          return (
            <button
              key={p}
              type="button"
              disabled={mode === "view"}
              onClick={(e) => toggle(p, e.shiftKey)}
              className={`group relative rounded-xl p-1.5 text-left transition ${mode === "view" ? "" : "hover:bg-slate-100 dark:hover:bg-slate-800"} ${
                on && mode !== "view" ? "bg-brand-50 ring-2 ring-brand-500 dark:bg-brand-500/10" : ""
              }`}
            >
              <Thumb file={file} page={p} rotate={on && rotatePreview ? rotatePreview : 0} />
              <span className="mt-1.5 block text-center text-xs text-slate-500">{p}</span>
              {on && mode !== "view" && (
                <span className="absolute top-3 right-3 grid h-5 w-5 place-items-center rounded-full bg-brand-600 text-white shadow">
                  <Check className="h-3 w-3" />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------- organize (drag & drop)

type Item = { page: number; rot: number; key: string };

export function OrganizeEditor({ file, onChange }: { file: FileInfo; onChange: (order: number[], rotations: Record<string, number>) => void }) {
  const count = file.pages ?? 0;
  const initial = () => Array.from({ length: count }, (_, i) => ({ page: i + 1, rot: 0, key: `${i + 1}` }));
  const [items, setItems] = useState<Item[]>(initial);
  const [deleted, setDeleted] = useState<Item[][]>([]);
  const drag = useRef<number | null>(null);
  const [over, setOver] = useState<number | null>(null);

  useEffect(() => {
    const rotations: Record<string, number> = {};
    items.forEach((it) => it.rot && (rotations[it.page] = ((it.rot % 360) + 360) % 360));
    onChange(items.map((i) => i.page), rotations);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (from: number, to: number) => {
    if (from === to) return;
    setItems((cur) => {
      const next = [...cur];
      const [x] = next.splice(from, 1);
      next.splice(to, 0, x);
      return next;
    });
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button className="btn-outline px-3 py-2" onClick={() => setItems((c) => [...c].reverse())}>Reverse order</button>
        <button className="btn-outline px-3 py-2" onClick={() => setItems((c) => c.map((i) => ({ ...i, rot: i.rot + 90 })))}><RotateCw className="h-4 w-4" /> Rotate all</button>
        {deleted.length > 0 && (
          <button className="btn-ghost px-3 py-2" onClick={() => { setItems(deleted[deleted.length - 1]); setDeleted((d) => d.slice(0, -1)); }}>
            <Undo2 className="h-4 w-4" /> Undo delete
          </button>
        )}
        <button className="btn-ghost px-3 py-2" onClick={() => { setItems(initial()); setDeleted([]); }}>Reset</button>
        <span className="ml-auto text-sm text-slate-500">Drag pages to reorder · {items.length} pages</span>
      </div>
      <div className="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {items.map((it, idx) => (
          <div
            key={it.key}
            draggable
            onDragStart={() => (drag.current = idx)}
            onDragOver={(e) => { e.preventDefault(); setOver(idx); }}
            onDragLeave={() => setOver(null)}
            onDrop={() => { if (drag.current !== null) move(drag.current, idx); drag.current = null; setOver(null); }}
            className={`group relative cursor-grab rounded-xl p-1.5 transition active:cursor-grabbing ${over === idx ? "bg-brand-50 ring-2 ring-brand-400 dark:bg-brand-500/10" : "hover:bg-slate-100 dark:hover:bg-slate-800"}`}
          >
            <Thumb file={file} page={it.page} rotate={it.rot} />
            <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
              <GripVertical className="h-3.5 w-3.5 opacity-50" />
              <span>{it.page}</span>
              <span className="w-3.5" />
            </div>
            <div className="absolute top-3 right-3 flex gap-1 opacity-0 transition group-hover:opacity-100 max-sm:opacity-100">
              <IconBtn label="Rotate left" onClick={() => setItems((c) => c.map((x, j) => (j === idx ? { ...x, rot: x.rot - 90 } : x)))}><RotateCcw className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Rotate right" onClick={() => setItems((c) => c.map((x, j) => (j === idx ? { ...x, rot: x.rot + 90 } : x)))}><RotateCw className="h-3.5 w-3.5" /></IconBtn>
              <IconBtn label="Delete page" danger onClick={() => { if (items.length > 1) { setDeleted((d) => [...d, items]); setItems((c) => c.filter((_, j) => j !== idx)); } }}>
                <Trash2 className="h-3.5 w-3.5" />
              </IconBtn>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function IconBtn({ children, onClick, label, danger }: { children: React.ReactNode; onClick: () => void; label: string; danger?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`grid h-7 w-7 place-items-center rounded-lg bg-white/95 shadow ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700 ${danger ? "text-rose-600 hover:bg-rose-50" : "text-slate-700 hover:bg-slate-50 dark:text-slate-200"}`}>
      {children}
    </button>
  );
}

// ----------------------------------------------------------------------------- multi-file list

export function FileList({ files, setFiles, onRemove }: { files: FileInfo[]; setFiles: (f: FileInfo[]) => void; onRemove: (id: string) => void }) {
  const drag = useRef<number | null>(null);
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {files.map((f, idx) => (
        <div
          key={f.id}
          draggable
          onDragStart={() => (drag.current = idx)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            if (drag.current === null || drag.current === idx) return;
            const next = [...files];
            const [x] = next.splice(drag.current, 1);
            next.splice(idx, 0, x);
            setFiles(next);
            drag.current = null;
          }}
          className="group relative cursor-grab rounded-xl bg-white p-2 ring-1 ring-slate-200 transition hover:ring-brand-300 dark:bg-slate-900 dark:ring-slate-800"
        >
          <span className="absolute top-3 left-3 z-10 grid h-6 min-w-6 place-items-center rounded-full bg-slate-900/80 px-1.5 text-xs font-semibold text-white">{idx + 1}</span>
          <button type="button" aria-label="Remove file" onClick={() => onRemove(f.id)}
            className="absolute top-3 right-3 z-10 grid h-6 w-6 place-items-center rounded-full bg-white text-slate-600 shadow ring-1 ring-slate-200 hover:text-rose-600 dark:bg-slate-800 dark:ring-slate-700">
            <X className="h-3.5 w-3.5" />
          </button>
          <Thumb file={f} page={1} />
          <p className="mt-2 truncate text-sm font-medium" title={f.name}>{f.name}</p>
          <p className="text-xs text-slate-500">{f.pages ? `${f.pages} page${f.pages > 1 ? "s" : ""} · ` : ""}{formatBytes(f.size)}</p>
        </div>
      ))}
    </div>
  );
}

// ----------------------------------------------------------------------------- big page viewer with overlay

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function PageViewer({
  file,
  page,
  setPage,
  children,
  onPointerDown,
  cursor = "crosshair",
  hint,
}: {
  file: FileInfo;
  page: number;
  setPage: (p: number) => void;
  children?: (scale: { w: number; h: number; ptToPx: number }) => React.ReactNode;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>, rel: { x: number; y: number }) => void;
  cursor?: string;
  hint?: string;
}) {
  const [wrapRef, wrapW] = useWidth<HTMLDivElement>();
  const size = file.page_sizes?.[page - 1] ?? [595, 842];
  const maxW = Math.min(wrapW, 820);
  const w = Math.max(1, maxW);
  const h = (w * size[1]) / size[0];
  const count = file.pages ?? 1;
  // whole hundreds of pixels, so resizing the window doesn't re-render the page on every pixel
  const src = usePageImage(file.id, page, Math.min(1600, Math.ceil((w * (window.devicePixelRatio || 1)) / 200) * 200));
  return (
    <div ref={wrapRef} className="w-full">
      <div className="mb-3 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-sm text-slate-500"><MousePointerClick className="h-4 w-4" /> {hint}</span>
        <div className="flex items-center gap-1">
          <button className="btn-ghost px-2 py-1.5" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></button>
          <span className="min-w-20 text-center text-sm tabular-nums">Page {page} / {count}</span>
          <button className="btn-ghost px-2 py-1.5" disabled={page >= count} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>
      {wrapW > 0 && (
        <div
          className="relative mx-auto select-none overflow-hidden rounded-lg bg-white shadow-md ring-1 ring-slate-200 dark:ring-slate-700"
          style={{ width: w, height: h, cursor }}
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.page) return;
            const r = e.currentTarget.getBoundingClientRect();
            onPointerDown?.(e, { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
          }}
        >
          <img data-page="1" src={src} alt={`Page ${page}`} draggable={false} className="absolute inset-0 h-full w-full" />
          {children?.({ w, h, ptToPx: w / size[0] })}
        </div>
      )}
    </div>
  );
}

/** Pointer-drag helper: calls onMove with delta in page fractions. */
function startDrag(e: React.PointerEvent, box: { w: number; h: number }, onMove: (dx: number, dy: number) => void) {
  e.stopPropagation();
  e.preventDefault();
  const sx = e.clientX, sy = e.clientY;
  const move = (ev: PointerEvent) => onMove((ev.clientX - sx) / box.w, (ev.clientY - sy) / box.h);
  const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));

// ----------------------------------------------------------------------------- add text

export type TextItem = { id: string; page: number; x: number; y: number; text: string; size: number; color: string; bold?: boolean };

export function TextPlacer({ file, items, setItems }: { file: FileInfo; items: TextItem[]; setItems: (i: TextItem[]) => void }) {
  const [page, setPage] = useState(1);
  const [active, setActive] = useState<string | null>(null);
  const update = (id: string, patch: Partial<TextItem>) => setItems(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const act = items.find((i) => i.id === active);
  return (
    <div>
      {act && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-slate-100 p-2 text-sm dark:bg-slate-800">
          <span className="px-1 text-slate-500">Size</span>
          <input type="number" min={6} max={96} className="input w-20 py-1" value={act.size} onChange={(e) => update(act.id, { size: +e.target.value || 12 })} />
          <input type="color" value={act.color} onChange={(e) => update(act.id, { color: e.target.value })} className="h-8 w-10 cursor-pointer rounded border-0 bg-transparent" aria-label="Text colour" />
          <button className={`btn px-3 py-1 ${act.bold ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900" : "btn-ghost"}`} onClick={() => update(act.id, { bold: !act.bold })}>B</button>
          <button className="btn-ghost ml-auto px-2 py-1 text-rose-600" onClick={() => { setItems(items.filter((i) => i.id !== act.id)); setActive(null); }}><Trash2 className="h-4 w-4" /> Remove</button>
        </div>
      )}
      <PageViewer
        file={file}
        page={page}
        setPage={setPage}
        cursor="text"
        hint="Click anywhere on the page to add text"
        onPointerDown={(_, rel) => {
          const id = crypto.randomUUID();
          setItems([...items, { id, page, x: rel.x, y: clamp(rel.y - 0.01), text: "", size: act?.size ?? 14, color: act?.color ?? "#111111" }]);
          setActive(id);
        }}
      >
        {({ w, h, ptToPx }) =>
          items.filter((i) => i.page === page).map((it) => (
            <div key={it.id} className={`group absolute rounded ${active === it.id ? "ring-2 ring-brand-500" : "ring-1 ring-brand-300/60 hover:ring-brand-400"}`}
              style={{ left: it.x * w, top: it.y * h }} onPointerDown={(e) => { e.stopPropagation(); setActive(it.id); }}>
              <span className="absolute -top-5 left-0 hidden cursor-move rounded bg-brand-600 px-1.5 text-[10px] text-white group-hover:block"
                onPointerDown={(e) => { const ox = it.x, oy = it.y; startDrag(e, { w, h }, (dx, dy) => update(it.id, { x: clamp(ox + dx), y: clamp(oy + dy) })); }}>
                move
              </span>
              <textarea
                autoFocus={active === it.id && !it.text}
                value={it.text}
                rows={Math.max(1, it.text.split("\n").length)}
                placeholder="Type here"
                onChange={(e) => update(it.id, { text: e.target.value })}
                className="block resize-none overflow-hidden border-0 bg-transparent p-0 whitespace-pre outline-none placeholder:text-brand-400"
                style={{ fontSize: it.size * ptToPx, lineHeight: 1.2, color: it.color, fontWeight: it.bold ? 700 : 400, fontFamily: "Helvetica, Arial, sans-serif",
                  width: Math.max(80, ...it.text.split("\n").map((l) => l.length * it.size * ptToPx * 0.56 + 12)) }}
              />
            </div>
          ))
        }
      </PageViewer>
    </div>
  );
}

// ----------------------------------------------------------------------------- signature placement

export type SignItem = { id: string; page: number; x: number; y: number; w: number };

export function SignPlacer({ file, signature, items, setItems }: { file: FileInfo; signature: string | null; items: SignItem[]; setItems: (i: SignItem[]) => void }) {
  const [page, setPage] = useState(1);
  const [aspect, setAspect] = useState(0.35);
  useEffect(() => {
    if (!signature) return;
    const img = new Image();
    img.onload = () => setAspect(img.height / img.width);
    img.src = signature;
  }, [signature]);
  const update = (id: string, patch: Partial<SignItem>) => setItems(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  return (
    <PageViewer
      file={file}
      page={page}
      setPage={setPage}
      cursor={signature ? "copy" : "not-allowed"}
      hint={signature ? "Click where the signature goes. Drag to move, use the corner to resize." : "First create your signature in the panel on the right."}
      onPointerDown={(_, rel) => {
        if (!signature) return;
        const w = 0.25;
        setItems([...items, { id: crypto.randomUUID(), page, x: clamp(rel.x - w / 2, 0, 1 - w), y: clamp(rel.y - 0.03), w }]);
      }}
    >
      {({ w: W, h: H }) =>
        signature &&
        items.filter((i) => i.page === page).map((it) => (
          <div key={it.id} className="group absolute cursor-move ring-1 ring-brand-400/70 ring-dashed hover:ring-2"
            style={{ left: it.x * W, top: it.y * H, width: it.w * W, height: it.w * W * aspect }}
            onPointerDown={(e) => { const ox = it.x, oy = it.y; startDrag(e, { w: W, h: H }, (dx, dy) => update(it.id, { x: clamp(ox + dx, 0, 1 - it.w), y: clamp(oy + dy) })); }}>
            <img src={signature} alt="" draggable={false} className="h-full w-full" />
            <button type="button" aria-label="Remove signature" onPointerDown={(e) => e.stopPropagation()} onClick={() => setItems(items.filter((i) => i.id !== it.id))}
              className="absolute -top-3 -right-3 hidden h-6 w-6 place-items-center rounded-full bg-rose-600 text-white shadow group-hover:grid">
              <X className="h-3.5 w-3.5" />
            </button>
            <span className="absolute -right-1.5 -bottom-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm bg-brand-600"
              onPointerDown={(e) => { const ow = it.w; startDrag(e, { w: W, h: H }, (dx) => update(it.id, { w: clamp(ow + dx, 0.05, 1 - it.x) })); }} />
          </div>
        ))
      }
    </PageViewer>
  );
}

// ----------------------------------------------------------------------------- redaction areas

export type Area = { id: string; page: number; x: number; y: number; w: number; h: number };

export function AreaPicker({ file, areas, setAreas }: { file: FileInfo; areas: Area[]; setAreas: (a: Area[]) => void }) {
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState<Area | null>(null);
  const areasRef = useRef(areas);
  areasRef.current = areas;
  return (
    <PageViewer
      file={file}
      page={page}
      setPage={setPage}
      hint="Drag on the page to black out an area"
      onPointerDown={(e, rel) => {
        const box = e.currentTarget.getBoundingClientRect();
        let cur: Area = { id: crypto.randomUUID(), page, x: rel.x, y: rel.y, w: 0, h: 0 };
        setDraft(cur);
        startDrag(e, { w: box.width, h: box.height }, (dx, dy) => {
          cur = { ...cur, x: clamp(Math.min(rel.x, rel.x + dx)), y: clamp(Math.min(rel.y, rel.y + dy)), w: Math.abs(dx), h: Math.abs(dy) };
          setDraft(cur);
        });
        const up = () => {
          window.removeEventListener("pointerup", up);
          setDraft(null);
          if (cur.w > 0.005 && cur.h > 0.005) setAreas([...areasRef.current, cur]);
        };
        window.addEventListener("pointerup", up);
      }}
    >
      {({ w, h }) => (
        <>
          {[...areas.filter((a) => a.page === page), ...(draft ? [draft] : [])].map((a) => (
            <div key={a.id} className="group absolute bg-slate-900/85 ring-1 ring-rose-500" style={{ left: a.x * w, top: a.y * h, width: a.w * w, height: a.h * h }}>
              {a !== draft && (
                <button type="button" aria-label="Remove area" onPointerDown={(e) => e.stopPropagation()} onClick={() => setAreas(areas.filter((x) => x.id !== a.id))}
                  className="absolute -top-3 -right-3 hidden h-6 w-6 place-items-center rounded-full bg-white text-slate-700 shadow group-hover:grid">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </PageViewer>
  );
}

// ----------------------------------------------------------------------------- form fields

export function FormEditor({ file, values, setValues }: { file: FileInfo; values: Record<string, any>; setValues: (v: Record<string, any>) => void }) {
  const fields = file.fields ?? [];
  if (!fields.length)
    return <div className="card p-8 text-center text-slate-500">This PDF has no fillable form fields. Use <a className="text-brand-600 underline" href="/add-text-to-pdf">Add Text</a> to type anywhere on it.</div>;
  const set = (k: string, v: any) => setValues({ ...values, [k]: v });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-4">
        {fields.map((f) => {
          const v = values[f.name] ?? (f.type === "checkbox" ? f.value && f.value !== "Off" : f.value ?? "");
          return (
            <div key={f.name}>
              {f.type === "checkbox" ? (
                <label className="flex items-center gap-2.5 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={!!v} onChange={(e) => set(f.name, e.target.checked)} /> {f.label}
                </label>
              ) : (
                <>
                  <label className="label">{f.label} <span className="font-normal text-slate-400">· page {f.page}</span></label>
                  {f.choices?.length ? (
                    <select className="input" value={v} onChange={(e) => set(f.name, e.target.value)}>
                      <option value="">Choose…</option>
                      {f.choices.map((c) => <option key={String(c)} value={String(c)}>{String(c)}</option>)}
                    </select>
                  ) : f.type === "radiobutton" ? (
                    <input className="input" value={v} placeholder={f.on ? `e.g. ${f.on}` : ""} onChange={(e) => set(f.name, e.target.value)} />
                  ) : (
                    <input className="input" value={v} onChange={(e) => set(f.name, e.target.value)} />
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="hidden lg:block">
        <Thumb file={file} page={1} width={600} />
      </div>
    </div>
  );
}
