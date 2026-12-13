import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ActivityItem } from '../../lib/conversation-feed';
import { MesaCard } from './MesaCard';
import { bucketOf } from './MesasBrowser';
import { needsTitle } from '../../lib/mesa-titles';

const feed = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('../../hooks/useConversationFeed', () => ({
  useConversationFeed: () => ({
    items: feed.items,
    loading: false,
    loadingMore: false,
    error: false,
    hasMore: false,
    refresh: vi.fn(),
    loadMore: vi.fn(),
  }),
}));
const { default: MesasPage } = await import('../../pages/MesasPage');

function item(over: Partial<ActivityItem>): ActivityItem {
  return {
    id: 'x',
    title: 'Mesa',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode: 'single',
    running: false,
    status: 'done',
    needs: null,
    request: null,
    answer: null,
    model: { provider: null, id: null },
    results: [],
    plan: null,
    council: null,
    suggestion: null,
    counts: { files: 0, reminders: 0 },
    ...over,
  };
}

const rich = item({
  id: 'week',
  title: 'Prepara mi semana',
  results: [
    {
      name: 'create_file',
      result: { id: 'd', filename: 'propuesta.pdf', format: 'pdf', size: 1 },
    },
    {
      name: 'web_search',
      result: { results: [{ url: 'https://a.com' }, { url: 'https://b.com' }] },
    },
  ],
  counts: { files: 1, reminders: 0 },
});
const hola = item({ id: 'hola', title: 'Hola' });
const asks = item({
  id: 'q',
  title: 'Viaje',
  status: 'needs_you',
  needs: { kind: 'question', text: '¿Cuándo?' },
  mode: 'council',
});

describe('Mesa cards', () => {
  it('carry the mesa signature: one arc per model that sat at it', () => {
    const { container } = render(
      <MemoryRouter>
        <MesaCard
          item={item({
            id: 'c',
            seats: [
              { modelId: 'claude-sonnet-4-5', provider: 'anthropic', weight: 2 },
              { modelId: 'gpt-5', provider: 'openai', weight: 1 },
            ],
          })}
        />
        <MesaCard
          item={item({
            id: 'old',
            model: { provider: 'google', id: 'gemini-2.5-pro' },
          })}
        />
      </MemoryRouter>
    );
    const firmas = container.querySelectorAll('.mesa-card__firma');
    expect(firmas).toHaveLength(2);
    expect(firmas[0]!.querySelectorAll('circle[data-voice]')).toHaveLength(2);
    // An older API without seats: the last answer's model is the seat.
    expect(firmas[1]!.querySelector('circle[data-voice="3"]')).not.toBeNull();
  });

  it('show the artifacts strip (document tile, sources), state and mode', () => {
    render(
      <MemoryRouter>
        <MesaCard item={rich} />
        <MesaCard item={asks} />
      </MemoryRouter>
    );
    const [week, trip] = screen.getAllByRole('link');
    expect(week).toHaveAttribute('href', '/c/week');
    expect(within(week!).getByText('PDF')).toBeInTheDocument();
    expect(week).toHaveTextContent('2 sources');
    expect(trip).toHaveTextContent('Needs you');
    expect(trip).toHaveTextContent('Council');
  });

  it('a mesa that produced nothing is a quieter card', () => {
    render(
      <MemoryRouter>
        <MesaCard item={hola} />
      </MemoryRouter>
    );
    expect(screen.getByRole('link')).toHaveAttribute('data-quiet');
    expect(screen.getByRole('link')).toHaveTextContent('Nothing produced yet');
  });

  it('groups by Today / Yesterday / This week / Earlier', () => {
    const now = new Date('2026-11-09T12:00:00');
    expect(bucketOf('2026-11-09T08:00:00', now)).toBe('today');
    expect(bucketOf('2026-11-08T23:00:00', now)).toBe('yesterday');
    expect(bucketOf('2026-11-05T10:00:00', now)).toBe('week');
    expect(bucketOf('2026-10-20T10:00:00', now)).toBe('earlier');
  });

  it('detects raw-prompt titles that need an auto-title', () => {
    expect(
      needsTitle({
        title: 'puedes ayudarme con un pdf de la hi…',
        request: 'puedes ayudarme con un pdf de la historia de los memes en internet',
      })
    ).toBe(true);
    expect(
      needsTitle({
        title: 'Historia de los memes',
        request: 'puedes ayudarme con un pdf de la historia de los memes',
      })
    ).toBe(false);
  });
});

describe('«Tus mesas» page', () => {
  it('shows mesa cards grouped by day, with filter chips and keyboard navigation', () => {
    feed.items = [rich, hola, asks];
    render(
      <MemoryRouter>
        <MesasPage />
      </MemoryRouter>
    );
    const today = screen.getByRole('region', { name: /today/i });
    const cards = within(today).getAllByRole('link');
    expect(cards).toHaveLength(3);
    cards[0]!.focus();
    fireEvent.keyDown(cards[0]!, { key: 'ArrowRight' });
    expect(cards[1]).toHaveFocus();
    fireEvent.click(screen.getByRole('radio', { name: 'With files' }));
    expect(
      within(screen.getByRole('region', { name: /today/i })).getAllByRole('link')
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio', { name: 'Need you' }));
    expect(screen.getByRole('region', { name: /today/i })).toHaveTextContent('Viaje');
    fireEvent.click(screen.getByRole('radio', { name: 'Council' }));
    expect(screen.getByRole('region', { name: /today/i })).toHaveTextContent('Viaje');
  });
});
