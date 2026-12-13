# ============================================================================
# Roundtable document converter: headless LibreOffice behind a tiny HTTP
# wrapper (server.py, stdlib only). Internal service: the API reaches it at
# CONVERTER_URL over an internal-only compose network; it has no host port and
# no internet egress. See docs/deliverables.md.
#
# LibreOffice is MPL-2.0 and runs as a separate process (not linked into the
# AGPL code). Macros are disabled in the profile baked below.
# ============================================================================
FROM debian:trixie-20261020-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
     python3 fonts-dejavu-core fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea \
     curl \
  && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 10001 converter
COPY server.py /opt/converter/server.py
COPY registrymodifications.xcu /opt/converter/registrymodifications.xcu

USER converter
WORKDIR /home/converter
ENV CONVERTER_PORT=3000

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=20s \
  CMD curl --silent --fail http://127.0.0.1:3000/health || exit 1

EXPOSE 3000
CMD ["python3", "/opt/converter/server.py"]
