import { describe, expect, it } from 'vitest';
import {
  apiUrl,
  arcDash,
  formatElapsed,
  isImagineEvent,
  parseImagineState,
  seatPoint,
  teamView,
} from './imagine';
import { buildPrefs } from '../hooks/useChatActions';
import { modeFlags, modeFromProvider } from './modes';
import { messageSeats } from './seating';

const raw = {
  projectId: 'p1',
  title: 'T',
  slug: 't',
  phase: 'build',
  team: [
    { role: 'build', status: 'run', line: 'Escribiendo' },
    {
      role: 'plan',
      status: 'done',
      line: 'Plan de 3 pasos',
      model: { provider: 'anthropic', modelId: 'x' },
    },
    { role: 'bogus', status: 'run' },
  ],
  plan: [{ text: 'a', status: 'done' }, { text: 'b', status: 'weird' }, { nope: 1 }],
  reviewRounds: 1,
  returned: 2,
  version: 2,
  change: { role: 'build', text: 'Cambió', at: 5 },
  files: [{ path: 'index.html', size: 3 }],
  followUps: [],
  startedAt: 0,
  durationMs: 1000,
  publish: null,
};

describe('Imagine state', () => {
  it('parses a snapshot: always the five seats in role order, unknown values dropped', () => {
    const s = parseImagineState(raw)!;
    expect(s.team.map((x) => x.role)).toEqual(['plan', 'design', 'build', 'review', 'publish']);
    expect(s.team[0]).toMatchObject({ status: 'done', model: { provider: 'anthropic' } });
    expect(s.team[1]!.status).toBe('wait');
    expect(s.team[2]!.status).toBe('run');
    expect(s.plan).toEqual([
      { text: 'a', status: 'done' },
      { text: 'b', status: 'pending' },
    ]);
    expect(parseImagineState({ projectId: 'p', team: [], phase: 'nope' })).toBeNull();
    expect(parseImagineState(null)).toBeNull();
  });

  it('team view per DS state', () => {
    const s = parseImagineState(raw)!;
    expect(teamView(s, true)).toBe('review');
    expect(teamView({ ...s, reviewRounds: 0 }, true)).toBe('running');
    expect(teamView({ ...s, phase: 'done' }, false)).toBe('done');
    expect(teamView({ ...s, phase: 'failed' }, false)).toBe('failed');
    // A run that stopped mid-way (no live stream) reads as stopped.
    expect(teamView(s, false)).toBe('stopped');
  });

  it('ring geometry matches ImagineEquipo (r 64 of 160, seats every 72° from the top)', () => {
    expect(seatPoint(0)).toEqual({ x: 80, y: 16 });
    expect(seatPoint(2).x).toBeCloseTo(117.6, 1);
    expect(seatPoint(2).y).toBeCloseTo(131.8, 1);
    const a = arcDash(1);
    expect(a.dasharray.split(' ').map(Number)[0]).toBeCloseTo(66.42, 1);
    expect(a.dashoffset).toBeCloseTo(-87.42, 1);
  });

  it('elapsed time reads like the DS: «12 s», «1 min 20 s», «6 min», «1 h 5 min»', () => {
    expect(formatElapsed(12_000)).toBe('12 s');
    expect(formatElapsed(80_000)).toBe('1 min 20 s');
    expect(formatElapsed(6 * 60_000 + 12_000)).toBe('6 min');
    expect(formatElapsed(65 * 60_000)).toBe('1 h 5 min');
  });

  it('events, URLs, mode wiring', () => {
    expect(isImagineEvent({ type: 'imagine.member' })).toBe(true);
    expect(isImagineEvent({ type: 'mixin.member' })).toBe(false);
    expect(apiUrl('/imagine/p/x/v/1/t/')).toBe('/api/imagine/p/x/v/1/t/');
    expect(apiUrl('data:text/html,hi')).toBe('data:text/html,hi');
    expect(modeFromProvider('imagine')).toBe('imagine');
    expect(modeFlags('imagine')).toMatchObject({ imagineMode: true, multiMode: false });
    const prefs = buildPrefs({
      selectedModel: 'openai:gpt-5',
      multiMode: false,
      mixinMode: false,
      imagineMode: true,
      incognito: false,
      effortSpec: null,
      selectedEffort: 'default',
    });
    expect(prefs.imagineMode).toBe(true);
    // The team picks its own models (Auto per role): a fixed model is not forced.
    expect(prefs.forceModel).toBeUndefined();
    // The team is not a «seat» of the mesa's signature.
    expect(messageSeats([{ role: 'assistant', provider: 'imagine', model: 'imagine' }])).toEqual(
      []
    );
  });
});
