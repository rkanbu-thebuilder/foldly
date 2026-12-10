import { ChevronDown } from "lucide-react";
import type { SitePage, SiteConfig, Tool } from "./api";
import AdSlot from "./AdSlot";

/** "How it works" + FAQ under each tool: useful for people and gives every tool page real content. */
export default function ToolGuide({ tool }: { tool: Tool }) {
  if (!tool.intro) return null;
  return (
    <section className="mx-auto mt-16 max-w-3xl border-t border-slate-200 pt-12 dark:border-slate-800">
      <h2 className="text-2xl font-bold tracking-tight">{tool.seo_title || tool.name}</h2>
      <p className="mt-3 leading-relaxed text-slate-600 dark:text-slate-300">{tool.intro}</p>

      {tool.steps && tool.steps.length > 0 && (
        <>
          <h3 className="mt-10 text-lg font-semibold">How to use {tool.name}</h3>
          <ol className="mt-4 space-y-3">
            {tool.steps.map((s, i) => (
              <li key={i} className="flex gap-3">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-200">{i + 1}</span>
                <span className="pt-0.5 text-slate-700 dark:text-slate-300">{s}</span>
              </li>
            ))}
          </ol>
        </>
      )}

      {tool.faqs && tool.faqs.length > 0 && (
        <>
          <h3 className="mt-10 text-lg font-semibold">Frequently asked questions</h3>
          <div className="mt-4 divide-y divide-slate-200 rounded-2xl ring-1 ring-slate-200 dark:divide-slate-800 dark:ring-slate-800">
            {tool.faqs.map((f, i) => (
              <details key={i} className="group px-5 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium">
                  {f.q}
                  <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition group-open:rotate-180" />
                </summary>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{f.a}</p>
              </details>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** About / Privacy / Terms / Contact and guide articles. HTML comes from our own server (backend/app/pages.py). */
export function ContentPage({ page, config }: { page: SitePage; config: SiteConfig | null }) {
  return (
    <article className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      {page.kind === "guide" && (
        <a href="/guides" className="text-sm font-medium text-brand-600 hover:underline dark:text-brand-400">← All guides</a>
      )}
      <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{page.title}</h1>
      {page.kind === "guide" && <p className="mt-3 text-lg text-slate-600 dark:text-slate-400">{page.description}</p>}
      <div className="prose-content mt-8" dangerouslySetInnerHTML={{ __html: page.html }} />
      {page.kind === "guide" && <AdSlot config={config} slot="content" className="mt-12" />}
    </article>
  );
}

export function GuidesIndex({ guides }: { guides: SitePage[] }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">PDF guides and tips</h1>
      <p className="mt-3 text-slate-600 dark:text-slate-400">Practical how-tos for everyday document tasks.</p>
      <div className="mt-8 space-y-3">
        {guides.map((g) => (
          <a key={g.slug} href={`/guides/${g.slug}`} className="card block p-5 transition hover:border-brand-300">
            <h2 className="font-semibold">{g.title}</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{g.description}</p>
          </a>
        ))}
      </div>
    </div>
  );
}
