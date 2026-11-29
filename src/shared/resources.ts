import type { ContextReference } from '../core/ports.ts';

export const MANAGED_RESOURCE_KINDS = ['tools', 'mcp', 'skills', 'agents', 'memory'] as const;
export type ManagedResourceKind = (typeof MANAGED_RESOURCE_KINDS)[number];

export interface ManagedResource {
  id: string;
  kind: ManagedResourceKind;
  name: string;
  description: string;
  locator: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectResource extends Pick<ContextReference, 'path' | 'kind' | 'sha256'> {
  scope: 'project';
}

export interface ResourceSnapshot {
  entries: Record<ManagedResourceKind, ManagedResource[]>;
}
