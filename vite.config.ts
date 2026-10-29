import { defineConfig } from 'vite';

// Bound to 0.0.0.0 so the sandbox preview proxy can reach the dev server,
// and allowedHosts is open because the preview is served from a dynamic host.
export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true,
  },
  build: { target: 'es2022' },
});
