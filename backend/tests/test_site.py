"""Website: real URLs, SEO tags, sitemap/robots/ads.txt, content for every tool, security headers and rate limits."""
import json
import re

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.requests import Request

from app import limits, settings, site
from app.content import SLUG_TO_TOOL, TOOL_CONTENT
from app.core import TOOLS
from app.main import DIST, app
from app.pages import all_pages, guides

client = TestClient(app)
needs_dist = pytest.mark.skipif(not (DIST / "index.html").exists(), reason="frontend not built (run: npm run build)")


def test_every_tool_has_content_and_unique_slug():
    assert set(TOOL_CONTENT) == set(TOOLS)
    slugs = [c.slug for c in TOOL_CONTENT.values()]
    assert len(slugs) == len(set(slugs))
    reserved = set(all_pages()) | {"guides", "api", "assets", "sitemap.xml", "robots.txt", "ads.txt"}
    assert not reserved & set(slugs)
    for c in TOOL_CONTENT.values():
        assert re.fullmatch(r"[a-z0-9-]+", c.slug)
        assert 50 <= len(c.description) <= 170, c.slug
        assert c.intro and len(c.steps) >= 2


def test_api_tools_include_seo():
    tools = client.get("/api/tools").json()["tools"]
    t = next(t for t in tools if t["id"] == "compress")
    assert t["slug"] == "compress-pdf" and t["steps"] and any("safe" in f["q"].lower() for f in t["faqs"])


def test_api_pages():
    d = client.get("/api/pages").json()
    assert {p["slug"] for p in d["pages"]} == {"about", "privacy", "terms", "contact"}
    assert len(d["guides"]) >= 3 and all(len(g["html"]) > 1500 for g in d["guides"])


@needs_dist
@pytest.mark.parametrize("path", ["/", "/merge-pdf", "/ocr-pdf", "/privacy", "/terms", "/about", "/contact", "/guides",
                                  "/guides/reduce-pdf-size-for-online-forms"])
def test_pages_render_with_seo(path):
    r = client.get(path)
    assert r.status_code == 200
    html = r.text
    assert f'<link rel="canonical" href="https://pdf.example.test{path}"' in html
    assert re.search(r'<meta name="description" content="[^"]{40,}"', html)
    assert html.count("<title>") == 1
    assert '<div id="root"><div class="ssr">' in html and "<h1>" in html
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S):
        json.loads(block)  # valid JSON-LD
    assert "adsbygoogle" not in html  # no ads until configured


@needs_dist
def test_tool_page_has_faq_schema():
    html = client.get("/split-pdf").text
    assert '"FAQPage"' in html and '"HowTo"' in html and "Split PDF" in html


@needs_dist
@pytest.mark.parametrize("path", ["/does-not-exist", "/guides/nope", "/../backend/app/main.py", "/..%2f..%2fbackend%2fapp%2fsettings.py", "/index.html"])
def test_unknown_and_traversal_paths_404(path):
    r = client.get(path)
    assert r.status_code == 404
    assert "SITE_NAME" not in r.text and "import" not in r.text


def test_api_unknown_is_json_404():
    r = client.get("/api/nope")
    assert r.status_code == 404 and r.headers["content-type"].startswith("application/json")


def test_robots_and_sitemap():
    assert "Sitemap: https://pdf.example.test/sitemap.xml" in client.get("/robots.txt").text
    xml = client.get("/sitemap.xml").text
    locs = re.findall(r"<loc>(.*?)</loc>", xml)
    assert "https://pdf.example.test/compress-pdf" in locs and "https://pdf.example.test/privacy" in locs
    assert len(locs) == 1 + len(TOOL_CONTENT) + 1 + len(guides()) + len(all_pages())


def test_ads_txt(monkeypatch):
    assert client.get("/ads.txt").status_code == 404  # not configured
    monkeypatch.setattr(settings, "ADSENSE_CLIENT", "ca-pub-1234567890123456")
    assert client.get("/ads.txt").text.strip() == "google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0"


@needs_dist
def test_adsense_script_when_configured(monkeypatch):
    monkeypatch.setattr(settings, "ADSENSE_CLIENT", "ca-pub-1234567890123456")
    html = client.get("/").text
    assert "adsbygoogle.js?client=ca-pub-1234567890123456" in html
    assert '<meta name="google-adsense-account" content="ca-pub-1234567890123456"' in html


def test_security_headers():
    r = client.get("/api/health")
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["x-robots-tag"] == "noindex"


def test_config_endpoint():
    c = client.get("/api/config").json()
    assert c["site_url"] == "https://pdf.example.test" and "adsense_slots" in c


def _req(ip="1.2.3.4", headers=None):
    hdrs = [(k.encode(), v.encode()) for k, v in (headers or {}).items()]
    return Request({"type": "http", "headers": hdrs, "client": (ip, 1234), "method": "GET", "path": "/"})


def test_rate_limit(monkeypatch):
    monkeypatch.setattr(settings, "RATE_WINDOW", 60)
    for _ in range(3):
        limits.check(_req("9.9.9.9"), "t-bucket", 3)
    with pytest.raises(HTTPException) as e:
        limits.check(_req("9.9.9.9"), "t-bucket", 3)
    assert e.value.status_code == 429 and "wait" in e.value.detail
    limits.check(_req("8.8.8.8"), "t-bucket", 3)  # other visitors unaffected


def test_proxy_ip_only_when_trusted(monkeypatch):
    r = _req("10.0.0.1", {"cf-connecting-ip": "5.6.7.8"})
    monkeypatch.setattr(settings, "TRUST_PROXY", False)
    assert limits.client_ip(r) == "10.0.0.1"
    monkeypatch.setattr(settings, "TRUST_PROXY", True)
    assert limits.client_ip(r) == "5.6.7.8"


def test_slug_map_points_to_real_tools():
    assert all(t in TOOLS for t in SLUG_TO_TOOL.values())
    assert site.tool_seo("merge")["slug"] == "merge-pdf"
