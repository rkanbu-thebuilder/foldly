import { useEffect, useMemo, useState } from "react";
import { FileQuestion, Loader2, Moon, Search, ServerCog, Shield, Sun, Zap } from "lucide-react";
import { api, toolHref, type Category, type Health, type SiteConfig, type SitePage, type Tool } from "./api";
import { CATEGORY_COLORS, ToolIcon } from "./icons";
import { navigate, useLocation } from "./router";
import { ContentPage, GuidesIndex } from "./ToolGuide";
import ToolPage from "./ToolPage";

export default function App() {
  const { path } = useLocation();
  const [site, setSite] = useState<{ categories: Category[]; tools: Tool[] } | null>(null);
  const [health, setHealth] = useState<Health | null | undefined>(undefined); // undefined: still checking
  const [config, setConfig] = useState<SiteConfig | null>(null);
  const [content, setContent] = useState<{ pages: SitePage[]; guides: SitePage[] } | null>(null);
  const [error, setError] = useState("");
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));

  useEffect(() => {
    api
      .site()
      .then((d) => {
        setSite({ categories: d.categories, tools: d.tools });
        setConfig(d.config);
        setContent(d.content);
        api.health().then(setHealth);
      })
      .catch(() => setError("Couldn't load the app. Please check your connection and refresh."));
  }, []);

  // server-only tools (Office conversions) work only when the optional API server is up
  const data = useMemo(() => {
    if (!site) return null;
    const tools = site.tools.map((t) =>
      t.engine === "browser" ? t : { ...t, available: health === undefined ? true : !!health && (t.requires !== "libreoffice" || health.engines.libreoffice) },
    );
    return { categories: site.categories, tools };
  }, [site, health]);

  // old links like #/tool/compress?file=… -> /compress-pdf?file=…
  useEffect(() => {
    const m = window.location.hash.match(/^#\/tool\/([\w-]+)(\?.*)?$/);
    if (m && data) {
      const t = data.tools.find((x) => x.id === m[1]);
      navigate(t ? `/${t.slug}${m[2] ?? ""}` : "/", true);
    } else if (window.location.hash === "#/") navigate("/", true);
  }, [data]);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("foldly-theme", next ? "dark" : "light");
    } catch {
      /* ignore */
    }
  };

  const siteName = config?.site_name ?? "Foldly";
  const slug = path.slice(1);
  const tool = data?.tools.find((t) => t.slug === slug);
  const page = content?.pages.find((p) => p.slug === slug) ?? (slug.startsWith("guides/") ? content?.guides.find((g) => `guides/${g.slug}` === slug) : undefined);
  const isHome = path === "/";
  const isGuides = slug === "guides";
  const loading = !data || (!tool && !isHome && !content);

  // keep the tab title in step with client-side navigation (the server sets it on first load)
  useEffect(() => {
    const t = tool ? tool.seo_title || tool.name : page ? page.title : isGuides ? "PDF guides and tips" : null;
    document.title = t ? `${t} | ${siteName}` : `${siteName}: ${config?.tagline ?? "PDF tools that just work"}`;
  }, [tool, page, isGuides, siteName, config]);

  let body;
  if (error) {
    body = (
      <div className="mx-auto mt-24 max-w-md text-center">
        <ServerCog className="mx-auto h-10 w-10 text-slate-400" />
        <p className="mt-4 font-medium">{error}</p>
      </div>
    );
  } else if (loading) {
    body = <div className="grid h-[60vh] place-items-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>;
  } else if (tool) {
    body = <ToolPage key={tool.id} tool={tool} tools={data!.tools} config={config} />;
  } else if (isHome) {
    body = <Home categories={data!.categories} tools={data!.tools} />;
  } else if (page) {
    body = <ContentPage key={page.slug} page={page} config={config} />;
  } else if (isGuides && content) {
    body = <GuidesIndex guides={content.guides} />;
  } else {
    body = (
      <div className="mx-auto mt-24 max-w-md px-4 text-center">
        <FileQuestion className="mx-auto h-10 w-10 text-slate-400" />
        <h1 className="mt-4 text-2xl font-bold">Page not found</h1>
        <p className="mt-2 text-slate-500">That page doesn't exist, but every PDF tool is one click away.</p>
        <a href="/" className="btn-primary mt-6">See all tools</a>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/80 backdrop-blur dark:border-slate-800 dark:bg-slate-950/80">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
          <a href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-600 text-white shadow-sm">
              <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="currentColor"><path d="M6 3h8l5 5v13H6z" opacity=".95" /><path d="M14 3v5h5" fill="#c7d2fe" /></svg>
            </span>
            <span className="text-lg">{siteName}</span>
          </a>
          <nav className="flex items-center gap-1">
            <a href="/" className="btn-ghost hidden sm:inline-flex">All tools</a>
            <a href="/guides" className="btn-ghost hidden sm:inline-flex">Guides</a>
            <button onClick={toggleTheme} className="btn-ghost px-2.5" aria-label="Toggle dark mode">
              {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>
          </nav>
        </div>
      </header>

      <main className="flex-1">{body}</main>

      <footer className="border-t border-slate-200 py-8 text-sm text-slate-500 dark:border-slate-800">
        <div className="mx-auto flex max-w-7xl flex-col items-center gap-4 px-4 sm:px-6">
          <nav className="flex flex-wrap justify-center gap-x-6 gap-y-2">
            <a href="/about" className="hover:text-slate-900 dark:hover:text-white">About</a>
            <a href="/guides" className="hover:text-slate-900 dark:hover:text-white">Guides</a>
            <a href="/privacy" className="hover:text-slate-900 dark:hover:text-white">Privacy</a>
            <a href="/terms" className="hover:text-slate-900 dark:hover:text-white">Terms</a>
            <a href="/contact" className="hover:text-slate-900 dark:hover:text-white">Contact</a>
            {config?.source_url && <a href={config.source_url} rel="noopener" target="_blank" className="hover:text-slate-900 dark:hover:text-white">Source code</a>}
          </nav>
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1.5"><Shield className="h-3.5 w-3.5" /> Most tools run in your browser, so your files never leave your device</span>
            {health && <span>Office conversions: our own server, files deleted within 1 hour</span>}
          </div>
          <p className="text-xs">© {new Date().getFullYear()} {siteName} · Free software under the GNU AGPL v3</p>
        </div>
      </footer>
    </div>
  );
}

function Home({ categories, tools }: { categories: Category[]; tools: Tool[] }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return tools.filter(
      (t) =>
        (cat === "all" || t.category === cat) &&
        (!s || t.name.toLowerCase().includes(s) || t.description.toLowerCase().includes(s) || t.keywords.some((k) => k.includes(s))),
    );
  }, [q, cat, tools]);

  return (
    <div className="mx-auto max-w-7xl px-4 pb-20 sm:px-6">
      <section className="pt-14 pb-10 text-center sm:pt-20">
        <div className="mx-auto inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700 dark:bg-brand-500/10 dark:text-brand-200">
          <Zap className="h-3.5 w-3.5" /> {tools.length} tools · 100% private · no limits
        </div>
        <h1 className="mx-auto mt-5 max-w-3xl text-4xl font-bold tracking-tight sm:text-5xl">
          Every PDF tool you need, <span className="text-brand-600 dark:text-brand-500">done right.</span>
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-slate-600 dark:text-slate-400">
          Merge, compress, convert, sign, redact and OCR. Fast, accurate, free, and private: no sign-up, no watermarks.
        </p>
        <div className="relative mx-auto mt-8 max-w-xl">
          <Search className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="What do you want to do? Try “compress” or “jpg”"
            className="input h-13 rounded-2xl pl-12 text-base shadow-sm"
          />
        </div>
      </section>

      <div className="mb-6 flex flex-wrap justify-center gap-2">
        {[{ id: "all", name: "All" }, ...categories].map((c) => (
          <button
            key={c.id}
            onClick={() => setCat(c.id)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
              cat === c.id
                ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800 dark:hover:bg-slate-800"
            }`}
          >
            {c.name}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="py-16 text-center text-slate-500">No tool matches “{q}”.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((t) => (
            <a
              key={t.id}
              href={toolHref(t)}
              className="card group flex gap-4 p-4 transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-md dark:hover:border-brand-500/50"
            >
              <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${CATEGORY_COLORS[t.category]}`}>
                <ToolIcon name={t.icon} className="h-5.5 w-5.5" />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-2 font-semibold">
                  {t.name}
                  {!t.available && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800">coming soon</span>}
                </span>
                <span className="mt-1 line-clamp-2 block text-sm text-slate-500 dark:text-slate-400">{t.description}</span>
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
