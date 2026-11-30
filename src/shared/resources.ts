import type { ContextReference } from '../core/ports.ts';

export const MANAGED_RESOURCE_KINDS = ['tools', 'mcp', 'skills', 'agents', 'memory', 'web-guidance'] as const;
export type ManagedResourceKind = (typeof MANAGED_RESOURCE_KINDS)[number];

export const RESOURCE_SCOPES = ['shared', 'channel', 'project'] as const;
export type ResourceScope = (typeof RESOURCE_SCOPES)[number];

export interface ManagedResource {
  id: string;
  kind: ManagedResourceKind;
  name: string;
  description: string;
  locator: string;
  enabled: boolean;
  source?: string;
  version?: string;
  commit?: string;
  license?: string;
  scope?: ResourceScope;
  capabilities?: string[];
  contentHash?: string;
  verifiedAt?: string;
  indexedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectResource extends Pick<ContextReference, 'path' | 'kind' | 'sha256'> {
  scope: 'project';
}

export interface ResourceSnapshot {
  entries: Record<ManagedResourceKind, ManagedResource[]>;
}
