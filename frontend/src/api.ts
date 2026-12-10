import { useEffect, useState } from "react";
import { engine } from "./engine/client";
import { forBrowser } from "./engine/meta";

export type Choice = { value: string | number; label: string };

export type Option = {
  key: string;
  label: string;
  type: string;
  default: any;
  choices?: Choice[] | null;
  advanced?: boolean;
  help?: string | null;
  min?: number | null;
  max?: number | null;
  step?: number | null;
  unit?: string | null;
  placeholder?: string | null;
  required?: boolean;
  show_if?: Record<string, any> | null;
  prefill?: string | null;
};

export type Tool = {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  accept: string[];
  min_files: number;
  max_files: number;
  options: Option[];
  ui: string;
  requires?: string | null;
  keywords: string[];
  output_label: string;
  available: boolean;
  slug: string;
  seo_title?: string;
  seo_description?: string;
  intro?: string;
  steps?: string[];
  faqs?: { q: string; a: string }[];
  /** "browser": runs on the visitor's device; "server": needs the optional Foldly API server */
  engine?: "browser" | "server";
};

export type SiteConfig = {
  site_name: string;
  site_url: string;
  tagline: string;
  contact_email: string;
  source_url: string;
  adsense_client: string;
  adsense_slots: Record<"tool" | "result" | "content", string>;
  max_upload_mb: number;
  max_pages: number;
  api_url?: string;
};

export type SitePage = { slug: string; title: string; description: string; kind: "page" | "guide"; date: string; html: string };

export type Category = { id: string; name: string; description: string };

export type FormField = { name: string; label: string; type: string; value: any; choices: string[]; page: number; on?: string | null };

export type FileInfo = {
  id: string;
  name: string;
  size: number;
  kind?: string;
  pages: number | null;
  encrypted?: boolean;
  needs_password?: boolean;
  has_text?: boolean;
  metadata?: Record<string, string>;
  page_sizes?: [number, number][];
  fields?: FormField[];
  local?: boolean;
};

export type RunResult = {
  job: string;
  tool: string;
  files: { name: string; size: number; url: string; view?: string; file_id?: string; pages?: number | null }[];
  download: string;
  download_name: string;
  summary: Record<string, any>;
  notes: string[];
  seconds: number;
};

export type Health = { ok: boolean; version: string; engines: { libreoffice: boolean; tesseract: boolean; ocr_languages: string[] } };

let BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") ?? "";
let STATIC = false;

/** Server URLs get the API base; blob:/http(s) URLs pass through untouched. */
export const apiUrl = (path: string) => (/^(blob:|https?:)/.test(path) ? path : `${BASE}${path}`);

async function handle<T>(res: Response): Promise<T> {
  if (res.ok) return res.json();
  let msg = `Request failed (${res.status})`;
  try {
    const body = await res.json();
    msg = body.error || body.detail || msg;
  } catch {
    /* not JSON */
  }
  throw new Error(msg);
}

export type SiteData = { categories: Category[]; tools: Tool[]; config: SiteConfig | null; content: { pages: SitePage[]; guides: SitePage[] } | null };

const SERVER_DOWN = "This tool needs the Foldly conversion server, which isn't available right now. Please try again later.";

export const api = {
  /** Everything the app needs to start: from /site-data.json on static hosting, or from the API server. */
  async site(): Promise<SiteData> {
    try {
      const r = await fetch("/site-data.json", { cache: "no-cache" });
      if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) {
        const d = await r.json();
        STATIC = true;
        if (d.config?.api_url) BASE = d.config.api_url.replace(/\/$/, "");
        return { categories: d.categories, tools: d.tools.map(forBrowser), config: d.config, content: { pages: d.pages, guides: d.guides } };
      }
    } catch {
      /* not a static build */
    }
    const [tools, config, content] = await Promise.all([
      fetch(apiUrl("/api/tools")).then((r) => handle<{ categories: Category[]; tools: Tool[] }>(r)),
      api.config().catch(() => null),
      api.pages().catch(() => null),
    ]);
    return { categories: tools.categories, tools: tools.tools.map(forBrowser), config, content };
  },
  /** Health of the optional API server; null when there is none. */
  async health(): Promise<Health | null> {
    if (STATIC && !BASE) return null;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      return await fetch(apiUrl("/api/health"), { signal: ctl.signal }).then((r) => handle<Health>(r));
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  },
  config: () => fetch(apiUrl("/api/config")).then((r) => handle<SiteConfig>(r)),
  pages: () => fetch(apiUrl("/api/pages")).then((r) => handle<{ pages: SitePage[]; guides: SitePage[] }>(r)),

  upload(file: File, tool: Tool, onProgress?: (pct: number) => void): Promise<FileInfo> {
    if (tool.engine === "browser") return engine.add(file);
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", apiUrl("/api/files"));
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => {
        try {
          const body = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) resolve(body);
          else reject(new Error(body.error || body.detail || "Upload failed"));
        } catch {
          reject(new Error("Upload failed"));
        }
      };
      xhr.onerror = () => reject(new Error(SERVER_DOWN));
      const fd = new FormData();
      fd.append("file", file);
      xhr.send(fd);
    });
  },

  password: (id: string, password: string) =>
    engine.isLocalId(id)
      ? engine.password(id, password)
      : fetch(apiUrl(`/api/files/${id}/password`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        }).then((r) => handle<FileInfo>(r)),

  run: (tool: Tool, files: string[], options: Record<string, any>, onProgress?: (fraction: number, label?: string) => void) =>
    tool.engine === "browser"
      ? engine.run(tool.id, files, options, onProgress)
      : fetch(apiUrl(`/api/tools/${tool.id}/run`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ files, options }),
        })
          .catch(() => Promise.reject(new Error(SERVER_DOWN)))
          .then((r) => handle<RunResult>(r))
          .then((r) => ({ ...r, files: r.files.map((f) => ({ ...f, view: apiUrl(`${f.url}?inline=true`) })) })),

  /** A file from an earlier step (?file=…), moved to the engine this tool runs on if needed. */
  async continueWith(id: string, tool: Tool): Promise<FileInfo | null> {
    const local = engine.isLocalId(id);
    if (local && tool.engine === "browser") return engine.info(id);
    if (!local && tool.engine !== "browser") return fetch(apiUrl(`/api/files/${id}`)).then((r) => (r.ok ? r.json() : null));
    if (local) {
      const { name, bytes } = await engine.bytes(id);
      return api.upload(new File([bytes as BlobPart], name, { type: "application/pdf" }), tool);
    }
    const r = await fetch(apiUrl(`/api/files/${id}/raw`));
    if (!r.ok) return null;
    const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "document.pdf";
    return engine.add({ name: decodeURIComponent(name), bytes: new Uint8Array(await r.arrayBuffer()) });
  },
};

/** URL of a rendered page image: rendered on the device for local files, by the server otherwise. */
export function usePageImage(fileId: string, page: number, width: number): string | undefined {
  const local = engine.isLocalId(fileId);
  const [src, setSrc] = useState<string | undefined>();
  useEffect(() => {
    if (!local) return;
    let live = true;
    setSrc(undefined);
    engine.pageImage(fileId, page, width).then((u) => live && setSrc(u), () => {});
    return () => {
      live = false;
    };
  }, [fileId, page, width, local]);
  return local ? src : apiUrl(`/api/files/${fileId}/pages/${page}?width=${width}`);
}

export const toolHref = (t: Tool, fileId?: string) => `/${t.slug || t.id}${fileId ? `?file=${fileId}` : ""}`;

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
