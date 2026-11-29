import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { RunmeldError } from '../core/errors.ts';
import { MANAGED_RESOURCE_KINDS } from '../shared/resources.ts';
import type { ManagedResource, ManagedResourceKind, ResourceSnapshot } from '../shared/resources.ts';

const kindSchema = z.enum(MANAGED_RESOURCE_KINDS);
const resourceInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  locator: z.string().trim().max(1024).default(''),
  enabled: z.boolean().default(true),
});
const resourceFile = z.strictObject({ entries: z.record(kindSchema, z.array(z.strictObject({
  id: z.string().min(1).max(64), kind: kindSchema, name: z.string().min(1).max(120), description: z.string().max(500),
  locator: z.string().max(1024), enabled: z.boolean(), createdAt: z.string(), updatedAt: z.string(),
}))) });

function emptySnapshot(): ResourceSnapshot {
  return { entries: { tools: [], mcp: [], skills: [], agents: [], memory: [] } };
}

export class ResourceStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  read(): ResourceSnapshot {
    if (!existsSync(this.#path)) return emptySnapshot();
    try {
      const parsed = resourceFile.safeParse(JSON.parse(readFileSync(this.#path, 'utf8')));
      return parsed.success ? parsed.data : emptySnapshot();
    } catch {
      return emptySnapshot();
    }
  }

  add(kind: ManagedResourceKind, input: unknown): ManagedResource {
    const parsed = resourceInput.safeParse(input);
    if (!parsed.success) throw new RunmeldError('请填写资源名称，并检查资源位置或说明。');
    const now = new Date().toISOString();
    const entry: ManagedResource = { ...parsed.data, id: `resource-${randomUUID()}`, kind, createdAt: now, updatedAt: now };
    const snapshot = this.read();
    snapshot.entries[kind].push(entry);
    this.#write(snapshot);
    if (kind === 'memory') this.#createMemoryFile(entry);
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
    try {
      writeFileSync(this.#path, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      throw new RunmeldError(`资源登记表无法保存。${error instanceof Error ? error.message : ''}`);
    }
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
