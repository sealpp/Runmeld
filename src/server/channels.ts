import { IdSchema } from '../core/types.ts';
import { RunmeldError } from '../core/errors.ts';
import { LOCAL_MEMBER_ID } from '../shared/dashboard.ts';
import type { ChannelSummary } from '../shared/dashboard.ts';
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

  constructor(files: ProjectFiles) {
    this.#files = files;
  }

  list(): ChannelSummary[] {
    const ids = this.#files.projectIds();
    if (ids.length === 0) {
      const project = this.#files.bindProject(DEFAULT_PROJECT_ID);
      return [this.#channel(project)];
    }
    return ids.map((id) => this.#channel(this.#files.bindProject(id)));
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

  #channel(project: ChannelSummary['project']): ChannelSummary {
    return {
      id: channelIdForProject(project.id),
      name: project.id.replace(/^project-/, '') || project.id,
      teamId: LOCAL_TEAM_ID,
      project,
      memberIds: [LOCAL_MEMBER_ID],
      canPost: true,
    };
  }
}
