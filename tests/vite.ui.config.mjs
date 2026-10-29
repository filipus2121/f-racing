import { defineConfig } from 'vite';

/** Bundles the whole UI module graph so it can be mounted under jsdom. */
export default defineConfig({
  root: new URL('..', import.meta.url).pathname,
  build: {
    lib: { entry: 'src/ui/app.ts', formats: ['cjs'], fileName: () => 'app.cjs' },
    outDir: 'tests/.out/ui',
    emptyOutDir: true,
    minify: false,
    target: 'es2022',
    codeSplitting: false,
  },
  logLevel: 'error',
});
