import { explainAutoChoice, route } from '@chat/router';
import type {
  ChatRequest,
  ModelCapability,
  RoutingDecision,
  RoutingReason,
  TaskType,
  UserPreference,
} from '@chat/sdk';
import { loadRoutingScope } from './select-provider';

interface RouteLogger {
  info: (obj: object, msg: string) => void;
}

/**
 * Routes a chat turn for a user: Auto optimises over the user's runnable
 * models (active + configured provider) and the decision is logged at info
 * level (provider, model, task, basis, reason key; never content).
 */
export async function routeForUser(
  request: ChatRequest,
  preferences: UserPreference,
  userId: string,
  log: RouteLogger
): Promise<RoutingDecision> {
  const isAvailable = await loadRoutingScope(userId);
  const decision = route(request, preferences, isAvailable ? { isAvailable } : {});
  log.info(
    {
      provider: decision.primary.provider,
      model: decision.primary.modelId,
      task: decision.task?.primary,
      secondary: decision.task?.secondary,
      basis: decision.reason?.basis,
      reason: decision.reason?.key,
      strength: decision.reason?.strength,
      learnedFrom: decision.reason?.learnedFrom,
      signals: decision.task?.signals,
    },
    'router: model selected'
  );
  return decision;
}

/** The reason to show for `model` (the primary's own, or an explanation of a fallback). */
export function reasonForModel(
  decision: RoutingDecision,
  model: ModelCapability
): RoutingReason | undefined {
  const isPrimary =
    decision.primary?.provider === model.provider && decision.primary?.modelId === model.modelId;
  if (isPrimary) return decision.reason;
  if (decision.reason?.code === 'auto' && decision.task) {
    return explainAutoChoice(decision.task, model);
  }
  return decision.reason;
}

/** Auto's task type when Auto chose the model (learning only credits those turns). */
export function routedTaskOf(decision: RoutingDecision): TaskType | undefined {
  return decision.reason?.code === 'auto' ? decision.task?.primary : undefined;
}
