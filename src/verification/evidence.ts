import type { Verification, Verifier } from '../core/ports.ts';
import type { AttemptResult, TicketSpec } from '../core/types.ts';

export class EvidenceVerifier implements Verifier {
  async verify(ticket: TicketSpec, result: AttemptResult): Promise<Verification> {
    if (result.status !== 'succeeded') {
      return { outcome: 'failed', reasons: ['attempt_not_succeeded'] };
    }
    const reasons: string[] = [];
    for (const criterion of ticket.acceptance) {
      const evidence = result.evidence.filter((item) => item.criterionId === criterion.id);
      if (evidence.length === 0) reasons.push(`missing_evidence:${criterion.id}`);
      else if (!evidence.every((item) => item.passed)) reasons.push(`criterion_failed:${criterion.id}`);
    }
    if (!reasons.length) return { outcome: 'passed', reasons };
    if (ticket.mock?.fixture?.waitForEvidence && reasons.every((reason) => reason.startsWith('missing_evidence:'))) {
      return { outcome: 'unknown', reasons };
    }
    return { outcome: 'failed', reasons };
  }
}
