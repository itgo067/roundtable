import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Anillo } from './Anillo';
import { FirmaDeMesa, firmaArcs } from './FirmaDeMesa';
import { voiceColor, voiceOf } from './voices';

const C = 2 * Math.PI * 30;

describe('voiceOf (fixed voice per model family)', () => {
  it('maps the five families, by model id first and provider second', () => {
    expect(voiceOf('claude-sonnet-4-5', 'anthropic')).toBe(1);
    expect(voiceOf('anthropic/claude-3.5-haiku', 'openrouter')).toBe(1);
    expect(voiceOf('gpt-4o', 'openai')).toBe(2);
    expect(voiceOf('o3-mini', 'openai')).toBe(2);
    expect(voiceOf('gemini-2.5-pro', 'google')).toBe(3);
    expect(voiceOf('llama-4-maverick', 'groq')).toBe(4);
    expect(voiceOf('deepseek-chat', 'deepseek')).toBe(5);
    expect(voiceOf('openai:gpt-5')).toBe(2);
    expect(voiceOf(null, 'anthropic')).toBe(1);
  });

  it('never depends on the seat order, and other families rotate by name', () => {
    const v = voiceOf('mistral-large-latest', 'mistral');
    expect(voiceOf('mistral-small', 'mistral')).toBe(v);
    expect(v).toBeGreaterThanOrEqual(1);
    expect(v).toBeLessThanOrEqual(5);
  });

  it('paints with the refined voice tokens (lib/voices is the one source)', () => {
    expect(voiceColor(1)).toBe('var(--voice-1)');
    expect(voiceColor(5)).toBe('var(--voice-5)');
  });
});

describe('FirmaDeMesa', () => {
  const seats = [
    { modelId: 'claude-sonnet-4-5', provider: 'anthropic', weight: 3 },
    { modelId: 'gpt-5', provider: 'openai', weight: 1 },
  ];

  it('is reproducible from the mesa id and differs between mesas', () => {
    expect(firmaArcs('mesa-1', seats)).toEqual(firmaArcs('mesa-1', seats));
    expect(firmaArcs('mesa-1', seats)).not.toEqual(firmaArcs('mesa-2', seats));
  });

  it('a single model is an almost closed ring in its voice', () => {
    const [arc, ...rest] = firmaArcs('m', [{ modelId: 'gemini-2.5-pro', weight: 4 }]);
    expect(rest).toHaveLength(0);
    expect(arc!.voice).toBe(3);
    expect(arc!.length).toBeGreaterThan(C - 6);
  });

  it('one arc per model, proportional to its weight', () => {
    const arcs = firmaArcs('m', seats);
    expect(arcs.map((a) => a.voice).sort()).toEqual([1, 2]);
    const claude = arcs.find((a) => a.voice === 1)!;
    const gpt = arcs.find((a) => a.voice === 2)!;
    expect(claude.length / gpt.length).toBeCloseTo(3, 1);
  });

  it('renders shape only: arcs + the cobalt stake, hidden from assistive tech', () => {
    const { container } = render(<FirmaDeMesa seed="m" seats={seats} />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg.querySelectorAll('circle[data-voice]')).toHaveLength(2);
    expect(svg.querySelector('.firma__stake')).not.toBeNull();
    expect(svg.textContent).toBe('');
  });

  it('a mesa without answers yet is an empty ring', () => {
    const { container } = render(<FirmaDeMesa seed="m" seats={[]} />);
    expect(container.querySelector('.firma__empty')).not.toBeNull();
  });
});

describe('Anillo', () => {
  it('paints done, current and pending steps and says it in words', () => {
    const { container } = render(<Anillo steps={5} done={2} state="running" />);
    const kinds = [...container.querySelectorAll('.anillo__seg')].map((c) =>
      c.getAttribute('data-kind')
    );
    expect(kinds).toEqual(['done', 'done', 'cur', 'todo', 'todo']);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(container.textContent).toBe('2 of 5 steps');
  });

  it('breaks in danger on the failed step and closes with a check when done', () => {
    const failed = render(<Anillo steps={4} done={3} state="failed" />);
    expect(failed.container.querySelector('[data-kind="fail"]')).not.toBeNull();
    const done = render(<Anillo steps={4} done={4} state="done" label={null} />);
    expect(done.container.querySelector('.anillo__check')).not.toBeNull();
    expect(done.container.querySelector('.sr-only')).toBeNull();
  });

  it('paused: nothing in cobalt', () => {
    const { container } = render(<Anillo steps={3} done={1} state="paused" />);
    expect(container.querySelector('[data-kind="cur"]')).toBeNull();
  });
});
