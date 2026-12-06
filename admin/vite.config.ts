import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

// Render serves the same build under /admin/. Vercel serves it at the root and
// sets VITE_BASE_PATH=/ in the project environment.
const configuredBase = process.env.VITE_BASE_PATH || '/admin/';
const base = configuredBase.endsWith('/') ? configuredBase : `${configuredBase}/`;

export default defineConfig({
  base,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/lb': {
        target: 'http://127.0.0.1:10000',
        changeOrigin: false
      },
      '/healthz': {
        target: 'http://127.0.0.1:10000',
        changeOrigin: false
      },
      '/readyz': {
        target: 'http://127.0.0.1:10000',
        changeOrigin: false
      }
    }
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200
  }
});

