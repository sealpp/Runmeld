import type { ExecutionSpec, Handoff } from '../../core/ports.ts';
import type { ExecutionResource } from '../../core/resources.ts';
import type { ArtifactRef } from '../../core/types.ts';
import type { ProjectFiles } from '../artifacts.ts';

export interface ScenarioReceipt {
  summary: string;
  output: string;
  check: { passed: boolean; detail: string } | null;
  issues?: string[];
  artifacts?: ArtifactRef[];
}

export interface ScenarioStep {
  id: string;
  objective: string;
  criterion: string;
  dependencies?: string[];
  maxAttempts?: number;
  parallelReadOnly?: true;
  delayMs?: number;
  waitForEvidence?: boolean;
  review?: boolean;
  reads?: Partial<Record<ExecutionResource, string>>;
  writes?: Partial<Record<'workspace' | 'tools' | 'memory', string>>;
  run: (spec: ExecutionSpec, files: ProjectFiles) => ScenarioReceipt;
}

export function handoff(spec: ExecutionSpec, ticketId: string): Handoff & { output: string } {
  const item = spec.context.handoffs.find((entry) => entry.ticketId === ticketId);
  if (!item?.output) throw new Error(`缺少 ${ticketId} 的已验收产物。`);
  return { ...item, output: item.output };
}
