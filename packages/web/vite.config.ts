import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

const target = process.env.API_URL || 'http://localhost:3000';
export default defineConfig({
  plugins: [react()],
  // Practice mode runs the same table code as the server, in the browser.
  resolve: { alias: { '@cc/engine': resolve(__dirname, '../engine/src/index.ts') } },
  server: {
    port: 5173,
    proxy: { '/api': target, '/socket.io': { target, ws: true } },
  },
  base: process.env.WEB_BASE || '/',
  build: { outDir: process.env.WEB_OUT || 'dist', sourcemap: false },
});
