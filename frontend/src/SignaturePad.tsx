import { useEffect, useRef, useState } from "react";
import { Check, Eraser } from "lucide-react";

const INKS = ["#111827", "#1d4ed8", "#0f766e"];
const SCRIPT_FONTS = [
  { label: "Elegant", css: '"Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive' },
  { label: "Classic", css: '"Lucida Handwriting", "Apple Chancery", cursive' },
  { label: "Simple", css: '"Segoe Print", "Comic Sans MS", "Bradley Hand", cursive' },
];

/** Crop a canvas to its non-transparent pixels and return a PNG data URL. */
function trimmed(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const pad = 6;
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1 + pad * 2;
  out.height = y1 - y0 + 1 + pad * 2;
  out.getContext("2d")!.drawImage(canvas, x0, y0, x1 - x0 + 1, y1 - y0 + 1, pad, pad, x1 - x0 + 1, y1 - y0 + 1);
  return out.toDataURL("image/png");
}

export default function SignaturePad({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const [mode, setMode] = useState<"draw" | "type" | "upload">("draw");
  const [ink, setInk] = useState(INKS[0]);
  const [editing, setEditing] = useState(!value);

  if (value && !editing)
    return (
      <div>
        <div className="checker flex h-24 items-center justify-center rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700">
          <img src={value} alt="Your signature" className="max-h-full max-w-full" />
        </div>
        <button type="button" className="btn-ghost mt-2 px-2 py-1 text-xs" onClick={() => setEditing(true)}>Change signature</button>
      </div>
    );

  const done = (v: string | null) => {
    if (!v) return;
    onChange(v);
    setEditing(false);
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-1 rounded-xl bg-slate-100 p-1 text-sm dark:bg-slate-800/70">
        {(["draw", "type", "upload"] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMode(m)}
            className={`flex-1 rounded-lg py-1.5 font-medium capitalize ${mode === m ? "bg-white shadow-sm dark:bg-slate-950" : "text-slate-500"}`}>
            {m}
          </button>
        ))}
      </div>
      {mode !== "upload" && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-500">Ink</span>
          {INKS.map((c) => (
            <button key={c} type="button" onClick={() => setInk(c)} aria-label={`Ink ${c}`}
              className={`h-5 w-5 rounded-full ring-2 ring-offset-2 dark:ring-offset-slate-900 ${ink === c ? "ring-brand-500" : "ring-transparent"}`} style={{ background: c }} />
          ))}
        </div>
      )}
      {mode === "draw" && <DrawPad ink={ink} onDone={done} />}
      {mode === "type" && <TypePad ink={ink} onDone={done} />}
      {mode === "upload" && <UploadPad onDone={done} />}
    </div>
  );
}

function DrawPad({ ink, onDone }: { ink: string; onDone: (v: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    const c = ref.current!;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio * 2;
    c.height = c.offsetHeight * ratio * 2;
  }, []);

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * ref.current!.width, y: ((e.clientY - r.top) / r.height) * ref.current!.height };
  };
  const down = (e: React.PointerEvent) => {
    ref.current!.setPointerCapture(e.pointerId);
    drawing.current = true;
    last.current = pos(e);
  };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current) return;
    const ctx = ref.current!.getContext("2d")!;
    const p = pos(e);
    const l = last.current!;
    ctx.strokeStyle = ink;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(3, ref.current!.width / 160) * (0.75 + 0.5 * (e.pressure || 0.5));
    ctx.beginPath();
    ctx.moveTo(l.x, l.y);
    ctx.quadraticCurveTo(l.x, l.y, (l.x + p.x) / 2, (l.y + p.y) / 2);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last.current = p;
    setDirty(true);
  };
  const clear = () => {
    const c = ref.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setDirty(false);
  };
  return (
    <div>
      <canvas ref={ref} onPointerDown={down} onPointerMove={move} onPointerUp={() => (drawing.current = false)}
        className="h-36 w-full touch-none rounded-xl border border-slate-300 bg-white dark:border-slate-700" />
      <div className="mt-2 flex justify-between">
        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={clear}><Eraser className="h-3.5 w-3.5" /> Clear</button>
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={!dirty} onClick={() => onDone(trimmed(ref.current!))}>
          <Check className="h-3.5 w-3.5" /> Use signature
        </button>
      </div>
    </div>
  );
}

function TypePad({ ink, onDone }: { ink: string; onDone: (v: string | null) => void }) {
  const [name, setName] = useState("");
  const [font, setFont] = useState(0);
  const render = () => {
    const c = document.createElement("canvas");
    c.width = 1400;
    c.height = 360;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = ink;
    ctx.font = `150px ${SCRIPT_FONTS[font].css}`;
    ctx.textBaseline = "middle";
    ctx.fillText(name, 30, 180, 1340);
    return trimmed(c);
  };
  return (
    <div className="space-y-2">
      <input className="input" placeholder="Type your name" value={name} onChange={(e) => setName(e.target.value)} />
      <div className="grid gap-1.5">
        {SCRIPT_FONTS.map((f, i) => (
          <button key={f.label} type="button" onClick={() => setFont(i)}
            className={`truncate rounded-xl border px-3 py-2 text-left text-2xl ${font === i ? "border-brand-500 bg-brand-50 dark:bg-brand-500/10" : "border-slate-200 dark:border-slate-700"}`}
            style={{ fontFamily: f.css, color: ink }}>
            {name || "Your Name"}
          </button>
        ))}
      </div>
      <div className="flex justify-end">
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={!name.trim()} onClick={() => onDone(render())}>
          <Check className="h-3.5 w-3.5" /> Use signature
        </button>
      </div>
    </div>
  );
}

function UploadPad({ onDone }: { onDone: (v: string | null) => void }) {
  const [removeBg, setRemoveBg] = useState(true);
  const pick = (f?: File) => {
    if (!f) return;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      const s = Math.min(1, 1600 / img.width);
      c.width = img.width * s;
      c.height = img.height * s;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0, c.width, c.height);
      if (removeBg) {
        // make paper-white pixels transparent so the signature sits naturally on the page
        const d = ctx.getImageData(0, 0, c.width, c.height);
        for (let i = 0; i < d.data.length; i += 4) {
          const l = 0.3 * d.data[i] + 0.59 * d.data[i + 1] + 0.11 * d.data[i + 2];
          if (l > 200) d.data[i + 3] = 0;
          else if (l > 150) d.data[i + 3] = Math.round(((200 - l) / 50) * d.data[i + 3]);
        }
        ctx.putImageData(d, 0, 0);
      }
      onDone(trimmed(c));
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(f);
  };
  return (
    <div className="space-y-2">
      <label className="flex h-28 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 text-sm text-slate-500 hover:border-brand-400 dark:border-slate-700">
        Choose a photo or scan of your signature
        <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
      </label>
      <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
        <input type="checkbox" checked={removeBg} onChange={(e) => setRemoveBg(e.target.checked)} className="accent-brand-600" />
        Remove white background
      </label>
    </div>
  );
}
