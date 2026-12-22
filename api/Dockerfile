# Tiles API image. Built by docker-compose.yml; also usable on its own:
#   docker build -t tiles-api api/
FROM python:3.13-slim

# The base image's security updates (T5.08: the image scan fails on known vulnerabilities that have
# a fix). This needs the Debian mirrors; a cached layer keeps old packages, so rebuild with
# --pull --no-cache now and then.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# uv from PyPI (pinned) rather than a container registry. pip then goes: the app runs from uv's
# environment, and an unused pip is only something more to patch.
RUN pip install --no-cache-dir uv==0.13.7 && pip uninstall -y pip

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Dependencies first, so code changes don't reinstall them.
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --locked --no-dev --no-install-project

# The embedding model documents are searched with (T4.08): from huggingface.co, at one commit, each
# file checked against its SHA-256 (a wrong one fails the build). The running API never downloads
# anything. Before the code, so a code change doesn't fetch it again.
COPY src/tiles_api/embedding_files.py /tmp/embedding_files.py
RUN python /tmp/embedding_files.py --dir /app/embedding && rm /tmp/embedding_files.py

COPY src ./src
RUN uv sync --locked --no-dev

RUN useradd --system --uid 10001 tiles
USER tiles

ENV PATH="/app/.venv/bin:$PATH" \
    TILES_EMBEDDING_DIR=/app/embedding \
    HF_HUB_OFFLINE=1 \
    ORT_DISABLE_TELEMETRY=1 \
    TILES_HOST=0.0.0.0 \
    TILES_PORT=8000

EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=10 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)"

CMD ["tiles-api"]
