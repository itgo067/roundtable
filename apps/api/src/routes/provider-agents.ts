import { Router } from 'express';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { computerClient } from '../lib/computer/provider';
import { wakeComputer } from '../lib/computer/service';
import {
  agentClisEnabled,
  detectAgents,
  isCliAgentId,
} from '../imagine/factory/runtime/cli-agents';

/**
 * «Agentes de tu computadora» in Providers (openspec/changes/use-your-agent):
 * the coding-agent CLIs in the person's computer, each asked for its own
 * sign-in status, and a switch per agent. The orchestrator decides who builds
 * and who reviews; Roundtable never touches the agents' credentials. Off
 * unless the instance sets IMAGINE_AGENT_CLIS (desktop / self-host).
 *
 *   GET /providers/agents[?wake=1]  -> { enabled, computer, agents: [{ id, label, installed, signedIn, on }] }
 *   PUT /providers/agents/:id       { on: boolean } -> { id, on }
 */
const router = Router();

router.get('/', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  if (!agentClisEnabled()) {
    res.json({ enabled: false, computer: 'none', agents: [] });
    return;
  }
  const prefs = await prisma.factoryAgentPrefs.findUnique({ where: { userId } });
  const on = new Set(prefs?.enabled ?? []);
  const computer = computerClient();
  if (!computer) {
    res.json({ enabled: true, computer: 'none', agents: [] });
    return;
  }
  try {
    const st = await computer.state(userId);
    if (st.state !== 'running') {
      if (req.query.wake !== '1') {
        res.json({ enabled: true, computer: 'asleep', agents: [] });
        return;
      }
      await wakeComputer(userId);
    }
    const agents = (await detectAgents(computer, userId)).map((a) => ({ ...a, on: on.has(a.id) }));
    res.json({ enabled: true, computer: 'running', agents });
  } catch (err) {
    req.log?.warn({ err: String(err) }, 'providers: agent detection failed');
    res.json({ enabled: true, computer: 'unavailable', agents: [] });
  }
});

router.put('/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const id = req.params.id ?? '';
  if (!agentClisEnabled()) {
    res.status(404).json({ error: 'not_enabled' });
    return;
  }
  const want = (req.body ?? {}) as { on?: unknown };
  if (!isCliAgentId(id) || typeof want.on !== 'boolean') {
    res.status(400).json({ error: 'invalid_agent' });
    return;
  }
  const prefs = await prisma.factoryAgentPrefs.findUnique({ where: { userId } });
  const set = new Set(prefs?.enabled ?? []);
  if (want.on) set.add(id);
  else set.delete(id);
  const enabled = [...set].filter(isCliAgentId).sort();
  await prisma.factoryAgentPrefs.upsert({
    where: { userId },
    create: { userId, enabled },
    update: { enabled },
  });
  res.json({ id, on: want.on });
});

export default router;
