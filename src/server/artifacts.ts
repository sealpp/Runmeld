import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { NotFoundError, RunmeldError } from '../core/errors.ts';
import type { ContextDocument, ContextReference, WorkspaceBinding } from '../core/ports.ts';
import { defaultWebPlatformPolicy, IdSchema, ProjectPathSchema, WebPlatformPolicySchema } from '../core/types.ts';
import type { ArtifactRef, AttachmentRef, DeliverySource, ProjectBinding, TaskRecord, TicketSpec, WebPlatformPolicy } from '../core/types.ts';
import type { ProjectResource } from '../shared/resources.ts';
import { rankDocuments, type SearchMatch } from '../core/search.ts';

const IGNORED = new Set(['node_modules', 'vendor', 'coverage', '__pycache__', 'credentials.json', 'settings.json.lock', 'me_runmeld', 'refs']);
const CONTEXT_DIRECTORIES = ['.agents/knowledge', '.agents/experience', '.agents/skills'];
const MAX_FILES = 250;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_CONTEXT_BYTES = 24_000;
const WEB_POLICY_PATH = '.runmeld/web-policy.json';

function safeAttachmentName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 180) || 'attachment';
}

export function attachmentWorkspacePath(attachment: AttachmentRef): string {
  return `attachments/${attachment.id}-${safeAttachmentName(attachment.name)}`;
}

export interface ProjectFile {
  path: string;
  content: Uint8Array;
  sha256: string;
}

function revisionOf(files: ProjectFile[], webPlatformPolicy?: WebPlatformPolicy): string {
  const entries = files.map(({ path, sha256 }) => [path, sha256]);
  return createHash('sha256').update(webPlatformPolicy === undefined ? JSON.stringify(entries) : JSON.stringify({ files: entries, webPlatformPolicy })).digest('hex');
}

function documentKind(path: string): ContextReference['kind'] {
  if (path === 'AGENTS.md' || path.endsWith('/AGENTS.md')) return 'instruction';
  if (path.startsWith('.agents/skills/')) return 'skill';
  if (path.startsWith('.agents/experience/')) return 'memory';
  return 'knowledge';
}

function contextDocuments(files: ProjectFile[], directory: string, required: readonly string[], searched: readonly string[] = []): ContextDocument[] {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const parents = directory === '.' ? [] : directory.split('/');
  const instructions = ['AGENTS.md', ...parents.map((_, index) => `${parents.slice(0, index + 1).join('/')}/AGENTS.md`)];
  const applicable = new Set(instructions.filter((path) => byPath.has(path)));
  const ticketSelected = new Set(required);
  const paths = new Set([...applicable, ...required, ...searched]);
  const result: ContextDocument[] = [];
  let bytes = 0;
  for (const path of paths) {
    const file = byPath.get(path);
    if (!file || !/\.md$/i.test(path)) throw new RunmeldError(`找不到已确认项目中的上下文资料 ${path}。`);
    bytes += file.content.byteLength;
    if (bytes > MAX_CONTEXT_BYTES) throw new RunmeldError('票据所需的 Markdown 资料超出了组装容量。');
    result.push({
      path, sha256: file.sha256, kind: documentKind(path), selection: applicable.has(path) ? 'directory' : ticketSelected.has(path) ? 'ticket' : 'search',
      content: Buffer.from(file.content).toString('utf8'),
    });
  }
  return result;
}

export class ProjectFiles {
  readonly #data: string;

  constructor(data: string) {
    this.#data = realpathSync(data);
  }

  #root(ref: DeliverySource): string {
    return join(this.#data, 'workspaces', IdSchema.parse(ref.taskId), IdSchema.parse(ref.attemptId));
  }

  #projectsRoot(): string {
    const root = join(this.#data, 'projects');
    mkdirSync(root, { recursive: true });
    this.#inside(root, this.#data);
    return root;
  }

  projectIds(): string[] {
    return readdirSync(this.#projectsRoot(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && IdSchema.safeParse(entry.name).success)
      .map(({ name }) => name).sort();
  }

  #projectFiles(id: string): ProjectFile[] {
    const parent = this.#projectsRoot();
    const root = join(parent, IdSchema.parse(id));
    const stat = lstatSync(root, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new RunmeldError('请选择一个有效的本地项目。');
    this.#inside(root, parent);
    return this.#scan(root, true);
  }

  bindProject(id?: string): ProjectBinding {
    const projectId = id ?? `project-${randomUUID()}`;
    mkdirSync(join(this.#projectsRoot(), projectId), { recursive: true });
    const webPlatformPolicy = this.projectPolicy(projectId);
    return { id: projectId, revision: revisionOf(this.#projectFiles(projectId), webPlatformPolicy), webPlatformPolicy };
  }

  projectPolicy(id: string): WebPlatformPolicy {
    const root = join(this.#projectsRoot(), IdSchema.parse(id));
    mkdirSync(root, { recursive: true });
    const path = join(root, ...WEB_POLICY_PATH.split('/'));
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return defaultWebPlatformPolicy();
    if (!stat.isFile() || stat.isSymbolicLink()) throw new RunmeldError('项目 Web 平台策略文件无效。');
    try {
      const parsed = WebPlatformPolicySchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
      if (!parsed.success) throw new RunmeldError('项目 Web 平台策略格式无效。');
      return parsed.data;
    } catch (error) {
      if (error instanceof RunmeldError) throw error;
      throw new RunmeldError('项目 Web 平台策略无法读取。');
    }
  }

  saveProjectPolicy(id: string, input: unknown): WebPlatformPolicy {
    const policy = WebPlatformPolicySchema.safeParse(input);
    if (!policy.success) throw new RunmeldError('请检查 Web 平台基线、浏览器和实验特性策略。');
    const root = join(this.#projectsRoot(), IdSchema.parse(id));
    mkdirSync(join(root, '.runmeld'), { recursive: true });
    const path = join(root, ...WEB_POLICY_PATH.split('/'));
    this.#inside(root, this.#projectsRoot());
    writeFileSync(path, `${JSON.stringify(policy.data, null, 2)}\n`, { mode: 0o600 });
    return policy.data;
  }

  saveUpload(name: string, mime: string, content: Uint8Array): AttachmentRef {
    if (content.byteLength > 100 * 1024 * 1024) throw new RunmeldError('单个附件不能超过 100 MB。');
    const id = `upload-${randomUUID()}`;
    const safeName = safeAttachmentName(name);
    const root = join(this.#data, 'uploads', id);
    mkdirSync(root, { recursive: true });
    this.#inside(root, this.#data);
    const path = join(root, safeName);
    writeFileSync(path, content, { flag: 'wx' });
    return { id, name: name.slice(0, 512), mime: mime.slice(0, 160) || 'application/octet-stream', size: content.byteLength, uri: `uploads/${id}/${safeName}` };
  }

  projectContext(project: ProjectBinding, base?: { delivery: DeliverySource; artifacts: ArtifactRef[] }) {
    const initial = this.#boundFiles(project);
    const files = base ? [...this.listApproved(base.delivery, base.artifacts), ...initial.filter(({ path }) => path.startsWith('.agents/'))] : initial;
    const guide = files.find(({ path }) => path === 'AGENTS.md') ?? files.find(({ path }) => path === 'README.md');
    return {
      id: project.id, revision: project.revision,
      webPlatformPolicy: project.webPlatformPolicy ?? this.projectPolicy(project.id),
      paths: files.map(({ path }) => path),
      guide: guide ? Buffer.from(guide.content.subarray(0, 4000)).toString('utf8') : undefined,
      contextIndex: files.filter(({ path }) => /\.md$/i.test(path)).slice(0, 40).map(({ path, content }) => ({
        path, title: Buffer.from(content.subarray(0, 1000)).toString('utf8').match(/^#\s+(.{1,120})/m)?.[1]?.trim(),
      })),
    };
  }

  projectResources(project: ProjectBinding): ProjectResource[] {
    if (!this.projectIds().includes(project.id)) return [];
    return this.#boundFiles(project).filter(({ path }) => path === 'AGENTS.md' || path === 'README.md' || path.startsWith('docs/') || path.startsWith('.agents/')).map(({ path, sha256 }) => ({
      path, sha256, scope: 'project', kind: documentKind(path),
    }));
  }

  projectResourcesById(projectId: string): ProjectResource[] {
    return this.projectResources(this.bindProject(projectId));
  }

  searchProjectContext(project: ProjectBinding, query: string, limit = 6): SearchMatch[] {
    const files = this.#boundFiles(project).filter(({ path }) => /\.md$/i.test(path));
    return rankDocuments(files.map(({ path, content, sha256 }) => ({ path, content: Buffer.from(content).toString('utf8'), sha256, kind: documentKind(path) })), query, limit);
  }

  #boundFiles(project: ProjectBinding): ProjectFile[] {
    const files = this.#projectFiles(project.id);
    const current = project.webPlatformPolicy === undefined ? revisionOf(files) : revisionOf(files, this.projectPolicy(project.id));
    if (current !== project.revision) throw new RunmeldError('项目基线已变化，请重新提交需求。');
    return files;
  }

  resolveWorkspace(task: TaskRecord, ticket: TicketSpec, base?: { delivery: DeliverySource; artifacts: ArtifactRef[] }): { workspace: WorkspaceBinding; documents: ContextDocument[] } {
    const directory = this.#targetDirectory(ticket.directory ?? '.');
    const initial = task.project ? this.#boundFiles(task.project) : [];
    const files = base ? this.listApproved(base.delivery, base.artifacts) : initial.filter(({ path }) => !path.startsWith('.agents/'));
    this.#checkDirectory(directory, files);
    const resources = new Map(initial.filter(({ path }) => path.startsWith('.agents/')).map((file) => [file.path, file]));
    for (const file of files) resources.set(file.path, file);
    const required = ticket.contextRefs ?? [];
    const searched = required.length ? [] : rankDocuments(
      [...resources.values()].filter(({ path }) => /\.md$/i.test(path) && (path === 'README.md' || path.startsWith('docs/') || path.startsWith('.agents/')))
        .map(({ path, content, sha256 }) => ({ path, content: Buffer.from(content).toString('utf8'), sha256 })),
      `${task.goal} ${ticket.objective}`, 4,
    ).map(({ path }) => path);
    return {
      workspace: { project: task.project, baseDelivery: base?.delivery, directory, revision: revisionOf(files) },
      documents: contextDocuments([...resources.values()], directory, required, searched),
    };
  }

  #targetDirectory(directory: string): string {
    if (!ProjectPathSchema.safeParse(directory).success) throw new RunmeldError('工作目录必须位于项目内。');
    return directory;
  }

  #checkDirectory(directory: string, files: ProjectFile[]): void {
    if (directory !== '.' && !files.some(({ path }) => path.startsWith(`${directory}/`))) {
      throw new RunmeldError(`已选基线没有工作目录 ${directory}。`);
    }
  }

  create(ref: DeliverySource, base: DeliverySource | undefined, selected?: WorkspaceBinding, attachments: AttachmentRef[] = []) {
    const directory = this.#targetDirectory(selected?.directory ?? '.');
    const initial = selected?.project ? this.#boundFiles(selected.project) : [];
    const source = selected?.baseDelivery ?? base;
    const files = source ? this.list(source) : initial.filter(({ path }) => !path.startsWith('.agents/'));
    if (selected && revisionOf(files) !== selected.revision) throw new RunmeldError('本次组装对应的工作区基线已变化。');
    this.#checkDirectory(directory, files);
    const root = this.#root(ref);
    const workspace = join(root, 'project');
    const home = join(root, 'codex');
    const temporary = join(root, 'tmp');
    mkdirSync(workspace, { recursive: true });
    this.#inside(workspace, this.#data);
    mkdirSync(home);
    mkdirSync(temporary);
    const originalHashes = new Map<string, string>();
    for (const file of files) {
      const path = join(workspace, ...file.path.split('/'));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.content, { flag: 'wx' });
      originalHashes.set(file.path, file.sha256);
    }
    for (const attachment of attachments) {
      const source = join(this.#data, ...attachment.uri.split('/'));
      this.#inside(source, this.#data);
      const target = join(workspace, ...attachmentWorkspacePath(attachment).split('/'));
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
    }
    return { workspace, workingDirectory: join(workspace, directory), home, temporary, originalHashes };
  }

  list(ref: DeliverySource): ProjectFile[] {
    const root = join(this.#root(ref), 'project');
    const stat = lstatSync(root, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new NotFoundError('这个尝试没有可读取的项目文件。');
    this.#inside(root, this.#data);
    return this.#scan(root, false);
  }

  listApproved(ref: DeliverySource, artifacts: ArtifactRef[]): ProjectFile[] {
    const files = this.list(ref);
    const expected = new Map(artifacts.filter(({ kind }) => kind === 'file').map(({ uri, hash }) => [uri, hash]));
    if (files.length !== expected.size || files.some(({ path, sha256 }) => expected.get(path) !== sha256)) {
      throw new RunmeldError('项目文件在完成验收后发生了变化。');
    }
    return files;
  }

  #scan(root: string, includeResources: boolean): ProjectFile[] {
    const files: ProjectFile[] = [];
    let bytes = 0;
    function visit(directory: string, parent = '', depth = 0) {
      if (depth > 14) throw new RunmeldError('项目目录层级超过本地交付上限。');
      for (const name of readdirSync(directory)) {
        const absolute = join(directory, name);
        const path = parent ? `${parent}/${name}` : name;
        if (!ProjectPathSchema.safeParse(path).success || IGNORED.has(name.toLowerCase())) continue;
        const agentResource = includeResources && (path === '.agents' || CONTEXT_DIRECTORIES.some((resource) => path === resource || path.startsWith(`${resource}/`)));
        if (name.startsWith('.') && !(includeResources && path === '.agents')) continue;
        if (parent.startsWith('.agents') && !agentResource) continue;
        const node = lstatSync(absolute);
        if (node.isSymbolicLink()) continue;
        if (node.isDirectory()) {
          visit(absolute, path, depth + 1);
        } else if (node.isFile() && node.nlink === 1) {
          if (agentResource && !/\.md$/i.test(path)) continue;
          bytes += node.size;
          if (bytes > MAX_BYTES || files.length >= MAX_FILES) throw new RunmeldError('可交付项目上限为 250 个文件及 16 MiB。');
          const content = readFileSync(absolute);
          files.push({ path, content, sha256: createHash('sha256').update(content).digest('hex') });
        }
      }
    }
    visit(root);
    return files.sort((left, right) => left.path.localeCompare(right.path));
  }

  #inside(path: string, parent: string): void {
    const child = relative(parent, realpathSync(path));
    if (!child || child.startsWith('..') || isAbsolute(child)) throw new RunmeldError('工作区不在本地数据目录内。');
  }
}

export function fileReferences(files: ProjectFile[]): ArtifactRef[] {
  return files.map(({ path, sha256 }) => ({ kind: 'file', uri: path, hash: sha256 }));
}

export function projectArchive(files: ProjectFile[]): Uint8Array {
  return zipSync(Object.fromEntries(files.map(({ path, content }) => [path, content])), { level: 3 });
}

export function markdownBytes(text: string): Uint8Array {
  return strToU8(text);
}
