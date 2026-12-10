import { useRef, useState } from "react";
import { ChevronDown, Eye, EyeOff, ImagePlus, X } from "lucide-react";
import type { Option } from "./api";
import SignaturePad from "./SignaturePad";

/** Option types rendered by the workspace editors, not by this panel. */
const WORKSPACE_TYPES = new Set(["placement", "rects", "order", "formfields", "hidden"]);

export function isVisible(opt: Option, values: Record<string, any>) {
  if (!opt.show_if) return true;
  return Object.entries(opt.show_if).every(([k, v]) => (Array.isArray(v) ? v.includes(values[k]) : values[k] === v));
}

export function OptionsPanel({
  options,
  values,
  onChange,
  hidePages,
}: {
  options: Option[];
  values: Record<string, any>;
  onChange: (key: string, v: any) => void;
  hidePages?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const shown = options.filter((o) => !WORKSPACE_TYPES.has(o.type) && !(hidePages && o.type === "pages") && isVisible(o, values));
  const basic = shown.filter((o) => !o.advanced);
  const adv = shown.filter((o) => o.advanced);
  if (!shown.length) return <p className="text-sm text-slate-500">No settings needed. Just press the button.</p>;
  return (
    <div className="space-y-5">
      {basic.map((o) => (
        <Field key={o.key} opt={o} value={values[o.key]} onChange={(v) => onChange(o.key, v)} />
      ))}
      {adv.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 dark:text-slate-300"
          >
            Advanced options
            <ChevronDown className={`h-4 w-4 transition ${open ? "rotate-180" : ""}`} />
          </button>
          {open && (
            <div className="space-y-5 border-t border-slate-200 p-4 dark:border-slate-800">
              {adv.map((o) => (
                <Field key={o.key} opt={o} value={values[o.key]} onChange={(v) => onChange(o.key, v)} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Field({ opt, value, onChange }: { opt: Option; value: any; onChange: (v: any) => void }) {
  const id = `opt-${opt.key}`;
  const help = opt.help ? <p className="help">{opt.help}</p> : null;
  const label = (
    <label htmlFor={id} className="label">
      {opt.label}
      {opt.required && <span className="text-rose-500"> *</span>}
    </label>
  );

  switch (opt.type) {
    case "boolean":
      return (
        <div>
          <label className="flex cursor-pointer items-start gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={!!value}
              onClick={() => onChange(!value)}
              className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition ${value ? "bg-brand-600" : "bg-slate-300 dark:bg-slate-700"}`}
            >
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${value ? "left-4.5" : "left-0.5"}`} />
            </button>
            <span className="text-sm text-slate-700 dark:text-slate-300">{opt.label}</span>
          </label>
          {opt.help && <p className="help ml-12">{opt.help}</p>}
        </div>
      );
    case "segmented":
      return (
        <div>
          {label}
          <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/70">
            {opt.choices?.map((c) => (
              <button
                key={String(c.value)}
                type="button"
                onClick={() => onChange(c.value)}
                className={`min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-sm font-medium whitespace-nowrap transition ${
                  value === c.value
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          {help}
        </div>
      );
    case "select":
      return (
        <div>
          {label}
          <select id={id} className="input" value={value ?? ""} onChange={(e) => {
            const c = opt.choices?.find((c) => String(c.value) === e.target.value);
            onChange(c ? c.value : e.target.value);
          }}>
            {opt.choices?.map((c) => (
              <option key={String(c.value)} value={String(c.value)}>{c.label}</option>
            ))}
          </select>
          {help}
        </div>
      );
    case "multiselect": {
      const arr: any[] = Array.isArray(value) ? value : [];
      return (
        <div>
          {label}
          <div className="flex flex-wrap gap-2">
            {opt.choices?.map((c) => {
              const on = arr.includes(c.value);
              return (
                <button
                  key={String(c.value)}
                  type="button"
                  onClick={() => onChange(on ? arr.filter((x) => x !== c.value) : [...arr, c.value])}
                  className={`rounded-full px-3 py-1 text-sm ring-1 transition ${
                    on ? "bg-brand-600 text-white ring-brand-600" : "text-slate-700 ring-slate-300 hover:bg-slate-100 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800"
                  }`}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
          {help}
        </div>
      );
    }
    case "slider":
      return (
        <div>
          <div className="flex items-baseline justify-between">
            {label}
            <span className="text-sm tabular-nums text-slate-500">{value}{opt.unit && opt.unit.startsWith("%") ? opt.unit : opt.unit ? ` ${opt.unit}` : ""}</span>
          </div>
          <input id={id} type="range" min={opt.min ?? 0} max={opt.max ?? 100} step={opt.step ?? 1} value={value ?? 0}
            onChange={(e) => onChange(+e.target.value)} className="w-full accent-brand-600" />
          {help}
        </div>
      );
    case "number":
      return (
        <div>
          {label}
          <div className="relative">
            <input id={id} type="number" className="input pr-12" min={opt.min ?? undefined} max={opt.max ?? undefined} step={opt.step ?? 1}
              value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? "" : +e.target.value)} />
            {opt.unit && <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-slate-400">{opt.unit}</span>}
          </div>
          {help}
        </div>
      );
    case "color":
      return (
        <div>
          {label}
          <div className="flex items-center gap-2">
            <input id={id} type="color" value={value || "#000000"} onChange={(e) => onChange(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded-lg border border-slate-300 bg-transparent p-1 dark:border-slate-700" />
            <input className="input font-mono" value={value || ""} onChange={(e) => onChange(e.target.value)} />
          </div>
        </div>
      );
    case "password":
      return <PasswordField id={id} label={label} help={help} value={value} onChange={onChange} />;
    case "textarea":
      return (
        <div>
          {label}
          <textarea id={id} rows={4} className="input resize-y" placeholder={opt.placeholder ?? ""} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
          {help}
        </div>
      );
    case "image":
      return <ImageField label={label} help={help} value={value} onChange={onChange} />;
    case "signature":
      return (
        <div>
          {label}
          <SignaturePad value={value} onChange={onChange} />
        </div>
      );
    case "pages":
      return (
        <div>
          {label}
          <input id={id} className="input" placeholder="all, or e.g. 1-3, 5, 8-" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
          {help}
        </div>
      );
    default:
      return (
        <div>
          {label}
          <input id={id} className="input" placeholder={opt.placeholder ?? ""} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
          {help}
        </div>
      );
  }
}

function PasswordField({ id, label, help, value, onChange }: { id: string; label: React.ReactNode; help: React.ReactNode; value: any; onChange: (v: any) => void }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      {label}
      <div className="relative">
        <input id={id} type={show ? "text" : "password"} autoComplete="new-password" className="input pr-10" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
        <button type="button" onClick={() => setShow(!show)} className="absolute top-1/2 right-2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600" aria-label={show ? "Hide password" : "Show password"}>
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {help}
    </div>
  );
}

function ImageField({ label, help, value, onChange }: { label: React.ReactNode; help: React.ReactNode; value: any; onChange: (v: any) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = (f?: File) => {
    if (!f) return;
    const r = new FileReader();
    r.onload = () => onChange(r.result);
    r.readAsDataURL(f);
  };
  return (
    <div>
      {label}
      {value ? (
        <div className="checker relative flex h-28 items-center justify-center rounded-xl border border-slate-200 p-2 dark:border-slate-700">
          <img src={value} alt="" className="max-h-full max-w-full object-contain" />
          <button type="button" onClick={() => onChange(null)} className="absolute top-2 right-2 rounded-full bg-white p-1 shadow dark:bg-slate-800" aria-label="Remove image">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => ref.current?.click()} className="flex h-28 w-full flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-300 text-sm text-slate-500 hover:border-brand-400 hover:text-brand-600 dark:border-slate-700">
          <ImagePlus className="h-6 w-6" /> Choose image
        </button>
      )}
      <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
      {help}
    </div>
  );
}
