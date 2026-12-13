import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { activityLabel, formatElapsed } from '../../lib/tool-labels';
import { ActivityLine, ANNOUNCE_EVERY_MS } from './ActivityLine';

const t = i18n.getFixedT('en') as never;
const es = i18n.getFixedT('es') as never;

describe('activity labels (never raw tool ids)', () => {
  it('thinking until there is text, then writing', () => {
    expect(activityLabel([], false, es)).toBe('Pensando');
    expect(activityLabel([], true, es)).toBe('Escribiendo la respuesta');
  });

  it('the call in flight, in plain words', () => {
    expect(activityLabel([{ name: 'web_search', args: {} }], false, es)).toBe('Buscando fuentes');
    expect(
      activityLabel(
        [{ name: 'create_file', args: { filename: 'ensayo-memes.pdf' }, preparing: true }],
        false,
        es
      )
    ).toBe('Redactando ensayo-memes.pdf');
    expect(activityLabel([{ name: 'create_file', args: {} }], false, es)).toBe(
      'Redactando el documento'
    );
    expect(
      activityLabel(
        [{ name: 'read_file', args: { id: 'f1' } }],
        false,
        es,
        new Map([['f1', 'informe.pdf']])
      )
    ).toBe('Leyendo informe.pdf');
    expect(activityLabel([{ name: 'read_file', args: { id: 'zz' } }], false, es)).toBe(
      'Leyendo el archivo'
    );
    expect(activityLabel([{ name: 'mcp__crm__update_contact', args: {} }], false, es)).toBe(
      'Usando Update contact'
    );
    expect(
      activityLabel(
        [{ name: 'mcp__crm__delete', args: {}, events: [{ name: 'approval.request' }] }],
        false,
        es
      )
    ).toBe('Esperando tu permiso');
    expect(activityLabel([{ name: 'fetch_weather_now', args: {} }], false, t)).toBe(
      'Using Fetch weather now'
    );
  });

  it('finished calls and bookkeeping are not the current activity', () => {
    expect(
      activityLabel(
        [
          { name: 'web_search', args: {}, result: { results: [] } },
          { name: 'todo_write', args: {} },
        ],
        true,
        es
      )
    ).toBe('Escribiendo la respuesta');
  });

  it('elapsed time reads «12 s» / «1 min 05 s»', () => {
    expect(formatElapsed(12, es)).toBe('12 s');
    expect(formatElapsed(65, es)).toBe('1 min 05 s');
  });
});

describe('ActivityLine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the activity and its elapsed time; the timer restarts when it changes', () => {
    const { rerender } = render(<ActivityLine label="Thinking" />);
    const card = screen.getByTestId('activity');
    expect(card).toHaveTextContent('Thinking');
    expect(card).not.toHaveTextContent(/\d+ s/);
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(card).toHaveTextContent('Thinking· 12 s');
    rerender(<ActivityLine label="Looking for sources" />);
    expect(card).toHaveTextContent('Looking for sources');
    expect(card).not.toHaveTextContent(/\d+ s/);
  });

  it('screen readers hear the activity (throttled), never the ticking seconds', () => {
    const { rerender } = render(<ActivityLine label="Thinking" />);
    const live = screen.getByRole('status');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveTextContent('Thinking');
    // The visible text (with the seconds) is hidden from assistive tech.
    expect(document.querySelector('.activity__time')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(document.querySelector('.activity__time')).toHaveAttribute('aria-hidden', 'true');
    expect(live).toHaveTextContent(/^Thinking$/);
    // Quick hops between activities are announced at most once per window.
    rerender(<ActivityLine label="Looking for sources" />);
    rerender(<ActivityLine label="Reading the file" />);
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_EVERY_MS);
    });
    expect(live).toHaveTextContent('Reading the file');
  });
});
