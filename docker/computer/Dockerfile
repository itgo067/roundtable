# ============================================================================
# Roundtable computer service (docs/computer.md): a small Node daemon that
# creates, sleeps, wakes and deletes per-user computers on THIS host through
# the Docker Engine API. Only this container gets the Docker socket; the
# computers it creates never see it.
#
# Build context: docker/ (it reuses the browser service's egress proxy and
# net-guard rules from docker/browser), so the layout under /opt mirrors it.
# No npm dependencies.
# ============================================================================
FROM node:24.22.2-trixie-slim

WORKDIR /opt/computer
COPY browser/net-guard.mjs browser/egress-proxy.mjs /opt/browser/
COPY computer/package.json computer/config.mjs computer/docker-api.mjs computer/grant.mjs \
     computer/tar.mjs computer/computers.mjs computer/server.mjs ./

# Non-root; access to the socket comes from the group added in compose
# (group_add: the socket's gid on the host).
USER node
ENV NODE_ENV=production \
    COMPUTER_PORT=3000

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=10s \
  CMD node -e "require('http').get('http://127.0.0.1:3000/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

EXPOSE 3000
CMD ["node", "server.mjs"]
