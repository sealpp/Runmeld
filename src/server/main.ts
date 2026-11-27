import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { openLocalDashboard } from './local.ts';

const host = '127.0.0.1';
const port = Number(process.env.RUNMELD_PORT ?? 4173);
const root = fileURLToPath(new URL('../../dist/', import.meta.url));
if (!existsSync(new URL('../../dist/index.html', import.meta.url))) {
  throw new Error('Build the dashboard with pnpm build before starting it.');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid RUNMELD_PORT.');

const { app, close } = openLocalDashboard();
app.get('/assets/*', serveStatic({ root }));
app.get('/assets/*', (context) => context.notFound());
app.get('*', serveStatic({ root, path: 'index.html' }));

const server = serve({ fetch: app.fetch, hostname: host, port, overrideGlobalObjects: false }, () => {
  console.log(`Runmeld is available at http://${host}:${port}`);
});
server.once('close', () => { void close(); });
