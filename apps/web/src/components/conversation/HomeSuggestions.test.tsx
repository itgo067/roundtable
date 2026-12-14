import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));
vi.mock('../../lib/api-client', async (orig) => ({
  ...(await orig<typeof import('../../lib/api-client')>()),
  ...api,
}));
const { HomeSuggestions } = await import('./HomeSuggestions');

const file = {
  id: 'file:f1',
  key: 'followup:file:f1',
  kind: 'file',
  fileId: 'f1',
  filename: 'ensayo_memes.pdf',
  format: 'pdf',
  conversationId: null,
};
const starter = {
  id: 'starter:research',
  key: 'starter:research',
  kind: 'starter',
  starter: 'research',
};

function renderHome(onPrefill = vi.fn()) {
  return render(
    <MemoryRouter>
      <HomeSuggestions onPrefill={onPrefill} />
    </MemoryRouter>
  );
}

describe('home suggestions: dismiss, mute, undo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.apiPost.mockResolvedValue({ ok: true });
    api.apiGet.mockResolvedValueOnce({ items: [file, starter] });
  });

  it('«Dismiss» persists the stable key, the card leaves and the next one stays; Undo restores', async () => {
    renderHome();
    await screen.findByText(/ensayo_memes\.pdf/);
    api.apiGet.mockResolvedValue({ items: [starter] });
    fireEvent.click(screen.getByRole('button', { name: /dismiss: .*ensayo_memes/i }));
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith('/home/suggestions/dismiss', {
        key: 'followup:file:f1',
      })
    );
    await waitFor(() => expect(screen.queryByText(/ensayo_memes\.pdf/)).toBeNull());
    expect(screen.getByText(/compare 3 crms/i)).toBeInTheDocument();
    api.apiGet.mockResolvedValue({ items: [file, starter] });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith('/home/suggestions/undismiss', {
        key: 'followup:file:f1',
      })
    );
    expect(await screen.findByText(/ensayo_memes\.pdf/)).toBeInTheDocument();
  });

  it('Delete on a focused card dismisses it; the overflow menu mutes the whole kind', async () => {
    renderHome();
    const card = (await screen.findByText(/ensayo_memes\.pdf/)).closest('button')!;
    api.apiGet.mockResolvedValue({ items: [starter] });
    card.focus();
    fireEvent.keyDown(card, { key: 'Delete' });
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith('/home/suggestions/dismiss', {
        key: 'followup:file:f1',
      })
    );
    await waitFor(() => expect(screen.queryByText(/ensayo_memes\.pdf/)).toBeNull());
    fireEvent.click(screen.getAllByRole('button', { name: 'More options' })[0]!);
    fireEvent.click(screen.getByRole('menuitem', { name: /don't show suggestions of this kind/i }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(api.apiPost).toHaveBeenCalledWith('/home/suggestions/mute', { kind: 'starter' });
  });

  it('keyboard: dismissing the focused card moves focus to the card now in its place', async () => {
    renderHome();
    const card = (await screen.findByText(/ensayo_memes\.pdf/)).closest('button')!;
    api.apiGet.mockResolvedValue({ items: [starter] });
    card.focus();
    fireEvent.keyDown(card, { key: 'Delete' });
    await waitFor(() => expect(screen.queryByText(/ensayo_memes\.pdf/)).toBeNull());
    const next = screen.getByText(/compare 3 crms/i).closest('button');
    await waitFor(() => expect(document.activeElement).toBe(next));
  });

  it('keyboard: dismissing the last card hands focus to «Undo», never to the page', async () => {
    api.apiGet.mockReset();
    api.apiGet.mockResolvedValueOnce({ items: [file] });
    renderHome();
    const card = (await screen.findByText(/ensayo_memes\.pdf/)).closest('button')!;
    api.apiGet.mockResolvedValue({ items: [] });
    card.focus();
    fireEvent.keyDown(card, { key: 'Delete' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo' }))
    );
  });

  it('a file suggestion carries the file reference so the agent can read it', async () => {
    const onPrefill = vi.fn();
    renderHome(onPrefill);
    fireEvent.click((await screen.findByText(/ensayo_memes\.pdf/)).closest('button')!);
    expect(onPrefill).toHaveBeenCalledWith(expect.stringContaining('[file f1]'));
  });
});
