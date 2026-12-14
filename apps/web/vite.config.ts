import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import preload from 'vite-plugin-preload';

export default defineConfig({
  plugins: [
    react(),
    // Preload critical JS chunks so the browser fetches and parses them in
    // parallel with the entry module. Exclude lazy route chunks (auth pages,
    // settings/admin, charts) — those are needed only on navigation.
    preload({
      includeJs: true,
      includeCss: false,
      shouldPreload: (chunk) => {
        if (chunk.type !== 'chunk') return false;
        const name = chunk.fileName;
        // Exclude lazy route chunks and lazy-rendered chat message/markdown
        // chunks so the welcome screen doesn't pay for code it won't use.
        return !/LoginPage|RegisterPage|AdminPage|SettingsPage|PieChart|ChatMessageItem|Exchanges|markdown/.test(
          name
        );
      },
    }),
  ],
  // Read .env from the monorepo root so there's a single env file. Only VITE_*
  // vars are exposed to the client bundle; everything else stays server-side.
  envDir: '../../',
  server: {
    port: Number(process.env.WEB_DEV_PORT ?? 3000),
    proxy: {
      '/api': {
        // QA runs a second API next to the docker stack (scripts/qa/README).
        target: process.env.API_PROXY_TARGET ?? 'http://localhost:4000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  build: {
    // Manual vendor splitting to keep the initial chat bundle small.
    // Lazy-loaded route chunks (settings, auth) and the markdown vendor
    // (react-markdown + react-syntax-highlighter, used by every chat message)
    // are split out so the browser can cache them independently and so a
    // user who never visits Settings or never signs in doesn't pay for
    // recharts (~150KB) or @react-oauth/google (~80KB).
    // See openspec/ROADMAP.md / RISKS.md T3 for context.
    //
    // The markdown chunk is ~777KB raw / ~270KB gzip — that's the full
    // react-syntax-highlighter + its language definitions. Every chat
    // message needs it, so it ships with the first render of any
    // conversation. The previous design packed it into a 1.49MB single
    // chunk; now it's at least cacheable across routes. To shrink further
    // we'd need to swap react-syntax-highlighter for shiki/highlight.js
    // with lazy language registration (backlog item, see RISKS.md T3).
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          markdown: ['react-markdown', 'remark-gfm', 'react-syntax-highlighter'],
        },
      },
    },
  },
});
