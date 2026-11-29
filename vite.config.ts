import { fileURLToPath } from 'node:url';
import { getRequestListener } from '@hono/node-server';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

function localApi(): Plugin {
  return {
    name: 'runmeld-local-api',
    async configureServer(server) {
      const { openLocalDashboard } = await import('./src/server/local.ts');
      const { app, close } = openLocalDashboard();
      const listen = getRequestListener(app.fetch, { overrideGlobalObjects: false });
      server.middlewares.use((request, response, next) => {
        if (request.url?.startsWith('/api/')) void listen(request, response);
        else next();
      });
      server.httpServer?.once('close', () => { void close(); });
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('./web/', import.meta.url)),
  plugins: [react(), tailwind(), localApi()],
  server: {
    host: '127.0.0.1',
    port: 4181,
    strictPort: true,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/me_Runmeld/**', '**/refs/**', '**/.runmeld/**', '**/data/**'],
    },
  },
  envPrefix: 'RUNMELD_PUBLIC_',
  build: { outDir: '../dist', emptyOutDir: true },
});
