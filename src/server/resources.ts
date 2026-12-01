import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { RunmeldError } from '../core/errors.ts';
import { rankDocuments } from '../core/search.ts';
import { MANAGED_RESOURCE_KINDS, RESOURCE_SCOPES } from '../shared/resources.ts';
import type { ManagedResource, ManagedResourceKind, ResourceSnapshot } from '../shared/resources.ts';

const kindSchema = z.enum(MANAGED_RESOURCE_KINDS);
const scopeSchema = z.enum(RESOURCE_SCOPES);
const resourceInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  locator: z.string().trim().max(1024).default(''),
  enabled: z.boolean().default(true),
  source: z.string().trim().max(240).default('manual'),
  version: z.string().trim().max(120).optional(),
  commit: z.string().trim().max(120).optional(),
  license: z.string().trim().max(120).optional(),
  scope: scopeSchema.default('shared'),
  capabilities: z.array(z.string().trim().min(1).max(160)).max(32).default([]),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  verifiedAt: z.iso.datetime({ offset: true }).optional(),
  indexedAt: z.iso.datetime({ offset: true }).optional(),
});
const resourceEntry = z.strictObject({
  id: z.string().min(1).max(64), kind: kindSchema, name: z.string().min(1).max(120), description: z.string().max(500),
  locator: z.string().max(1024), enabled: z.boolean(), source: z.string().max(240).default('manual'), version: z.string().max(120).optional(),
  commit: z.string().max(120).optional(), license: z.string().max(120).optional(), scope: scopeSchema.default('shared'),
  capabilities: z.array(z.string().min(1).max(160)).max(32).default([]), contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  verifiedAt: z.string().optional(), indexedAt: z.string().optional(), createdAt: z.string(), updatedAt: z.string(),
});

function emptySnapshot(): ResourceSnapshot {
  return { entries: { tools: [], mcp: [], skills: [], agents: [], memory: [], 'web-guidance': [] } };
}

export class ResourceStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
    mkdirSync(dirname(path), { recursive: true });
  }

  read(): ResourceSnapshot {
    if (!existsSync(this.#path)) return emptySnapshot();
    try {
      const raw = JSON.parse(readFileSync(this.#path, 'utf8')) as { entries?: Record<string, unknown> };
      const snapshot = emptySnapshot();
      for (const kind of MANAGED_RESOURCE_KINDS) {
        const parsed = z.array(resourceEntry).safeParse(raw.entries?.[kind]);
        if (parsed.success) snapshot.entries[kind] = parsed.data;
      }
      return snapshot;
    } catch {
      return emptySnapshot();
    }
  }

  add(kind: ManagedResourceKind, input: unknown): ManagedResource {
    const parsed = resourceInput.safeParse(input);
    if (!parsed.success) throw new RunmeldError('请填写资源名称，并检查资源位置或说明。');
    const now = new Date().toISOString();
    const entry: ManagedResource = {
      ...parsed.data,
      contentHash: parsed.data.contentHash,
      indexedAt: parsed.data.indexedAt ?? now,
      id: `resource-${randomUUID()}`, kind, createdAt: now, updatedAt: now,
    };
    const snapshot = this.read();
    if (kind === 'memory') this.#createMemoryFile(entry);
    entry.contentHash = entry.contentHash ?? this.#contentHash(entry.locator);
    snapshot.entries[kind].push(entry);
    this.#write(snapshot);
    return entry;
  }

  remove(kind: ManagedResourceKind, id: string): void {
    const snapshot = this.read();
    const entries = snapshot.entries[kind];
    const next = entries.filter((entry) => entry.id !== id);
    if (next.length === entries.length) throw new RunmeldError('找不到要移除的资源。');
    snapshot.entries[kind] = next;
    this.#write(snapshot);
  }

  #write(snapshot: ResourceSnapshot): void {
    const temporary = `${this.#path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.#path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw new RunmeldError(`资源登记表无法保存。${error instanceof Error ? error.message : ''}`);
    }
  }

  search(query: string, limit = 8) {
    const snapshot = this.read();
    const root = dirname(this.#path);
    const metadata = new Map<string, ManagedResource>();
    const documents = snapshot.entries.memory.filter(({ enabled, locator }) => enabled && locator).flatMap((entry) => {
      const locator = entry.locator.replace(/^data[\\/]/, '').replace(/\\/g, '/');
      if (!locator.startsWith('memory/') || !locator.endsWith('.md')) return [];
      const path = join(root, ...locator.split('/'));
      const child = relative(root, path);
      if (!child || child.startsWith('..') || isAbsolute(child)) return [];
      if (!existsSync(path)) return [];
      try {
        metadata.set(locator, entry);
        return [{ path: locator, content: readFileSync(path, 'utf8'), kind: 'memory', sha256: entry.contentHash }];
      } catch {
        return [];
      }
    });
    return rankDocuments(documents, query, limit).map(({ path, score, excerpt, kind, sha256 }) => {
      const entry = metadata.get(path);
      return { path, score, excerpt, kind, sha256, source: entry?.source, version: entry?.version, scope: entry?.scope };
    });
  }

  #contentHash(locator: string): string | undefined {
    const normalized = locator.replace(/^data[\\/]/, '').replace(/\\/g, '/');
    if (!normalized.startsWith('memory/') || !normalized.endsWith('.md')) return undefined;
    const path = join(dirname(this.#path), ...normalized.split('/'));
    const child = relative(dirname(this.#path), path);
    if (!child || child.startsWith('..') || isAbsolute(child)) return undefined;
    if (!existsSync(path)) return undefined;
    try { return createHash('sha256').update(readFileSync(path)).digest('hex'); }
    catch { return undefined; }
  }

  #createMemoryFile(entry: ManagedResource): void {
    const locator = entry.locator.replace(/^data[\\/]/, '').replace(/\\/g, '/');
    if (!locator.startsWith('memory/') || !locator.endsWith('.md')) return;
    const root = dirname(this.#path);
    const target = join(root, locator);
    const child = relative(root, target);
    if (!child || child.startsWith('..') || isAbsolute(child)) return;
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(target)) writeFileSync(target, `# ${entry.name}\n\n${entry.description}\n`, { flag: 'wx' });
  }

  close(): void {
  }
}
