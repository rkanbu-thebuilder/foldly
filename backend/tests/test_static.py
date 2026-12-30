"""Static export for free hosting (Cloudflare Pages) and the browser/server tool split."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from app.content import BROWSER_TOOLS, ISOLATED_PAGES, common_faqs
from app.core import TOOLS
from app.main import app

ROOT = Path(__file__).resolve().parents[2]


def test_browser_tool_list_matches_frontend_engine():
    meta = (ROOT / "frontend" / "src" / "engine" / "meta.ts").read_text(encoding="utf-8")
    block = re.search(r"BROWSER_TOOL_IDS = new Set\(\[(.*?)\]\)", meta, re.S).group(1)
    assert set(re.findall(r'"([a-z-]+)"', block)) == BROWSER_TOOLS
    assert BROWSER_TOOLS <= set(TOOLS)
    assert set(TOOLS) == BROWSER_TOOLS  # no tool needs a server



def test_safety_faq_matches_where_the_tool_runs():
    assert "never uploaded" in common_faqs("compress")[1][1]
    assert "never uploaded" in common_faqs("word-to-pdf")[1][1]


def test_export_writes_a_complete_static_site(tmp_path):
    (tmp_path / "index.html").write_text(
        "<!doctype html><html><head><title>Foldly</title></head><body><div id=\"root\"></div></body></html>", encoding="utf-8")
    env = {**os.environ, "FOLDLY_DIST": str(tmp_path), "SITE_URL": "https://pdf.example.test",
           "FOLDLY_API_URL": "https://api.example.test", "ADSENSE_CLIENT": "ca-pub-1234567890123456"}
    out = subprocess.run([sys.executable, str(ROOT / "backend" / "export_static.py")], env=env, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    for f in ["compress-pdf.html", "pdf-to-word.html", "privacy.html", "guides.html", "404.html", "robots.txt", "sitemap.xml",
              "ads.txt", "_headers", "site-data.json"]:
        assert (tmp_path / f).is_file(), f
    assert len(list((tmp_path / "guides").glob("*.html"))) >= 3
    page = (tmp_path / "compress-pdf.html").read_text(encoding="utf-8")
    assert '<link rel="canonical" href="https://pdf.example.test/compress-pdf"' in page
    assert 'id="root"' in page
    headers = (tmp_path / "_headers").read_text()
    assert "/word-to-pdf\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp" in headers
    data = json.loads((tmp_path / "site-data.json").read_text(encoding="utf-8"))
    assert data["config"]["api_url"] == "https://api.example.test"
    assert {t["id"] for t in data["tools"]} == set(TOOLS)
    assert data["pages"] and data["guides"]
    assert "pub-1234567890123456" in (tmp_path / "ads.txt").read_text()
    assert "https://pdf.example.test/merge-pdf" in (tmp_path / "sitemap.xml").read_text()


def test_office_converter_pages_are_isolated(tmp_path):
    # LibreOffice needs shared memory: without these headers Office -> PDF cannot start
    router = (ROOT / "frontend" / "src" / "router.ts").read_text(encoding="utf-8")
    assert "(word|excel|powerpoint)-to-pdf" in router
    client = TestClient(app)
    for slug in ISOLATED_PAGES:
        assert client.get(f"/{slug}").headers["cross-origin-embedder-policy"] == "require-corp"
    assert "cross-origin-embedder-policy" not in client.get("/compress-pdf").headers


def test_server_does_not_serve_static_export_files():
    client = TestClient(app)
    assert client.get("/site-data.json").status_code == 404
    assert client.get("/_headers").status_code == 404
