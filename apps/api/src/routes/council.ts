import { Router, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import type { Message, CouncilMember, StreamEvent } from '@chat/sdk';
import { uploadFiles, parseMultipartBody } from '../lib/multipart';
import { ensureValidMessages } from '../lib/validate-messages';
import { availableCapabilities, loadUserModelScope } from '../lib/model-availability';
import {
  loadOwnCredentials,
  ownRunnable,
  resolveSeatRunners,
  runnerKey,
  seatReceiptUsage,
  seatUsage,
  type SeatRunner,
  type SeatRunners,
} from '../lib/seat-providers';
import { MIN_COUNCIL_SEATS } from '../lib/seats';

import {
  buildProposalPrompt,
  buildDebatePrompt,
  buildVotePrompt,
  buildSynthesisPrompt,
  buildSynthesisReviewPrompt,
  parseVote,
  parseProposalSources,
  VoteSchema,
  resolveVoteTarget,
  selectCouncilModels,
  summarizeApproach,
  getProviderColor,
  validateCouncilConfig,
  buildCouncilMembersFromConfig,
  councilCandidateFrom,
  buildConversationContext,
  assignCouncilAngles,
  aggregateConfidence,
  unwrapWholeAnswerFence,
  splitCouncilAnswer,
  seatOf,
} from '../lib/council';
import type { ParsedProposalSource } from '../lib/council';
import { generateConversationTitle } from '../lib/title';
import { seatedMixinModels } from '../lib/mixin';
import { streamHub } from '../lib/stream-hub';
import { buildChatToolsAsync, createToolContext } from '../tools';
import { promptLocale, withSystemContext } from '../tools/prompt-contributors';
import { cleanAssistantText, minContextWindow, prepareAgentHistory } from '../lib/agent-turn';
import { recordUsageEvent } from '../lib/usage-events';
import { buildReceipt, type ReceiptUsage } from '../lib/run-receipt';
import { PrismaMemoryRepository, type PrismaMemoryClient } from '../lib/memory-prisma';
import { extractMemoriesFromExchange, persistExtractedMemories } from '../lib/memory-extractor';

const councilMemoryRepository = new PrismaMemoryRepository(prisma as unknown as PrismaMemoryClient);

function sendSSEError(res: Response, message: string) {
  res.write(`data: ${JSON.stringify({ type: 'turn.error', code: 'COUNCIL_ERROR', message })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: 'turn.done' })}\n\n`);
  res.end();
}

interface SearchLedgerEntry {
  query: string;
  results: ParsedProposalSource[];
  modelId: string;
  tookMs?: number;
}

interface CouncilExtractContext {
  messages: Message[];
  /** The winning seat's model and who runs it. */
  winner: { provider: string; modelId: string } | null;
  runners: SeatRunners;
  userId: string;
  conversationId?: string;
  incognito: boolean;
  preferences: Record<string, unknown>;
  log: AuthenticatedRequest['log'];
}

/**
 * Fire-and-forget memory extraction after a completed council turn. Uses the
 * winner model's provider/credential so we don't add a new provider selection
 * step to the critical path.
 */
function maybeExtractCouncilMemories(ctx: CouncilExtractContext): void {
  const memoryEnabled = ctx.preferences.memoryEnabled !== false;
  if (ctx.incognito || !memoryEnabled || !ctx.conversationId) return;

  const winner = ctx.winner;
  if (!winner) return;
  const runner = ctx.runners.get(runnerKey(winner));
  if (!runner) return;

  void (async () => {
    const extracted = await extractMemoriesFromExchange({
      provider: runner.provider,
      modelId: winner.modelId,
      apiKey: runner.apiKey,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      messages: ctx.messages,
      interfaceLanguage: ctx.preferences.interfaceLanguage,
    });

    await persistExtractedMemories({
      repository: councilMemoryRepository,
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      memories: extracted.memories,
      logger: ctx.log,
    });
  })().catch((err) => {
    ctx.log.warn({ err }, 'council memory extraction: unexpected failure');
  });
}

function normalizeIncognitoPreference(
  preferences: unknown
):
  | { ok: true; preferences: Record<string, unknown>; incognito: boolean }
  | { ok: false; error: string } {
  if (preferences === undefined || preferences === null) {
    return { ok: true, preferences: {}, incognito: false };
  }
  if (typeof preferences !== 'object' || Array.isArray(preferences)) {
    return { ok: false, error: "'preferences' must be an object" };
  }

  const normalized = preferences as Record<string, unknown>;
  if (normalized.incognito !== undefined && typeof normalized.incognito !== 'boolean') {
    return { ok: false, error: "'preferences.incognito' must be a boolean" };
  }

  return {
    ok: true,
    preferences: normalized,
    incognito: normalized.incognito === true,
  };
}

function collectSharedSources(ledger: SearchLedgerEntry[]): ParsedProposalSource[] {
  const seen = new Set<string>();
  const sources: ParsedProposalSource[] = [];
  for (const entry of ledger) {
    for (const r of entry.results) {
      const key = `${r.title}|${r.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push(r);
    }
  }
  return sources;
}

export async function handleCouncilRequest(
  req: AuthenticatedRequest,
  res: Response
): Promise<void> {
  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  try {
    let messages: Message[];
    let conversationId: string | undefined;
    let preferences: Record<string, unknown> | undefined;

    if (req.is('multipart/form-data')) {
      const parsed = await parseMultipartBody(req);
      if (!parsed.ok) {
        sendSSEError(res, parsed.error);
        return;
      }
      messages = parsed.messages;
      conversationId = parsed.conversationId;
      preferences = parsed.preferences;
    } else {
      messages = req.body.messages;
      conversationId = req.body.conversationId;
      preferences = req.body.preferences;
    }

    const normalized = normalizeIncognitoPreference(preferences);
    if (!normalized.ok) {
      sendSSEError(res, normalized.error);
      return;
    }
    preferences = normalized.preferences;
    const incognito = normalized.incognito;
    const userId = req.userId!;

    // Verify ownership
    if (!incognito && conversationId) {
      const existing = await prisma.conversation.findFirst({
        where: { id: conversationId, userId },
      });
      if (!existing) {
        sendSSEError(res, 'Conversation not found');
        return;
      }
    }

    if (!ensureValidMessages(messages, res)) return;

    const lastUserMsg = messages[messages.length - 1]?.content ?? '';

    // #6 — give the Council the chat it was dropped into: the prior turns as a
    // transcript (everything before the current question), and the same temporal
    // context the single chat gets (#4). The timezone arrives from the browser
    // via preferences; the system message is prepended to every council call.
    // Re-built after context compaction (agent core) inside the deliberation.
    let conversationHistory = buildConversationContext(messages.slice(0, -1));

    // The user's own keys: connected AND enabled providers (an «Inactivo»
    // provider never sits), narrowed to models whose adapter resolves.
    const credentials = await loadOwnCredentials(userId, (providerId, err) =>
      req.log.warn({ err, providerId }, 'Council: provider credential unavailable')
    );
    // The user's usable models (lib/model-availability: enabled provider x
    // active models x chat-capable).
    const scope = await loadUserModelScope(userId);
    const textModels = availableCapabilities(scope, (m) => ownRunnable(credentials, m));
    const autoModels = textModels;

    if (textModels.length === 0) {
      sendSSEError(
        res,
        scope.activeByProvider.size > 0
          ? 'No hay modelos de texto activos disponibles en los proveedores conectados. Revisa tus modelos activos en Ajustes.'
          : 'No hay modelos de texto disponibles en los proveedores conectados'
      );
      return;
    }

    // Build candidate list from registry for both auto-select and validation
    const candidateModels = textModels.map(councilCandidateFrom);
    const autoCandidates = autoModels.map(councilCandidateFrom);
    // Providers a hand-picked seat may name: the user's connected ones.
    const connectedProviderSet = new Set<string>(credentials.keys());

    // Try manual config first, fallback to auto-selection
    let councilModels: Array<
      import('../lib/council').CouncilCandidateModel & {
        tier: import('../lib/council').CouncilTier;
      }
    >;

    // The mesa's own seats (`preferences.councilModelIds`, "provider:modelId",
    // sent by the composer of a mesa seated on its own) win over the user's
    // default Council config when they still hold a valid Council.
    const mesaSeats = seatedMixinModels(preferences ?? {}, 'councilModelIds');
    const mesaValidation = mesaSeats
      ? validateCouncilConfig(mesaSeats, connectedProviderSet, textModels)
      : null;

    const userConfig = mesaValidation?.valid
      ? null
      : await prisma.councilConfig.findUnique({
          where: { userId },
        });

    if (mesaValidation?.valid) {
      councilModels = buildCouncilMembersFromConfig(mesaValidation.validModels, candidateModels);
    } else if (userConfig && userConfig.mode === 'manual' && userConfig.modelIds.length > 0) {
      const validation = validateCouncilConfig(
        userConfig.modelIds,
        connectedProviderSet,
        textModels
      );

      if (validation.valid) {
        councilModels = buildCouncilMembersFromConfig(validation.validModels, candidateModels);
      } else {
        req.log.warn(
          { error: validation.error, modelIds: userConfig.modelIds },
          'Council: manual config invalid, falling back to auto-selection'
        );
        councilModels = selectCouncilModels(autoCandidates, lastUserMsg);
      }
    } else {
      councilModels = selectCouncilModels(autoCandidates, lastUserMsg);
    }

    if (councilModels.length < MIN_COUNCIL_SEATS) {
      sendSSEError(
        res,
        'El Consejo necesita al menos 2 modelos de texto utilizables entre los proveedores conectados'
      );
      return;
    }

    // Who runs each seat: the user's key for its provider. Two seats of one
    // model share the runner.
    const runners = await resolveSeatRunners(userId, councilModels, credentials);
    const runnerOf = (m: { provider: string; modelId: string }): SeatRunner | undefined =>
      runners.get(runnerKey(m));

    // Shared ledger for web_search calls across the whole deliberation.
    const searchLedger: SearchLedgerEntry[] = [];

    // Assign angles cyclically to the selected council members.
    const angleAssignments = assignCouncilAngles(councilModels);

    // Build members list
    // `modelId` is the SEAT id (lib/seats.ts; the model id for a model's
    // first seat), `model` the real model.
    const members: CouncilMember[] = councilModels.map((m) => ({
      modelId: seatOf(m),
      model: m.modelId,
      provider: m.provider,
      displayName: m.displayName || m.modelId,
      color: getProviderColor(m.provider),
      tier: m.tier,
      angle: angleAssignments.get(seatOf(m)),
    }));

    // Persist the conversation + user message UP FRONT. A council deliberation
    // is long; if the client leaves mid-way we still keep their question and the
    // conversation, instead of losing everything until the final synthesis.
    let targetConversationId = incognito ? undefined : conversationId;
    const isNewConversation = !incognito && !targetConversationId;
    if (!incognito && !targetConversationId) {
      const conversation = await prisma.conversation.create({
        data: { userId, title: lastUserMsg.slice(0, 50) || 'Consejo', modelUsed: 'council' },
      });
      targetConversationId = conversation.id;
    }
    const lastUserAttachments = messages[messages.length - 1]?.attachments;
    // Image attachments routed to vision-capable members during the proposal
    // round. The deliberation (debate/vote/synthesis) then works on the text
    // proposals, which already incorporate what the vision models saw.
    const imageAttachments = (lastUserAttachments ?? []).filter((att) => att.type === 'image');
    if (!incognito && targetConversationId) {
      await prisma.message.create({
        data: {
          conversationId: targetConversationId,
          role: 'user',
          content: lastUserMsg,
          providerId: 'user',
          modelId: 'user',
          ...(lastUserAttachments?.length ? { attachments: lastUserAttachments as object } : {}),
        },
      });
    }

    // Decouple the deliberation from this connection (P.1): the request is just
    // the first subscriber. Disconnecting only detaches it — the council keeps
    // deliberating in the background and can be re-attached via
    // GET /chat/stream/:conversationId/live.
    const streamId = incognito ? `incognito-${randomUUID()}` : targetConversationId!;
    const session = streamHub.create(streamId, userId);
    streamHub.subscribe(session, res);
    req.on('close', () => streamHub.unsubscribe(session, res));
    const abortController = session.abort;
    const emit = (event: StreamEvent | Record<string, unknown>) =>
      streamHub.publish(session, event);

    // Tools + system prompt through the agent seams (apps/api/src/tools). Every
    // web_search lands in the shared ledger so later rounds can reuse sources.
    const toolkit = await buildChatToolsAsync(
      createToolContext({
        userId,
        mode: 'council',
        conversationId: targetConversationId,
        abortSignal: abortController.signal,
        preferences: preferences ?? {},
        emit: (event) => emit({ type: 'tool.event', ...event }),
        services: {
          onWebSearch: (query, result) => {
            searchLedger.push({
              query,
              results: result.results,
              modelId: 'unknown',
              tookMs: result.took_ms,
            });
          },
        },
        logger: req.log,
      })
    );
    const councilTools = Object.keys(toolkit.tools).length > 0 ? toolkit.tools : undefined;
    // Prepended to every council call: temporal context + tool guidance.
    const councilToolNames = Object.keys(toolkit.tools);
    let councilSystem = withSystemContext([], {
      mode: 'council',
      ...promptLocale(preferences),
      toolGuidance: toolkit.guidance,
    });

    // Wall-clock start of the deliberation.
    const deliberationStart = Date.now();

    // Run the (long) deliberation detached from the request. It never throws:
    // all failures route through the hub and end with streamHub.finish.
    void (async () => {
      try {
        // Emit turn.start
        if (incognito) {
          emit({
            type: 'turn.start',
            mode: 'council',
            incognito: true,
            streamId,
          } as Record<string, unknown>);
        } else {
          emit({
            type: 'turn.start',
            mode: 'council',
            conversationId: targetConversationId!,
          });
        }
        emit({ type: 'council.start', members, plannedRounds: 3 });
        emit(
          incognito
            ? { type: 'stream.created', streamId, incognito: true }
            : { type: 'conversation.created', conversationId: targetConversationId }
        );

        // Agent core: compact long histories against the smallest context
        // window in the council; the first member writes the summary, which
        // reaches every voice through the history-summary prompt block.
        {
          const lead = councilModels[0]!;
          const leadRunner = runnerOf(lead);
          const history = await prepareAgentHistory({
            prisma,
            userId,
            conversationId: targetConversationId,
            incognito,
            messages,
            contextWindow: minContextWindow(councilModels),
            summarizer: leadRunner
              ? { provider: leadRunner.provider, modelId: lead.modelId, apiKey: leadRunner.apiKey }
              : undefined,
            signal: abortController.signal,
            logger: req.log,
            onCompacted: (event) => emit(event as unknown as Record<string, unknown>),
          });
          if (history.compaction.action !== 'none') {
            conversationHistory = buildConversationContext(history.messages.slice(0, -1));
            councilSystem = withSystemContext([], {
              mode: 'council',
              ...promptLocale(preferences),
              toolGuidance: toolkit.guidance,
              historySummary: history.historySummary,
            });
          }
        }

        // Token accounting: the council burns real tokens across every round on
        // every member. UsageEvent records each provider call with its real
        // provider/model; the assistant message keeps the aggregate for history
        // compatibility without driving the usage dashboard.
        let totalInputTokens = 0;
        let totalOutputTokens = 0;
        // Every model call of the run, for its receipt (Recibo).
        const usages: ReceiptUsage[] = [];
        // One usage row per call, and one receipt row per SEAT.
        const accountUsage = async (
          seat: { provider: string; modelId: string; seatId?: string },
          response: Parameters<typeof seatUsage>[0]
        ) => {
          const source = seatUsage(response);
          totalInputTokens += source.inputTokens ?? 0;
          totalOutputTokens += source.outputTokens ?? 0;
          usages.push(
            seatReceiptUsage(source, {
              seatId: seat.seatId,
              angle: seat.seatId ? angleAssignments.get(seat.seatId) : undefined,
            })
          );
          await recordUsageEvent(userId, 'council', source, req.log);
        };
        // ========== RONDA 1: PROPUESTAS (paralelo) ==========
        emit({ type: 'round.start', round: 1, kind: 'proposals' });

        const proposals = new Map<string, { content: string; approachLabel: string }>();
        const proposalSources = new Map<string, ParsedProposalSource[]>();
        const proposalReasoning = new Map<string, string>();

        await Promise.all(
          councilModels.map(async (model) => {
            const seat = seatOf(model);
            const runner = runnerOf(model);
            if (!runner) return;

            try {
              const angle = angleAssignments.get(seat);
              // Route the user's image attachments to vision-capable members so
              // they actually SEE it; text-only members get a notice instead so
              // they don't poison the deliberation claiming "no image attached".
              const canSeeImages = !!model.attachment && imageAttachments.length > 0;
              const prompt = buildProposalPrompt(
                lastUserMsg,
                seat,
                conversationHistory,
                angle,
                canSeeImages ? 0 : imageAttachments.length
              );
              const userMessage: Message = canSeeImages
                ? { role: 'user', content: prompt, attachments: imageAttachments }
                : { role: 'user', content: prompt };
              const response = await runner.provider.chat(
                {
                  messages: [...councilSystem, userMessage],
                  model: model.modelId,
                },
                runner.apiKey,
                abortController.signal,
                // Council models can independently decide to invoke web_search
                // when the user asks for current data. Calls are recorded in the
                // shared ledger so later rounds can reuse the sources.
                councilTools
              );

              await accountUsage({ ...model, seatId: seat }, response);
              response.content = cleanAssistantText(response.content, councilToolNames);
              proposals.set(seat, {
                content: response.content,
                approachLabel: summarizeApproach(response.content),
              });

              const sources = parseProposalSources(response.content);
              if (sources.length) {
                proposalSources.set(seat, sources);
              }

              if (response.reasoning) {
                proposalReasoning.set(seat, response.reasoning);
                emit({
                  type: 'voice.reasoning',
                  modelId: seat,
                  reasoning: response.reasoning,
                } as Record<string, unknown>);
              }

              emit({
                type: 'voice.proposal',
                modelId: seat,
                model: model.modelId,
                round: 1,
                approachLabel: summarizeApproach(response.content),
                proposalText: response.content,
                status: 'complete',
                angle,
                sources: sources.length ? sources : undefined,
                reasoning: response.reasoning,
              } as Record<string, unknown>);
            } catch (err) {
              req.log.error({ err, modelId: model.modelId, seat }, 'Council: proposal failed');
              emit({
                type: 'voice.error',
                modelId: seat,
                code: 'PROPOSAL_FAILED',
                message: err instanceof Error ? err.message : 'Unknown error',
              });
            }
          })
        );

        if (proposals.size === 0) {
          emit({
            type: 'turn.error',
            code: 'COUNCIL_ERROR',
            message: 'Ningún modelo pudo generar una propuesta',
          });
          streamHub.finish(session, 'error');
          return;
        }
        // Who keeps deliberating: the seats that proposed.
        const sitting = councilModels.filter((m) => proposals.has(seatOf(m)));

        // Merge any sources parsed from proposals into the shared ledger.
        for (const [modelId, sources] of proposalSources.entries()) {
          searchLedger.push({ query: 'inline-proposal', results: sources, modelId });
        }
        const sharedSources = collectSharedSources(searchLedger);

        emit({ type: 'round.end', round: 1 });

        // ========== RONDA 2: DEBATE (paralelo) ==========
        emit({ type: 'round.start', round: 2, kind: 'debate' });

        const debates = new Map<string, string>();
        const allProposals = Array.from(proposals.entries()).map(([modelId, p]) => ({
          modelId,
          content: p.content,
        }));

        await Promise.all(
          sitting.map(async (model) => {
            const seat = seatOf(model);
            const runner = runnerOf(model);
            if (!runner) return;

            try {
              const prompt = buildDebatePrompt(lastUserMsg, seat, allProposals, sharedSources);
              const response = await runner.provider.chat(
                {
                  messages: [...councilSystem, { role: 'user', content: prompt }],
                  model: model.modelId,
                },
                runner.apiKey,
                abortController.signal,
                // Debate can also trigger web_search if a model wants to verify
                // a factual claim made by another member.
                councilTools
              );

              await accountUsage({ ...model, seatId: seat }, response);
              debates.set(seat, response.content);

              emit({
                type: 'voice.debate',
                modelId: seat,
                round: 2,
                debateText: response.content,
                status: 'complete',
              });
            } catch (err) {
              req.log.error({ err, modelId: model.modelId, seat }, 'Council: debate failed');
            }
          })
        );

        emit({ type: 'round.end', round: 2 });

        // ========== RONDA 3: VOTO (paralelo) ==========
        emit({ type: 'round.start', round: 3, kind: 'vote' });

        const votes = new Map<
          string,
          {
            targetModelId: string;
            reason: string;
            improvement: string;
            confidence?: 'high' | 'medium' | 'low';
            risk?: string;
          }
        >();
        const availableModelIds = allProposals.map((proposal) => proposal.modelId);

        await Promise.all(
          sitting.map(async (model) => {
            const seat = seatOf(model);
            const runner = runnerOf(model);
            if (!runner) return;
            // A seat never votes for itself: its own proposal is not offered.
            const others = allProposals.filter((p) => p.modelId !== seat);
            if (others.length === 0) return;

            try {
              const debateSummary = debates.get(seat) || '';
              const prompt = buildVotePrompt(lastUserMsg, seat, others, debateSummary);
              const voteRequest = {
                messages: [...councilSystem, { role: 'user' as const, content: prompt }],
                model: model.modelId,
              };

              // Primary: native structured output (the model returns a typed
              // {vote, reason, improvement, confidence, risk}). Fallback: text +
              // regex parse, so a provider/model that can't honor object mode
              // still casts a vote. Voting is a decision over existing
              // proposals, so no web_search tool is offered here.
              let parsed: {
                vote: string;
                reason: string;
                improvement: string;
                confidence?: 'high' | 'medium' | 'low';
                risk?: string;
              } | null = null;
              try {
                const structured = await runner.provider.chatStructured(
                  voteRequest,
                  VoteSchema,
                  runner.apiKey,
                  abortController.signal
                );
                await accountUsage({ ...model, seatId: seat }, structured);
                parsed = structured.object;
              } catch (structErr) {
                req.log.warn(
                  { err: structErr, modelId: model.modelId, seat },
                  'Council: structured vote failed, falling back to text parse'
                );
                const response = await runner.provider.chat(
                  voteRequest,
                  runner.apiKey,
                  abortController.signal
                );
                await accountUsage({ ...model, seatId: seat }, response);
                const textParsed = parseVote(response.content);
                if (textParsed) {
                  parsed = {
                    vote: textParsed.vote,
                    reason: textParsed.reason,
                    improvement: textParsed.improvement,
                    confidence: textParsed.confidence,
                    risk: textParsed.risk,
                  };
                }
              }

              // Resolved against every seat, so a vote for itself is recognised
              // as such (and dropped) instead of matching a sibling seat.
              const target = parsed ? resolveVoteTarget(parsed.vote, availableModelIds) : null;
              const resolvedTarget = target === seat ? null : target;
              if (parsed && resolvedTarget) {
                votes.set(seat, {
                  targetModelId: resolvedTarget,
                  reason: parsed.reason,
                  improvement: parsed.improvement,
                  confidence: parsed.confidence,
                  risk: parsed.risk,
                });

                const voteType = resolvedTarget === seat ? 'for' : 'changed';

                emit({
                  type: 'vote.cast',
                  modelId: seat,
                  vote: voteType,
                  targetModelId: resolvedTarget,
                  reason: parsed.reason,
                  improvement: parsed.improvement,
                  confidence: parsed.confidence,
                  risk: parsed.risk,
                } as Record<string, unknown>);
              }
            } catch (err) {
              req.log.error({ err, modelId: model.modelId, seat }, 'Council: vote failed');
            }
          })
        );

        // Calculate winner
        const voteCounts = new Map<string, number>();
        for (const [, vote] of votes) {
          voteCounts.set(vote.targetModelId, (voteCounts.get(vote.targetModelId) || 0) + 1);
        }

        const seatById = (id: string) => councilModels.find((m) => seatOf(m) === id);
        let winnerModelId = allProposals[0]?.modelId || seatOf(councilModels[0]!) || '';
        let maxVotes = 0;
        for (const [modelId, count] of voteCounts) {
          if (count > maxVotes) {
            maxVotes = count;
            winnerModelId = modelId;
            continue;
          }

          if (count === maxVotes && winnerModelId) {
            const currentWinner = seatById(winnerModelId);
            const challenger = seatById(modelId);
            const currentWinnerTier = currentWinner?.tier === 'strong' ? 1 : 0;
            const challengerTier = challenger?.tier === 'strong' ? 1 : 0;

            if (challengerTier > currentWinnerTier) {
              winnerModelId = modelId;
            }
          }
        }

        const totalProposals = allProposals.length;
        const tallyFor = maxVotes;
        const tallyTotal = totalProposals;
        const consensus = tallyFor === tallyTotal && tallyTotal > 0;
        const aggregatedConfidence = aggregateConfidence(
          Array.from(votes.values()).map((v) => v.confidence)
        );

        emit({
          type: 'council.decision',
          winnerModelId,
          tally: { for: tallyFor, total: tallyTotal },
          consensus,
          confidence: aggregatedConfidence,
        } as Record<string, unknown>);

        // ========== SÍNTESIS: Respuesta ganadora ==========
        const winnerProposal = proposals.get(winnerModelId);
        const allVotes = Array.from(votes.entries()).map(([modelId, v]) => ({
          modelId,
          vote: v.targetModelId,
          reason: v.reason,
          improvement: v.improvement,
          confidence: v.confidence,
          risk: v.risk,
        }));

        let synthesisAnswer = '';
        let synthesisWriter: (typeof councilModels)[number] | null = null;

        if (winnerProposal) {
          const synthesisPrompt = buildSynthesisPrompt(
            lastUserMsg,
            winnerModelId,
            winnerProposal.content,
            allVotes,
            allProposals,
            conversationHistory,
            sharedSources
          );

          // The winner writes the synthesis; when it fails, the next seat
          // that proposed takes over.
          const winnerSeat = seatById(winnerModelId) ?? councilModels[0]!;
          const writers = [winnerSeat, ...sitting.filter((m) => seatOf(m) !== seatOf(winnerSeat))];

          let wrote = false;
          for (const synthesisModel of writers) {
            const runner = runnerOf(synthesisModel);
            if (!runner) continue;
            const writerSeat = { ...synthesisModel, seatId: seatOf(synthesisModel) };
            try {
              const response = await runner.provider.chat(
                {
                  messages: [...councilSystem, { role: 'user', content: synthesisPrompt }],
                  model: synthesisModel.modelId,
                },
                runner.apiKey,
                abortController.signal,
                // Synthesis may also invoke web_search if the model needs
                // more context than the deliberation provided.
                councilTools
              );

              await accountUsage(writerSeat, response);
              synthesisAnswer = unwrapWholeAnswerFence(response.content);
              synthesisWriter = synthesisModel;
              wrote = true;

              // Second-pass review: ask the winner to verify it incorporated
              // all suggested improvements. Keep it short and deterministic.
              const improvements = allVotes.map((v) => v.improvement).filter(Boolean);
              if (improvements.length > 0) {
                try {
                  const reviewPrompt = buildSynthesisReviewPrompt(synthesisAnswer, improvements);
                  const reviewResponse = await runner.provider.chat(
                    {
                      messages: [...councilSystem, { role: 'user', content: reviewPrompt }],
                      model: synthesisModel.modelId,
                    },
                    runner.apiKey,
                    abortController.signal
                  );
                  await accountUsage(writerSeat, reviewResponse);
                  if (reviewResponse.content.trim()) {
                    synthesisAnswer = unwrapWholeAnswerFence(reviewResponse.content);
                  }
                } catch (reviewErr) {
                  req.log.warn(
                    { err: reviewErr },
                    'Council: second-pass synthesis review failed, keeping first draft'
                  );
                }
              }

              // Stream the synthesis response token by token
              const tokens = synthesisAnswer.split(/(\s+)/);
              for (const token of tokens) {
                if (abortController.signal.aborted) break;
                emit({ type: 'council.answer.delta', textDelta: token });
              }

              // `summary`: the decision in 1–3 sentences (the frame's
              // «Síntesis»); older clients ignore it.
              emit({
                type: 'council.answer.done',
                summary: splitCouncilAnswer(synthesisAnswer).summary,
              });
              break;
            } catch (err) {
              req.log.error({ err }, 'Council: synthesis failed');
              break;
            }
          }
          if (!wrote) {
            emit({
              type: 'turn.error',
              code: 'SYNTHESIS_FAILED',
              message: 'Failed to synthesize final answer',
            });
          }
        }

        const deliberationMs = Date.now() - deliberationStart;
        const receipt = buildReceipt(usages, deliberationMs);
        const webSearchCount = searchLedger.length;
        const finalAnswer = unwrapWholeAnswerFence(
          cleanAssistantText(synthesisAnswer, councilToolNames) ||
            winnerProposal?.content ||
            'No se pudo generar una respuesta'
        );

        if (!incognito && targetConversationId) {
          // Conversation + user message were persisted before deliberation.
          const assistantMessage = await prisma.message.create({
            data: {
              conversationId: targetConversationId,
              role: 'assistant',
              content: finalAnswer,
              providerId: 'council',
              // The real model of the winning seat (the turn keeps the seat id).
              modelId: seatById(winnerModelId)?.modelId ?? winnerModelId,
              inputTokens: totalInputTokens || null,
              outputTokens: totalOutputTokens || null,
              tokensUsed: totalInputTokens + totalOutputTokens || null,
              latencyMs: deliberationMs,
              receipt: receipt as object,
            },
          });

          await prisma.councilTurn.create({
            data: {
              messageId: assistantMessage.id,
              conversationId: targetConversationId,
              winnerModelId,
              tallyFor,
              tallyTotal,
              consensus,
              answer: finalAnswer,
              confidence: aggregatedConfidence,
              deliberationMs,
              searchSources: sharedSources.length
                ? (sharedSources as unknown as object)
                : undefined,
              voices: {
                create: members
                  .filter((member) => proposals.has(member.modelId))
                  .map((member) => ({
                    modelId: member.modelId,
                    provider: member.provider,
                    displayName: member.displayName,
                    angle: angleAssignments.get(member.modelId) ?? null,
                    approachLabel:
                      proposals.get(member.modelId)?.approachLabel ||
                      summarizeApproach(proposals.get(member.modelId)?.content || ''),
                    vote:
                      member.modelId === winnerModelId
                        ? 'for'
                        : votes.get(member.modelId)?.targetModelId === winnerModelId
                          ? 'for'
                          : 'changed',
                    proposalText: proposals.get(member.modelId)?.content,
                    sources: proposalSources.has(member.modelId)
                      ? (proposalSources.get(member.modelId) as unknown as object)
                      : undefined,
                    debateText: debates.get(member.modelId) ?? null,
                    targetModelId: votes.get(member.modelId)?.targetModelId ?? null,
                    voteReason: votes.get(member.modelId)?.reason ?? null,
                    voteImprovement: votes.get(member.modelId)?.improvement ?? null,
                    confidence: votes.get(member.modelId)?.confidence ?? null,
                    risk: votes.get(member.modelId)?.risk ?? null,
                    reasoning: proposalReasoning.get(member.modelId) ?? null,
                  })),
              },
            },
          });
        }

        req.log.info(
          {
            userId,
            conversationId: targetConversationId,
            winnerModelId,
            members: members.length,
            deliberationMs,
            webSearchCount,
            confidence: aggregatedConfidence,
            consensus,
          },
          'Council: deliberation complete'
        );

        // Generate a readable title for brand-new conversations, using the winner's
        // model and the synthesized answer.
        if (!incognito && targetConversationId && isNewConversation && synthesisAnswer.trim()) {
          const titleModel = synthesisWriter ?? seatById(winnerModelId) ?? councilModels[0]!;
          const titleRunner = runnerOf(titleModel);
          if (titleRunner) {
            const title = await generateConversationTitle(
              titleRunner.provider,
              titleModel.modelId,
              titleRunner.apiKey,
              lastUserMsg,
              synthesisAnswer,
              abortController.signal
            );
            if (title) {
              await prisma.conversation.update({
                where: { id: targetConversationId },
                data: { title },
              });
              emit({ type: 'title.updated', conversationId: targetConversationId, title });
            }
          }
        }

        // Final event
        emit({ type: 'run.receipt', receipt });
        emit({ type: 'turn.done' });
        emit(
          incognito
            ? { streamId, incognito: true, isFinished: true }
            : { conversationId: targetConversationId, isFinished: true }
        );
        streamHub.finish(session, 'done');

        maybeExtractCouncilMemories({
          messages,
          winner: synthesisWriter ?? seatById(winnerModelId) ?? null,
          runners,
          userId,
          conversationId: targetConversationId,
          incognito,
          preferences,
          log: req.log,
        });
      } catch (err) {
        req.log.error({ err }, 'Council: deliberation failed');
        emit({
          type: 'turn.error',
          code: 'COUNCIL_ERROR',
          message: err instanceof Error ? err.message : 'Council failed',
        });
        streamHub.finish(session, 'error');
      }
      // Never leave the session running without a terminal event.
    })().finally(() => streamHub.settle(session));
  } catch (err) {
    req.log.error({ err }, 'Council: fatal error');
    if (!res.writableEnded) {
      sendSSEError(res, err instanceof Error ? err.message : 'Council failed');
    }
  }
}

const router = Router();
router.post('/council', authMiddleware, uploadFiles, handleCouncilRequest);
export default router;
