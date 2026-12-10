# Foldly production image: React build + FastAPI + LibreOffice + Tesseract (English + Tamil)
# Build:  docker build -t foldly .
# Run:    docker run -p 8000:8000 --env-file .env foldly

# ---------- 1. build the frontend
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------- 2. runtime
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    FOLDLY_STORAGE=/tmp/foldly HOME=/home/foldly

# Office converters, OCR engine + languages, and fonts that cover Tamil and other Indian scripts.
RUN apt-get update && apt-get install -y --no-install-recommends \
        libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
        tesseract-ocr tesseract-ocr-eng tesseract-ocr-tam \
        fonts-noto-core fonts-dejavu-core fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea \
        libgl1 libglib2.0-0 curl ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*

# Higher-accuracy "best" OCR models for English and Tamil (replaces the packaged fast models)
ARG TESSDATA_BEST=1
RUN if [ "$TESSDATA_BEST" = "1" ]; then \
      d=$(dirname $(find /usr/share/tesseract-ocr -name eng.traineddata | head -1)) && \
      for l in eng tam; do curl -fsSL -o "$d/$l.traineddata" "https://github.com/tesseract-ocr/tessdata_best/raw/main/$l.traineddata"; done; \
    fi

WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install -r backend/requirements.txt
COPY backend/ backend/
COPY --from=web /web/dist frontend/dist

RUN useradd --create-home --uid 10001 foldly && mkdir -p /tmp/foldly && chown -R foldly /tmp/foldly
USER foldly

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS http://127.0.0.1:8000/api/health || exit 1
# One web process on purpose: uploads, passwords and rate limits live in its memory.
# Heavy work runs in a pool of worker processes inside it (FOLDLY_WORKERS, default = min(4, CPU cores)).
ENTRYPOINT ["tini", "--"]
CMD ["uvicorn", "app.main:app", "--app-dir", "backend", "--host", "0.0.0.0", "--port", "8000", \
     "--proxy-headers", "--forwarded-allow-ips", "*", "--timeout-keep-alive", "30"]
