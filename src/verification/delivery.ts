import type { Verifier } from '../core/ports.ts';
import { fileReferences } from '../server/artifacts.ts';
import type { ProjectFiles } from '../server/artifacts.ts';

export function deliveryVerifier(files: ProjectFiles): Verifier {
  return {
    async verify(_ticket, result, signal, attempt) {
      signal.throwIfAborted();
      if (attempt.profile.runtime?.adapter === 'codex') {
        const actual = fileReferences(files.list({ taskId: attempt.taskId, attemptId: attempt.id }));
        const checks = new Map(result.artifacts.map(({ uri, hash }) => [uri, hash]));
        const valid = actual.length > 0 && actual.length === checks.size && actual.every(({ uri, hash }) => checks.get(uri) === hash);
        return valid ? { outcome: 'passed', reasons: [] } : { outcome: 'failed', reasons: ['project_deliverable_missing'] };
      }
      return result.output?.trim() ? { outcome: 'passed', reasons: [] } : { outcome: 'failed', reasons: ['text_deliverable_missing'] };
    },
  };
}
