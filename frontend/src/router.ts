import { useEffect, useState } from "react";

/** Tiny history-API router: real URLs like /compress-pdf that search engines can index. */

const EVENT = "foldly:navigate";

export function navigate(href: string, replace = false) {
  if (replace) history.replaceState(null, "", href);
  else history.pushState(null, "", href);
  window.dispatchEvent(new Event(EVENT));
  if (!replace) window.scrollTo({ top: 0 });
}

export function useLocation() {
  const read = () => ({ path: decodeURI(window.location.pathname).replace(/\/+$/, "") || "/", search: window.location.search });
  const [loc, setLoc] = useState(read);
  useEffect(() => {
    const on = () => setLoc(read());
    window.addEventListener("popstate", on);
    window.addEventListener(EVENT, on);
    // intercept same-site link clicks so the app doesn't reload
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || a.target || a.hasAttribute("download") || a.dataset.native !== undefined) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname.startsWith("/api/") || /\.(txt|xml)$/.test(url.pathname)) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return; // in-page anchor
      e.preventDefault();
      navigate(url.pathname + url.search + url.hash);
    };
    document.addEventListener("click", click);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener(EVENT, on);
      document.removeEventListener("click", click);
    };
  }, []);
  return loc;
}

export const queryParam = (name: string) => new URLSearchParams(window.location.search).get(name);
