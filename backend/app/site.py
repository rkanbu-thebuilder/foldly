"""Public website routes: real URLs for every tool and page, server-rendered <head> (title, description, canonical,
Open Graph, JSON-LD) plus readable static content for search engines, sitemap.xml, robots.txt and ads.txt.
The React app then takes over in the browser."""
from __future__ import annotations

import json
import re
from functools import lru_cache
from html import escape
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, Response

from . import settings
from .content import SLUG_TO_TOOL, TOOL_CONTENT, common_faqs
from .core import CATEGORIES, TOOLS
from .pages import all_pages, guides

router = APIRouter()
DIST: Path | None = None


def tool_seo(tool_id: str) -> dict:
    c = TOOL_CONTENT.get(tool_id)
    if not c:
        return {"slug": tool_id}
    return {"slug": c.slug, "seo_title": c.title, "seo_description": c.description, "intro": c.intro, "steps": c.steps,
            "faqs": [{"q": q, "a": a} for q, a in c.faqs + common_faqs(tool_id)]}


def _page_dict(p, with_html=True) -> dict:
    d = {"slug": p.slug, "title": p.title, "description": p.description, "kind": p.kind, "date": p.date}
    if with_html:
        d["html"] = p.html
    return d


@router.get("/api/pages")
def api_pages():
    return {"pages": [_page_dict(p) for p in all_pages().values()], "guides": [_page_dict(g) for g in guides().values()]}


# ----------------------------------------------------------------------------- HTML rendering


@lru_cache(maxsize=1)
def _template() -> str:
    return (DIST / "index.html").read_text(encoding="utf-8")


def _url(path: str) -> str:
    return settings.SITE_URL + path


def _jsonld(data) -> str:
    # escape "</" so content can never close the script tag
    return '<script type="application/ld+json">' + json.dumps(data, ensure_ascii=False).replace("</", "<\\/") + "</script>"


def _head(title: str, description: str, path: str, ld: list, noindex: bool = False) -> str:
    full_title = title if title.startswith(settings.SITE_NAME) else f"{title} | {settings.SITE_NAME}"
    t, d, u = escape(full_title), escape(description), escape(_url(path))
    tags = [f"<title>{t}</title>", f'<meta name="description" content="{d}" />']
    if noindex:
        tags.append('<meta name="robots" content="noindex" />')
    else:
        tags.append(f'<link rel="canonical" href="{u}" />')
    tags += [f'<meta property="og:type" content="website" />', f'<meta property="og:site_name" content="{escape(settings.SITE_NAME)}" />',
             f'<meta property="og:title" content="{t}" />', f'<meta property="og:description" content="{d}" />',
             f'<meta property="og:url" content="{u}" />', '<meta name="twitter:card" content="summary" />',
             '<meta name="theme-color" content="#4f46e5" />']
    tags += [_jsonld(x) for x in ld]
    if settings.GOOGLE_VERIFICATION:
        tags.append(f'<meta name="google-site-verification" content="{escape(settings.GOOGLE_VERIFICATION)}" />')
    if settings.ADSENSE_CLIENT:
        c = escape(settings.ADSENSE_CLIENT)
        tags.append(f'<meta name="google-adsense-account" content="{c}" />')
        tags.append(f'<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client={c}" crossorigin="anonymous"></script>')
    if settings.GA_ID:
        g = escape(settings.GA_ID)
        tags.append(f'<script async src="https://www.googletagmanager.com/gtag/js?id={g}"></script>')
        tags.append("<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}"
                    f"gtag('js',new Date());gtag('config','{g}');</script>")
    return "\n    ".join(tags)


def _render(title, description, path, body_html, ld=(), status=200, noindex=False) -> HTMLResponse:
    html = _template()
    html = re.sub(r"<title>.*?</title>", lambda _: _head(title, description, path, list(ld), noindex), html, count=1, flags=re.S)
    # static content inside #root: what crawlers and no-JS visitors see; React replaces it on load
    html = html.replace('<div id="root"></div>', f'<div id="root"><div class="ssr">{body_html}</div></div>', 1)
    return HTMLResponse(html, status_code=status, headers={"Cache-Control": "public, max-age=300"})


def _breadcrumb(*items) -> dict:
    return {"@context": "https://schema.org", "@type": "BreadcrumbList",
            "itemListElement": [{"@type": "ListItem", "position": i + 1, "name": n, "item": _url(p)} for i, (n, p) in enumerate(items)]}


def _nav() -> str:
    links = "".join(f'<li><a href="/{TOOL_CONTENT[t].slug}">{escape(TOOLS[t].name)}</a></li>' for t in TOOLS if t in TOOL_CONTENT)
    foot = " · ".join(f'<a href="/{s}">{n}</a>' for s, n in
                      (("about", "About"), ("privacy", "Privacy"), ("terms", "Terms"), ("contact", "Contact"), ("guides", "Guides")))
    return f'<nav><h2>All PDF tools</h2><ul>{links}</ul></nav><footer><p>{foot}</p></footer>'


def render_home() -> HTMLResponse:
    s = settings.SITE_NAME
    groups = []
    for cid, cname in [(c["id"], c["name"]) for c in CATEGORIES]:
        items = "".join(f'<li><a href="/{TOOL_CONTENT[t.id].slug}">{escape(t.name)}</a>: {escape(t.description)}</li>'
                        for t in TOOLS.values() if t.category == cid and t.id in TOOL_CONTENT)
        if items:
            groups.append(f"<h2>{escape(cname)}</h2><ul>{items}</ul>")
    body = (f"<header><h1>{escape(s)}: {escape(settings.SITE_TAGLINE)}</h1><p>Merge, split, compress, convert, sign, redact and OCR "
            f"PDFs for free. No sign-up, no watermarks, files never leave your device.</p></header>{''.join(groups)}"
            f'<footer><p><a href="/about">About</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · '
            f'<a href="/contact">Contact</a> · <a href="/guides">Guides</a></p></footer>')
    ld = [{"@context": "https://schema.org", "@type": "WebSite", "name": s, "url": _url("/")},
          {"@context": "https://schema.org", "@type": "Organization", "name": s, "url": _url("/")}]
    return _render(f"{s}: {settings.SITE_TAGLINE}",
                   "Free online PDF tools: merge, split, compress, convert to Word and Excel, sign, redact, OCR (including Tamil) "
                   "and more. No sign-up, no watermarks, private and fast.", "/", body, ld)


def render_tool(tool_id: str) -> HTMLResponse:
    t, c = TOOLS[tool_id], TOOL_CONTENT[tool_id]
    faqs = c.faqs + common_faqs(tool_id)
    steps = "".join(f"<li>{escape(x)}</li>" for x in c.steps)
    faq_html = "".join(f"<h3>{escape(q)}</h3><p>{escape(a)}</p>" for q, a in faqs)
    body = (f"<main><h1>{escape(c.title)}</h1><p>{escape(c.intro)}</p><h2>How to use {escape(t.name)}</h2><ol>{steps}</ol>"
            f"<h2>Frequently asked questions</h2>{faq_html}</main>{_nav()}")
    ld = [{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": f"{t.name} - {settings.SITE_NAME}",
           "applicationCategory": "UtilitiesApplication", "operatingSystem": "Any (web browser)", "url": _url(f"/{c.slug}"),
           "description": c.description, "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}},
          {"@context": "https://schema.org", "@type": "HowTo", "name": f"How to use {t.name}",
           "step": [{"@type": "HowToStep", "position": i + 1, "text": x} for i, x in enumerate(c.steps)]},
          {"@context": "https://schema.org", "@type": "FAQPage",
           "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faqs]},
          _breadcrumb(("Home", "/"), (t.name, f"/{c.slug}"))]
    return _render(c.title, c.description, f"/{c.slug}", body, ld)


def render_page(p, path: str) -> HTMLResponse:
    ld = [_breadcrumb(("Home", "/"), (p.title, path))]
    if p.kind == "guide":
        ld.append({"@context": "https://schema.org", "@type": "Article", "headline": p.title, "description": p.description,
                   "datePublished": "2026-12-08", "author": {"@type": "Organization", "name": settings.SITE_NAME},
                   "mainEntityOfPage": _url(path)})
    return _render(p.title, p.description, path, f"<main><article><h1>{escape(p.title)}</h1>{p.html}</article></main>{_nav()}", ld)


def render_guides() -> HTMLResponse:
    items = "".join(f'<li><a href="/guides/{g.slug}">{escape(g.title)}</a>: {escape(g.description)}</li>' for g in guides().values())
    return _render("PDF guides and tips", f"Practical guides for working with PDFs from the {settings.SITE_NAME} team.", "/guides",
                   f"<main><h1>PDF guides and tips</h1><ul>{items}</ul></main>{_nav()}", [_breadcrumb(("Home", "/"), ("Guides", "/guides"))])


def render_404() -> HTMLResponse:
    return _render("Page not found", "The page you were looking for doesn't exist.", "/404",
                   f'<main><h1>Page not found</h1><p><a href="/">Go to all PDF tools</a></p></main>{_nav()}', status=404, noindex=True)


# ----------------------------------------------------------------------------- crawler files


@router.get("/robots.txt", response_class=PlainTextResponse)
def robots():
    return f"User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: {_url('/sitemap.xml')}\n"


@router.get("/ads.txt", response_class=PlainTextResponse)
def ads_txt():
    if not settings.ADSENSE_CLIENT:
        raise HTTPException(404)
    pub = settings.ADSENSE_CLIENT.removeprefix("ca-")
    return f"google.com, {pub}, DIRECT, f08c47fec0942fa0\n"


@router.get("/sitemap.xml")
def sitemap():
    paths = ["/"] + [f"/{TOOL_CONTENT[t].slug}" for t in TOOLS if t in TOOL_CONTENT]
    paths += ["/guides"] + [f"/guides/{g}" for g in guides()] + [f"/{p}" for p in all_pages()]
    urls = "".join(f"<url><loc>{escape(_url(p))}</loc></url>" for p in paths)
    xml = f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n'
    return Response(xml, media_type="application/xml")


# ----------------------------------------------------------------------------- page routes (registered last)


def mount(app, dist: Path):
    """Serve the built frontend with real URLs. Call after every other route is registered."""
    global DIST
    DIST = dist
    from fastapi.staticfiles import StaticFiles
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def site(full_path: str):
        path = full_path.strip("/")
        if path.startswith("api/") or path == "api":
            raise HTTPException(404, "Not found")
        if path == "":
            return render_home()
        if path in SLUG_TO_TOOL and SLUG_TO_TOOL[path] in TOOLS:
            return render_tool(SLUG_TO_TOOL[path])
        pages = all_pages()
        if path in pages:
            return render_page(pages[path], f"/{path}")
        if path == "guides":
            return render_guides()
        if path.startswith("guides/") and path[7:] in guides():
            return render_page(guides()[path[7:]], f"/{path}")
        # top-level static files from the build (favicon etc.), resolved safely inside dist/
        # (static-export files are for static hosting only; the server answers /api/* live)
        if "/" not in path and path not in ("index.html", "site-data.json", "_headers"):
            f = (dist / path).resolve()
            if f.is_file() and f.parent == dist.resolve():
                return FileResponse(f)
        return render_404()
