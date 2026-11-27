import type { DecisionEngine, DecisionInput } from '../core/ports.ts';
import type { DecisionProposal } from '../core/types.ts';

export class RuleDecisionEngine implements DecisionEngine {
  async decide(input: DecisionInput): Promise<DecisionProposal> {
    const [first] = input.candidates;
    if (!first) throw new Error('no candidates to decide between');
    return { candidateId: first.id, confidence: 1, engine: 'rule', engineVersion: '1' };
  }
}
