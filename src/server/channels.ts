import { randomUUID } from 'node:crypto';
import { IdSchema } from '../core/types.ts';
import { RunmeldError } from '../core/errors.ts';
import { LOCAL_MEMBER_ID } from '../shared/dashboard.ts';
import type { ChannelDetails, ChannelSummary } from '../shared/dashboard.ts';
import type { SqliteStore } from '../store/sqlite.ts';
import type { ProjectFiles } from './artifacts.ts';

export const LOCAL_TEAM_ID = 'team-local';
export const DEFAULT_PROJECT_ID = 'project-default';

export function channelIdForProject(projectId: string): string {
  return `channel-${IdSchema.parse(projectId)}`;
}

export function projectIdForChannel(channelId: string): string {
  const prefix = 'channel-';
  if (!channelId.startsWith(prefix)) throw new RunmeldError('频道 ID 无效。');
  return IdSchema.parse(channelId.slice(prefix.length));
}

export class ChannelRegistry {
  readonly #files: ProjectFiles;
  readonly #store: SqliteStore;

  constructor(files: ProjectFiles, store: SqliteStore) {
    this.#files = files;
    this.#store = store;
  }

  list(): ChannelSummary[] {
    return [...new Set([...this.#files.projectIds(), ...this.#store.channelProjectIds()])].sort().map((id) => this.#channel(id));
  }

  get(id: string | undefined): ChannelSummary | undefined {
    if (!id) return undefined;
    return this.list().find((channel) => channel.id === id);
  }

  require(id: string | undefined): ChannelSummary {
    const channel = this.get(id);
    if (!channel) throw new RunmeldError('请选择一个有效的项目频道。');
    return channel;
  }

  forPosting(id: string | undefined, memberId: string): ChannelSummary {
    const choices = id ? [this.require(id)] : this.list().filter((channel) => channel.canPost);
    if (choices.length > 1) throw new RunmeldError('请从目标项目的频道提交需求。');
    const channel = choices[0];
    if (!channel?.canPost) throw new RunmeldError('频道已归档，请恢复频道后再提交。');
    if (!channel.memberIds.includes(memberId)) throw new RunmeldError('当前成员无权访问这个项目频道。');
    return channel;
  }

  create(name: string, description: string, projectId?: string): ChannelSummary {
    const existing = new Set(this.list().map(({ project }) => project.id.toLowerCase()));
    if (projectId && existing.has(projectId.toLowerCase())) {
      throw new RunmeldError('这个项目已有频道，请从侧栏进入。');
    }
    const id = projectId ?? `project-${randomUUID()}`;
    this.#store.saveChannelDetails(id, { name, description, archived: false });
    return this.#channel(id);
  }

  update(id: string, patch: Partial<ChannelDetails>): ChannelSummary {
    const channel = this.require(id);
    this.#store.saveChannelDetails(channel.project.id, { ...channel, ...patch });
    return this.#channel(channel.project.id);
  }

  #channel(projectId: string): ChannelSummary {
    const automatic = /^project-[\da-f]{8}-[\da-f-]{27}$/i.test(projectId);
    const defaultName = projectId === DEFAULT_PROJECT_ID ? '默认项目' : automatic ? `本地项目 · ${projectId.slice(-6)}` : projectId;
    const details = this.#store.channelDetails(projectId) ?? { name: defaultName, description: '', archived: false };
    return {
      id: channelIdForProject(projectId), ...details,
      teamId: LOCAL_TEAM_ID,
      project: { id: projectId },
      memberIds: [LOCAL_MEMBER_ID],
      canPost: !details.archived,
    };
  }
}
