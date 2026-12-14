# ============================================================================
# Roundtable browser service: headless Chromium driven by Playwright for the
# agent's `browse` tool. Internal service: the API reaches it at
# BROWSER_SERVICE_URL over the `browser` compose network with a shared secret
# (BROWSER_SERVICE_TOKEN). It may reach the public internet, never internal
# addresses: every connection goes through the egress proxy in
# egress-proxy.mjs. See docs/browser-agent.md.
#
# The base image is Playwright's official one, pinned to the same version as
# the npm package (browsers and library must match).
# ============================================================================
FROM mcr.microsoft.com/playwright:v1.59.1-noble

WORKDIR /opt/browser
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --ignore-scripts \
  && npm cache clean --force
COPY net-guard.mjs egress-proxy.mjs page-scripts.mjs server.mjs ./

# Non-root user shipped by the image.
USER pwuser
ENV NODE_ENV=production \
    BROWSER_PORT=3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=20s \
  CMD node -e "require('http').get('http://127.0.0.1:3000/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

EXPOSE 3000
CMD ["node", "server.mjs"]
