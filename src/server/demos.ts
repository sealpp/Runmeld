import type { Executor } from '../core/ports.ts';
import { DEFAULT_PROFILES } from '../core/profiles.ts';
import { EXECUTION_RESOURCES } from '../core/resources.ts';
import type { MockAssembly, TaskSpecInput } from '../core/types.ts';
import { DEMO_SCENARIOS } from '../shared/dashboard.ts';
import type { DemoScenario } from '../shared/dashboard.ts';
import type { ProjectFiles } from './artifacts.ts';
import { invoiceSteps } from './scenarios/invoices.ts';
import { researchSteps } from './scenarios/research.ts';
import type { ScenarioStep } from './scenarios/step.ts';
import { workshopSteps } from './scenarios/workshop.ts';

const STEPS: Record<DemoScenario, ScenarioStep[]> = { workshop: workshopSteps, research: researchSteps, invoices: invoiceSteps };
const BY_STEP = new Map(Object.values(STEPS).flat().map((step) => [step.id, step]));
const LIBRARIES: Record<DemoScenario, MockAssembly['resources']> = {
  workshop: { tools: ['读取预约表', '检查页面名额'], mcp: ['工作区文件'], skills: ['静态页面设计', '边界用例回归'] },
  research: { tools: ['匹配研究维度', '核对引用'], mcp: ['官方资料快照'], skills: ['交叉核对', '撰写选型报告'] },
  invoices: { tools: ['按采购单关联行', '核对金额'], mcp: ['采购资料包'], skills: ['三单匹配', '编制复核清单'] },
};

function demoProfiles(scenario: DemoScenario) {
  return DEFAULT_PROFILES.map((profile) => {
    const codex = profile.tier === 'cheap';
    const mockAssembly: MockAssembly = {
      agent: { name: codex ? 'Codex' : 'Claude Code', integration: codex ? 'Codex SDK' : 'Claude Agent SDK',
        workspaceAccess: profile.tier === 'strong' ? 'read-only' : 'workspace-write' },
      model: {
        provider: codex ? 'Magpie · OpenAI' : 'Magpie · Anthropic', name: codex ? 'gpt-5.4-mini' : 'claude-sonnet-4-6',
        reasoningEffort: codex ? 'low' : profile.tier === 'strong' ? 'high' : 'medium', contextWindowTokens: codex ? 128_000 : 200_000,
        compaction: { triggerTokens: codex ? 96_000 : 150_000, model: codex ? 'gpt-5.4-mini' : 'claude-haiku-4-5' },
      }, resources: LIBRARIES[scenario],
    };
    return { ...profile, mockAssembly };
  });
}

export function demoTask(scenario: (typeof DEMO_SCENARIOS)[number], variant: string): TaskSpecInput {
  const steps = STEPS[scenario.id];
  const normalBudget = steps.reduce((total, step) => total + (step.maxAttempts ?? 1), 0);
  return {
    goal: scenario.label, request: scenario.request, outputTicketId: steps.at(-1)!.id,
    budget: { maxAttempts: scenario.id === 'research' && variant === 'limited' ? 3 : normalBudget }, profiles: demoProfiles(scenario.id),
    tickets: steps.map((step) => ({
      id: step.id, objective: step.objective, dependencies: step.dependencies, maxAttempts: step.maxAttempts ?? 1,
      profiles: step.parallelReadOnly ? ['strong'] : undefined,
      requiredCapabilities: step.review ? ['review'] : [], acceptance: [{ id: step.id, description: step.criterion }],
      mock: { fixture: { step: step.id, variant, waitForEvidence: step.waitForEvidence ? true : undefined },
        parallelReadOnly: step.parallelReadOnly, delayMs: step.delayMs ?? 260, tokensPerAttempt: 200,
        resources: { reads: EXECUTION_RESOURCES.filter((name) => step.reads?.[name]), writes: (['workspace', 'tools', 'memory'] as const).filter((name) => step.writes?.[name]) } },
    })),
  };
}

export function runScenarioFixture(files: ProjectFiles): Executor['run'] {
  return async (spec, signal, record) => {
    const step = BY_STEP.get(spec.ticket.mock?.fixture?.step ?? '');
    if (!step || step.id !== spec.ticket.id) throw new Error('找不到这张票据的场景资料。');
    signal.throwIfAborted();
    for (const resource of EXECUTION_RESOURCES) {
      const summary = step.reads?.[resource];
      if (summary) record?.({ kind: 'resource', resource, access: 'read', simulated: true, summary });
    }
    const receipt = step.run(spec, files);
    for (const resource of ['workspace', 'tools', 'memory'] as const) {
      const summary = step.writes?.[resource];
      if (summary) record?.({ kind: 'resource', resource, access: 'write', simulated: true, summary });
    }
    return {
      status: 'succeeded', summary: receipt.summary, output: receipt.output, artifacts: receipt.artifacts ?? [], unresolvedIssues: receipt.issues ?? [],
      evidence: receipt.check ? [{ criterionId: step.id, ...receipt.check }] : [],
      usage: { totalTokens: spec.ticket.mock!.tokensPerAttempt, estimated: true },
    };
  };
}
