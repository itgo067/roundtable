# ============================================================================
# The image of every user computer (docs/computer.md, «Image»): a minimal
# Debian with Node, Python, git and a headless Chromium (the software
# factory's preview captures, docs/imagine.md «Fábrica: runtime»), a non-root
# user `dev` (uid 1000) and nothing else. Pinned base. The root filesystem
# runs read-only; /home is the user's volume and /tmp a tmpfs. Outbound traffic goes through the user's
# egress proxy (HTTP(S)_PROXY is set by the service).
# ============================================================================
FROM node:24.22.2-trixie-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     python3 python3-venv python3-pip git ca-certificates curl procps less nano \
     chromium fonts-liberation fonts-noto-color-emoji \
  && rm -rf /var/lib/apt/lists/* \
  # The image's uid 1000 becomes `dev`, home /home/dev.
  && usermod -l dev -d /home/dev -m node \
  && groupmod -n dev node \
  # Login shells (the service runs commands with `bash -lc`) read
  # /etc/profile.d; interactive ones read /etc/bash.bashrc. Installs go to $HOME.
  && printf '%s\n' \
     'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"' \
     'export NPM_CONFIG_PREFIX="$HOME/.npm-global"' \
     'export NPM_CONFIG_UPDATE_NOTIFIER=false' \
     'export PIP_USER=1 PIP_BREAK_SYSTEM_PACKAGES=1' \
     > /etc/profile.d/roundtable.sh \
  && echo '. /etc/profile.d/roundtable.sh' >> /etc/bash.bashrc \
  && chown -R dev:dev /home/dev

USER dev
WORKDIR /home/dev
CMD ["sleep", "infinity"]
