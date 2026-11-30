import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultWebPlatformPolicy } from '../src/core/types.ts';
import { rankDocuments } from '../src/core/search.ts';
import { ProjectFiles } from '../src/server/artifacts.ts';
import { ResourceStore } from '../src/server/resources.ts';
import { WebGuidanceProvider } from '../src/server/web-guidance.ts';

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  delete process.env.RUNMELD_WEB_GUIDANCE_ROOT;
  delete process.env.RUNMELD_WEB_GUIDANCE_COMMAND;
});

describe('local context retrieval', () => {
  it('ranks project documents with BM25 and supports Chinese tokens', () => {
    const results = rankDocuments([
      { path: 'docs/dialog.md', content: '# 弹窗\n使用 Popover API 管理弹窗。' },
      { path: 'docs/forms.md', content: '# 表单\n字段校验和提交。' },
    ], '弹窗 Popover', 2);
    expect(results[0]).toMatchObject({ path: 'docs/dialog.md' });
    expect(results[0]?.excerpt).toContain('Popover');
  });

  it('loads project policy and selects relevant Markdown context on demand', () => {
    const root = mkdtempSync(join(tmpdir(), 'runmeld-context-test-'));
    temporaryRoots.push(root);
    const projectRoot = join(root, 'projects', 'site');
    mkdirSync(join(projectRoot, 'docs'), { recursive: true });
    writeFileSync(join(projectRoot, 'AGENTS.md'), '# Project rules\n');
    writeFileSync(join(projectRoot, 'docs', 'browser.md'), '# Browser\nUse stable Baseline features for the page.\n');
    writeFileSync(join(projectRoot, 'docs', 'billing.md'), '# Billing\nInvoice reconciliation rules.\n');
    const files = new ProjectFiles(root);
    const project = files.bindProject('site');
    expect(project.webPlatformPolicy).toEqual(defaultWebPlatformPolicy());
    const resolved = files.resolveWorkspace({ project, goal: 'Build a browser page', request: 'Build a browser page' } as never, {
      id: 'page', objective: 'Create a browser page with stable Baseline APIs', dependencies: [], acceptance: [{ id: 'check', description: 'The page opens' }], requiredCapabilities: ['code'], interventionPolicy: 'automatic', maxAttempts: 1,
    });
    expect(resolved.documents.map(({ path, selection }) => [path, selection])).toEqual(expect.arrayContaining([
      ['AGENTS.md', 'directory'], ['docs/browser.md', 'search'],
    ]));
    expect(files.searchProjectContext(project, 'Baseline browser')[0]?.path).toBe('docs/browser.md');
    files.saveProjectPolicy('site', { baseline: 'newly', browsers: ['chrome'], allowOriginTrials: false, allowVolatileFeatures: false });
    expect(files.projectPolicy('site').baseline).toBe('newly');
  });
});

describe('web guidance provider', () => {
  it('retrieves local guides only when a provider root is configured', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runmeld-guidance-test-'));
    temporaryRoots.push(root);
    const guideRoot = join(root, 'guides', 'css', 'popover');
    mkdirSync(guideRoot, { recursive: true });
    writeFileSync(join(guideRoot, 'guide.md'), [
      '---', 'name: popover', 'features: [popover]', '---', '', '# Popover', '', 'Use the Popover API for light dismiss UI.',
    ].join('\n'));
    const data = join(root, 'data');
    mkdirSync(data, { recursive: true });
    const resources = new ResourceStore(join(data, 'resources.json'));
    process.env.RUNMELD_WEB_GUIDANCE_ROOT = root;
    const provider = new WebGuidanceProvider(resources);
    const documents = await provider.retrieveFor('popover dialog', defaultWebPlatformPolicy());
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({ id: 'popover', source: 'modern-web-guidance', featureIds: ['popover'] });
    expect(readFileSync(join(guideRoot, 'guide.md'), 'utf8')).toContain('Popover API');
    resources.close();
  });
});
