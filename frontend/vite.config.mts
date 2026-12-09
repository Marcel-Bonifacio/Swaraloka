import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static single-page app loaded by Tauri from `frontendDist: ../out`.
// History routing: Tauri serves index.html for unknown paths, Vite dev does the same.
export default defineConfig({
  base: '/',
  plugins: [react()],
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
    // Keep one copy of React.
    dedupe: ['react', 'react-dom'],
  },
  server: {
    port: 3118,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    outDir: 'out',
    emptyOutDir: true,
    target: ['es2021', 'chrome105', 'safari15'],
    sourcemap: false,
    // Fonts must be files (CSP default-src 'self' has no data: for fonts); small images may inline.
    assetsInlineLimit: (file: string) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
});
