import { useEffect, useRef } from "react";
import type { SiteConfig } from "./api";

declare global {
  interface Window {
    adsbygoogle?: unknown[];
  }
}

/**
 * A clearly labelled ad unit. Renders nothing unless AdSense is configured on the server
 * (ADSENSE_CLIENT + a slot id). Placed only in calm spots: never next to Upload, Run or Download buttons.
 */
export default function AdSlot({ config, slot, className = "" }: { config: SiteConfig | null; slot: "tool" | "result" | "content"; className?: string }) {
  const ref = useRef<HTMLModElement>(null);
  const client = config?.adsense_client;
  const id = config?.adsense_slots?.[slot];

  useEffect(() => {
    if (!client || !id || !ref.current || ref.current.dataset.adsbygoogleStatus) return;
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch {
      /* blocked by an ad blocker: fine */
    }
  }, [client, id]);

  // pages that run the office converter are isolated by the browser, so ads could not load there
  if (!client || !id || window.crossOriginIsolated) return null;
  return (
    <aside className={`mx-auto w-full max-w-4xl ${className}`} aria-label="Advertisement">
      <p className="mb-1 text-center text-[10px] font-medium tracking-wider text-slate-400 uppercase">Advertisement</p>
      <ins ref={ref} className="adsbygoogle block min-h-[100px]" style={{ display: "block" }} data-ad-client={client} data-ad-slot={id} data-ad-format="auto" data-full-width-responsive="true" />
    </aside>
  );
}
