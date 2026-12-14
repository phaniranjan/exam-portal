# Standalone Python 3.12 PDF ingestion worker container (ADR-006 / ADR-007)
FROM python:3.12-slim-bookworm AS base
ARG GIT_COMMIT_SHA=unknown
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    GIT_COMMIT_SHA=${GIT_COMMIT_SHA} \
    INGESTION_HEALTH_PORT=8081

RUN apt-get update && apt-get install -y --no-install-recommends \
    poppler-utils \
    libpq5 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY ingestion/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
  && pip install --no-cache-dir -r requirements.txt

COPY ingestion/worker ./worker

RUN groupadd --system --gid 1001 worker \
  && useradd --system --uid 1001 --gid worker worker \
  && chown -R worker:worker /app

USER worker
EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request, os, sys; port = os.environ.get('PORT') or os.environ.get('INGESTION_HEALTH_PORT') or '8081'; r = urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=3); sys.exit(0 if r.status == 200 else 1)"

CMD ["python", "-m", "worker"]
