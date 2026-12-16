# Pinned by digest for reproducible builds; Dependabot (.github/dependabot.yml) proposes updates.
FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app

COPY requirements.txt ./
RUN pip install -r requirements.txt

RUN useradd --create-home --uid 1000 agent
COPY main.py ./
USER agent
# Model files the plugins need at runtime (Silero VAD), so the first meeting doesn't wait for them.
RUN python -m livekit.agents download-files

# The worker's health endpoint (port 8081 in production mode).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8081/')" || exit 1

CMD ["python", "main.py", "start"]
