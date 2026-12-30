"""Turn frontend/dist into a complete static website for free static hosting (Cloudflare Pages).

Writes one pre-rendered HTML file per URL (same titles, descriptions, structured data and readable content the
server renders), plus site-data.json (the tool catalogue the app reads), sitemap.xml, robots.txt, ads.txt,
404.html and _headers. Settings come from ../.env, exactly like the server.

Usage (from the repo root):  python backend/export_static.py   (build.ps1 runs this for you)
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = Path(os.environ.get("FOLDLY_DIST", ROOT / "frontend" / "dist")).resolve()


def load_env(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def main() -> None:
    load_env(ROOT / ".env")
    sys.path.insert(0, str(ROOT / "backend"))
    from app import settings, site  # noqa: E402  (after .env is loaded)
    from app import tools as _registered  # noqa: E402,F401  (registers every tool)
    from app.core import CATEGORIES, TOOLS  # noqa: E402
    from app.content import ISOLATED_PAGES  # noqa: E402
    from app.pages import all_pages, guides  # noqa: E402

    if not (DIST / "index.html").is_file():
        sys.exit(f"{DIST / 'index.html'} not found. Build the frontend first (npm run build).")
    if settings.SITE_URL.startswith("http://localhost"):
        print("Warning: SITE_URL is not set in .env, so links in the sitemap point to localhost.")

    site.DIST = DIST
    site._template()  # read the clean template before index.html is replaced

    def write(rel: str, content: str | bytes) -> None:
        f = DIST / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, str):
            f.write_text(content, encoding="utf-8", newline="\n")
        else:
            f.write_bytes(content)

    html = lambda resp: resp.body.decode("utf-8")  # noqa: E731
    count = 0
    for tool_id in TOOLS:
        seo = site.tool_seo(tool_id)
        write(f"{seo['slug']}.html", html(site.render_tool(tool_id)))
        count += 1
    for slug, p in all_pages().items():
        write(f"{slug}.html", html(site.render_page(p, f"/{slug}")))
        count += 1
    write("guides.html", html(site.render_guides()))
    for slug, g in guides().items():
        write(f"guides/{slug}.html", html(site.render_page(g, f"/guides/{slug}")))
        count += 1
    count += 1
    write("404.html", html(site.render_404()))
    write("index.html", html(site.render_home()))

    # what the app needs at startup (the API server is optional, so this replaces /api/tools, /api/config, /api/pages)
    tools = []
    for t in TOOLS.values():
        d = t.public()
        d["available"] = True
        d.update(site.tool_seo(t.id))
        tools.append(d)
    pages = site.api_pages()
    data = {"categories": CATEGORIES, "tools": tools, "config": settings.public_config(), **pages}
    write("site-data.json", json.dumps(data, ensure_ascii=False, separators=(",", ":")))

    write("robots.txt", site.robots())
    write("sitemap.xml", site.sitemap().body)
    if settings.ADSENSE_CLIENT:
        write("ads.txt", site.ads_txt())
    elif (DIST / "ads.txt").exists():
        (DIST / "ads.txt").unlink()

    api = settings.API_URL
    connect = "'self'" + (f" {api}" if api else "")
    # LibreOffice (WebAssembly) needs shared memory, which browsers only allow on isolated pages
    isolated = "".join(f"/{slug}\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n\n" for slug in ISOLATED_PAGES)
    write("_headers", f"""/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: SAMEORIGIN
  Permissions-Policy: camera=(), microphone=(), geolocation=()

{isolated}
/assets/*
  Cache-Control: public, max-age=31536000, immutable
  Cross-Origin-Embedder-Policy: require-corp

/tesseract/*
  Cache-Control: public, max-age=2592000
  Cross-Origin-Embedder-Policy: require-corp

/office/lo-*
  Cache-Control: public, max-age=31536000, immutable
  Cross-Origin-Embedder-Policy: require-corp

/tessdata/*
  Cache-Control: public, max-age=2592000

/fonts/*
  Cache-Control: public, max-age=2592000

/site-data.json
  Cache-Control: public, max-age=300
""")
    big = [f for f in DIST.rglob("*") if f.is_file() and f.stat().st_size > 25 * 1024 * 1024]
    if big:
        sys.exit(f"These files are over Cloudflare Pages' 25 MB limit: {', '.join(str(b) for b in big)}")
    files = sum(1 for f in DIST.rglob("*") if f.is_file())
    print(f"Static site ready in {DIST}  ({count} pages, {files} files)")


if __name__ == "__main__":
    main()
