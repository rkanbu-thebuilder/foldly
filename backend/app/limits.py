"""Per-visitor rate limiting (in memory, sliding window). Good for a single server; use Redis if you scale out."""
import threading
import time
from collections import defaultdict, deque

from fastapi import HTTPException, Request

from . import settings

_hits: dict[tuple[str, str], deque] = defaultdict(deque)
_lock = threading.Lock()


def client_ip(request: Request) -> str:
    if settings.TRUST_PROXY:
        for h in ("cf-connecting-ip", "x-real-ip"):
            if request.headers.get(h):
                return request.headers[h].strip()
        xff = request.headers.get("x-forwarded-for")
        if xff:
            return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def check(request: Request, bucket: str, limit: int) -> None:
    if limit <= 0:
        return
    key = (bucket, client_ip(request))
    now = time.time()
    with _lock:
        q = _hits[key]
        while q and q[0] < now - settings.RATE_WINDOW:
            q.popleft()
        if len(q) >= limit:
            wait = int(q[0] + settings.RATE_WINDOW - now) + 1
            when = f"{wait} seconds" if wait < 60 else f"about {-(-wait // 60)} minutes"
            raise HTTPException(429, f"You're going a bit fast. Please wait {when} and try again.")
        q.append(now)
        if len(_hits) > 50000:  # keep memory bounded
            for k in [k for k, v in _hits.items() if not v or v[-1] < now - settings.RATE_WINDOW][:10000]:
                _hits.pop(k, None)
