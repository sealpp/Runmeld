import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { IdSchema } from '../core/types.ts';
import type { GuidanceDocument, WebPlatformPolicy } from '../core/types.ts';
import { rankDocuments } from '../core/search.ts';
import type { ManagedResource } from '../shared/resources.ts';
import type { ResourceStore } from './resources.ts';

interface GuideEntry extends GuidanceDocument {
  path: string;
}

interface CommandResult {
  stdout: string;
  stderr: string;
}

const DEFAULT_QUERY_HINT = 'web platform browser html css javascript accessibility';
const MAX_GUIDES = 3;
const MAX_COMMAND_OUTPUT = 1_000_000;
const WEB_QUERY = /\b(?:web|html|css|javascript|typescript|browser|dom|react|vue|svelte|accessibility|popover|baseline)\b|网页|网站|前端|浏览器|可访问性|弹窗/iu;

function parseJsonArray(output: string): unknown[] {
  const start = output.indexOf('[');
  const end = output.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try {
    const value = JSON.parse(output.slice(start, end + 1)) as unknown;
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function titleFromMarkdown(content: string, fallback: string): string {
  const frontmatter = content.match(/^---\s*\n([\s\S]*?)\n---/u)?.[1];
  const frontmatterTitle = frontmatter?.match(/^name:\s*["']?(.+?)["']?\s*$/mu)?.[1]?.trim();
  const heading = content.match(/^#\s+(.{1,240})$/mu)?.[1]?.trim();
  return frontmatterTitle || heading || fallback;
}

function descriptionFromMarkdown(content: string, title: string): string {
  const withoutFrontmatter = content.replace(/^---\s*\n[\s\S]*?\n---\s*/u, '');
  const paragraph = withoutFrontmatter.split(/\n\s*\n/u).map((part) => part.replace(/^#.*$/gmu, '').replace(/[`*_]/gu, '').trim())
    .find((part) => part.length > 20);
  return (paragraph || title).replace(/\s+/gu, ' ').slice(0, 600);
}

function featureIdsFromMarkdown(content: string): string[] {
  const frontmatter = content.match(/^---\s*\n([\s\S]*?)\n---/u)?.[1] ?? '';
  const featureLine = frontmatter.match(/^features:\s*\[?([^\]\n]+)\]?/mu)?.[1] ?? '';
  return featureLine.split(',').map((value) => value.trim().replace(/^['"]|['"]$/gu, '')).filter(Boolean).slice(0, 32);
}

function isAllowed(content: string, policy: WebPlatformPolicy): boolean {
  const frontmatter = content.match(/^---\s*\n([\s\S]*?)\n---/u)?.[1] ?? '';
  const hasOriginTrial = /origin[_ -]?trials?\s*:/iu.test(frontmatter);
  const hasVolatile = /volatile[_ -]?features?\s*:/iu.test(frontmatter);
  return (policy.allowOriginTrials || !hasOriginTrial) && (policy.allowVolatileFeatures || !hasVolatile);
}

function localRoot(resource: ManagedResource | undefined): string | undefined {
  const configured = process.env.RUNMELD_WEB_GUIDANCE_ROOT || resource?.locator;
  if (!configured || /^(?:modern-web-guidance|modern-web-guidance\.cmd)$/iu.test(configured)) return undefined;
  const path = isAbsolute(configured) ? configured : resolve(process.cwd(), configured);
  try { return statSync(path).isDirectory() ? path : undefined; } catch { return undefined; }
}

function configuredCommand(resource: ManagedResource | undefined): string | undefined {
  const command = process.env.RUNMELD_WEB_GUIDANCE_COMMAND;
  if (command) return command;
  if (resource?.locator && !existsSync(resource.locator) && !resource.locator.includes('/') && !resource.locator.includes('\\')) return resource.locator;
  return undefined;
}

export class WebGuidanceProvider {
  readonly #resources: ResourceStore;
  #localCache: { root: string; entries: GuideEntry[] } | undefined;

  constructor(resources: ResourceStore) {
    this.#resources = resources;
  }

  enabled(): boolean {
    const resource = this.#resource();
    return Boolean(configuredCommand(resource) || localRoot(resource));
  }

  async retrieveFor(query: string, policy: WebPlatformPolicy, signal?: AbortSignal): Promise<GuidanceDocument[]> {
    if (!WEB_QUERY.test(query)) return [];
    const resource = this.#resource();
    const command = configuredCommand(resource);
    if (command) {
      const search = await this.#run(command, ['search', `${query} ${DEFAULT_QUERY_HINT}`], signal).catch(() => undefined);
      const ids = parseJsonArray(search?.stdout ?? '').flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const id = (item as { guide_id?: unknown }).guide_id;
        return typeof id === 'string' ? [id] : [];
      }).slice(0, MAX_GUIDES);
      if (ids.length) {
        const retrieved = await this.#run(command, ['retrieve', ids.join(',')], signal).catch(() => undefined);
        const documents = retrieved ? this.#parseRetrieved(ids, retrieved.stdout, resource) : [];
        if (documents.length) return documents.filter((document) => isAllowed(document.content, policy));
      }
    }
    const root = localRoot(resource);
    if (!root) return [];
    const entries = this.#localEntries(root).filter((entry) => isAllowed(entry.content, policy));
    return rankDocuments(entries.map(({ path, content, title, description, id, source, version, license, featureIds }) => ({
      path, content, kind: 'web-guidance', sha256: createHash('sha256').update(content).digest('hex'),
    })), `${query} ${DEFAULT_QUERY_HINT}`, MAX_GUIDES).map(({ path }) => entries.find((entry) => entry.path === path)).filter((entry): entry is GuideEntry => Boolean(entry));
  }

  #resource(): ManagedResource | undefined {
    return this.#resources.read().entries['web-guidance'].find(({ enabled }) => enabled);
  }

  #localEntries(root: string): GuideEntry[] {
    if (this.#localCache?.root === root) return this.#localCache.entries;
    const guides = join(root, 'guides');
    const entries: GuideEntry[] = [];
    const visit = (directory: string, relativePath: string) => {
      if (!existsSync(directory)) return;
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const absolute = join(directory, entry.name);
        const next = relativePath ? `${relativePath}/${entry.name}` : entry.name;
        if (entry.isDirectory()) visit(absolute, next);
        else if (entry.isFile() && entry.name === 'guide.md') {
          try {
            const content = readFileSync(absolute, 'utf8');
            const id = relativePath.split('/').at(-1) ?? relativePath;
            if (!IdSchema.safeParse(id).success) continue;
            const title = titleFromMarkdown(content, id);
            entries.push({ id, title, description: descriptionFromMarkdown(content, title), content: content.slice(0, 16_000), source: 'modern-web-guidance', version: 'local', license: 'CC-BY-4.0', featureIds: featureIdsFromMarkdown(content), path: next });
          } catch { }
        }
      }
    };
    visit(guides, '');
    this.#localCache = { root, entries };
    return entries;
  }

  #parseRetrieved(ids: string[], output: string, resource: ManagedResource | undefined): GuidanceDocument[] {
    const documents: GuidanceDocument[] = [];
    for (const id of ids) {
      if (!IdSchema.safeParse(id).success) continue;
      const marker = new RegExp(`--- Guide for ${id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} ---`, 'u');
      const match = marker.exec(output);
      if (!match) continue;
      const start = match.index + match[0].length;
      const next = output.slice(start).search(/\n--- Guide for [^\n]+ ---/u);
      const content = output.slice(start, next < 0 ? undefined : start + next).trim().slice(0, 16_000);
      const title = titleFromMarkdown(content, id);
      documents.push({ id, title, description: descriptionFromMarkdown(content, title), content, source: resource?.source || 'modern-web-guidance', version: resource?.version, license: resource?.license, featureIds: featureIdsFromMarkdown(content) });
    }
    return documents;
  }

  #run(command: string, args: string[], signal?: AbortSignal): Promise<CommandResult> {
    return new Promise((resolveResult, reject) => {
      const child = spawn(command, args, { shell: process.platform === 'win32', windowsHide: true });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolveResult({ stdout, stderr });
      };
      const abort = () => { child.kill(); finish(new Error('web guidance provider aborted')); };
      const timer = setTimeout(() => { child.kill(); finish(new Error('web guidance provider timed out')); }, 8_000);
      signal?.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (chunk: Buffer | string) => { stdout = `${stdout}${chunk}`.slice(0, MAX_COMMAND_OUTPUT); });
      child.stderr.on('data', (chunk: Buffer | string) => { stderr = `${stderr}${chunk}`.slice(0, MAX_COMMAND_OUTPUT); });
      child.once('error', (error) => finish(error));
      child.once('close', (code) => finish(code === 0 ? undefined : new Error(stderr || `provider exited with ${code}`)));
    });
  }
}

