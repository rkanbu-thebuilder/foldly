"""Site-wide settings, all from environment variables so the same code runs locally and in production."""
import os


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


SITE_NAME = os.environ.get("SITE_NAME", "Foldly")
SITE_URL = os.environ.get("SITE_URL", "http://localhost:8000").rstrip("/")
SITE_TAGLINE = os.environ.get("SITE_TAGLINE", "Free online PDF tools that just work")
CONTACT_EMAIL = os.environ.get("SITE_CONTACT_EMAIL", "")
SOURCE_URL = os.environ.get("SITE_SOURCE_URL", "")  # public repo link (required by the AGPL licence when hosted publicly)
OPERATOR = os.environ.get("SITE_OPERATOR", "")  # your name or company, shown in Terms/Privacy
COUNTRY = os.environ.get("SITE_COUNTRY", "India")

# Google AdSense: ADSENSE_CLIENT="ca-pub-1234567890123456"; slot ids are optional (without them Auto ads is used)
ADSENSE_CLIENT = os.environ.get("ADSENSE_CLIENT", "").strip()
ADSENSE_SLOTS = {
    "tool": os.environ.get("ADSENSE_SLOT_TOOL", ""),  # below the tool workspace
    "result": os.environ.get("ADSENSE_SLOT_RESULT", ""),  # below the result card, far from the download button
    "content": os.environ.get("ADSENSE_SLOT_CONTENT", ""),  # inside guides / articles
}
GA_ID = os.environ.get("GA_MEASUREMENT_ID", "").strip()  # optional Google Analytics 4
GOOGLE_VERIFICATION = os.environ.get("GOOGLE_SITE_VERIFICATION", "").strip()  # Search Console "HTML tag" content value

# Limits (keep MAX_UPLOAD_MB <= 100 behind Cloudflare's free plan)
MAX_UPLOAD_MB = _int("FOLDLY_MAX_UPLOAD_MB", 100)
MAX_PAGES = _int("FOLDLY_MAX_PAGES", 1500)
MAX_OCR_PAGES = _int("FOLDLY_MAX_OCR_PAGES", 150)
JOB_TIMEOUT = _int("FOLDLY_JOB_TIMEOUT", 600)  # seconds
RATE_UPLOADS = _int("FOLDLY_RATE_UPLOADS", 60)  # per visitor per window
RATE_RUNS = _int("FOLDLY_RATE_RUNS", 40)
RATE_WINDOW = _int("FOLDLY_RATE_WINDOW", 600)  # seconds
# Static hosting (Cloudflare Pages): every tool runs in the browser, so no API server is needed;
# leave empty to show them as "coming soon", or set e.g. https://api.example.com
API_URL = os.environ.get("FOLDLY_API_URL", "").rstrip("/")
TRUST_PROXY = os.environ.get("FOLDLY_TRUST_PROXY", "0") == "1"  # set to 1 behind Cloudflare/Caddy


def public_config() -> dict:
    return {
        "site_name": SITE_NAME, "site_url": SITE_URL, "tagline": SITE_TAGLINE, "contact_email": CONTACT_EMAIL,
        "source_url": SOURCE_URL, "adsense_client": ADSENSE_CLIENT, "adsense_slots": ADSENSE_SLOTS,
        "max_upload_mb": MAX_UPLOAD_MB, "max_pages": MAX_PAGES, "api_url": API_URL,
    }
