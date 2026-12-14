# ============================================================================
# Roundtable LaTeX compiler: TeX Live (Debian packages) behind a tiny HTTP
# wrapper (server.py, Python stdlib only). Internal service: the API reaches
# it at LATEX_URL over an internal-only compose network; no host port, no
# internet egress. Shell escape is disabled (-no-shell-escape, shell_escape=f)
# and file access is paranoid (openin_any=p, openout_any=p): a document can
# only read/write inside its own temporary project folder.
#
# TeX Live is a collection of free licenses (LPPL, GPL, OFL...); it runs as a
# separate process and is not linked into the AGPL code. See docs/deliverables.md.
# ============================================================================
FROM debian:trixie-20261020-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     texlive-latex-base texlive-latex-recommended texlive-latex-extra \
     texlive-fonts-recommended texlive-lang-spanish texlive-lang-english \
     texlive-bibtex-extra texlive-science texlive-plain-generic biber latexmk lmodern \
     python3 curl \
  && rm -rf /var/lib/apt/lists/* /usr/share/doc/*

RUN useradd --create-home --uid 10001 latex
COPY server.py /opt/latex/server.py

ENV openin_any=p openout_any=p shell_escape=f max_print_line=1000 LATEX_PORT=3000
USER latex
WORKDIR /home/latex

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=10s \
  CMD curl --silent --fail http://127.0.0.1:3000/health || exit 1

EXPOSE 3000
CMD ["python3", "/opt/latex/server.py"]
