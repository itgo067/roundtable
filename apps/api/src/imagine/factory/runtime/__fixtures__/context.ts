import type { LanguageModel } from 'ai';
import type { ApprovalRequest, RunContext, TaskContract } from '../../types';
import { createAgentRunner, type AgentRunnerOptions } from '../runner';
import type { FakeComputer } from './fake-computer';

export const PROJECT = '/home/dev/imagine/demo';

export function task(over: Partial<TaskContract> = {}): TaskContract {
  return {
    id: 't1',
    role: 'backend',
    title: 'API de salud',
    dependsOn: [],
    inputs: [],
    outputs: ['server.js'],
    acceptance: [],
    budget: { maxSteps: 10, maxTokens: 100_000, maxMinutes: 10 },
    ...over,
  };
}

export interface TestContext extends RunContext {
  events: Array<{ type: string; [k: string]: unknown }>;
  approvals: ApprovalRequest[];
  controller: AbortController;
}

export function context(
  computer: FakeComputer,
  over: {
    /** What `approve` answers (default: not approved yet). */
    approve?: boolean | ((r: ApprovalRequest) => boolean);
    budgetLeft?: RunContext['budgetLeft'];
  } = {}
): TestContext {
  const events: TestContext['events'] = [];
  const approvals: ApprovalRequest[] = [];
  const controller = new AbortController();
  return {
    userId: 'user-1',
    projectDir: PROJECT,
    computer,
    model: { provider: 'mock', modelId: 'model' },
    signal: controller.signal,
    controller,
    events,
    approvals,
    emit: (e) => events.push(e),
    approve: async (r) => {
      approvals.push(r);
      const a = over.approve;
      return typeof a === 'function' ? a(r) : (a ?? false);
    },
    budgetLeft: over.budgetLeft ?? (() => ({ steps: 1000, tokens: 1e9, minutes: 1000 })),
  };
}

/** A runner whose model is the given mock. */
export function runnerWith(model: unknown, opts: Partial<AgentRunnerOptions> = {}) {
  return createAgentRunner({
    resolveModel: async () => ({ id: 'mock:model', languageModel: model as LanguageModel }),
    ...opts,
  });
}
