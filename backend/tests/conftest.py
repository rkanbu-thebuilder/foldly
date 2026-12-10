"""Test settings: generous rate limits so the full suite (many uploads/runs from one client) isn't throttled."""
import os

os.environ.setdefault("FOLDLY_RATE_UPLOADS", "100000")
os.environ.setdefault("FOLDLY_RATE_RUNS", "100000")
os.environ.setdefault("SITE_URL", "https://pdf.example.test")
