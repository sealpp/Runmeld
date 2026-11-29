import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { SqliteStore } from '../store/sqlite.ts';
import { createDashboardApi } from './api.ts';
import { ProjectFiles } from './artifacts.ts';
import { SettingsStore } from './settings.ts';
import { ResourceStore } from './resources.ts';

export function openLocalDashboard(stateDir = fileURLToPath(new URL('../../data/', import.meta.url))) {
  mkdirSync(stateDir, { recursive: true });
  const store = new SqliteStore(join(stateDir, 'state.db'));
  const settings = new SettingsStore(join(stateDir, 'settings.json'));
  const resources = new ResourceStore(join(stateDir, 'resources.json'));
  const { api, close } = createDashboardApi(store, settings, new ProjectFiles(stateDir), resources);
  const app = new Hono().route('/api', api);
  app.all('/api/*', (context) => context.json({ error: '接口不存在。' }, 404));

  return {
    app,
    async close() {
      await close();
      store.close();
      resources.close();
    },
  };
}
