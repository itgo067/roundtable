import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { OpenMesasProvider, useOpenMesas } from '../../hooks/useOpenMesas';
import { MesaTabs } from '../shell/MesaTabs';
import { MesasOverview } from './MesasOverview';
import { BoardCell } from './BoardCell';
import type { ActivityItem } from '../../lib/conversation-feed';

const item = (id: string, title: string, over: Partial<ActivityItem> = {}): ActivityItem => ({
  id,
  title,
  createdAt: '2026-11-09T10:00:00Z',
  updatedAt: '2026-11-09T10:00:00Z',
  mode: 'single',
  running: false,
  status: 'done',
  needs: null,
  request: null,
  answer: null,
  model: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
  results: [],
  plan: null,
  council: null,
  suggestion: null,
  ...over,
});

const FEED = [
  item('a', 'Turnos peluquería', { running: true, status: 'running' }),
  item('b', 'Ensayo memes'),
  item('c', 'Plan de viaje', { status: 'needs_you' }),
];

let where = '';
function Where() {
  const loc = useLocation();
  where = loc.pathname;
  return null;
}
function Carried() {
  const loc = useLocation();
  const st = loc.state as { carry?: { label: string; from: string }; draft?: string } | null;
  return st?.carry ? (
    <p data-testid="carried">
      {st.carry.label} · {st.carry.from} · {st.draft}
    </p>
  ) : null;
}
function Shell() {
  const { id } = useParams();
  return (
    <OpenMesasProvider
      userId="u1"
      activeId={id ?? null}
      feed={FEED}
      onNewMesa={() => {}}
      confirmLeave={() => true}
    >
      <MesaTabs />
      <MesasOverview feed={FEED} />
      <Where />
      <Carried />
      <OverviewButton />
      <BoardCell
        kind="deliverable"
        carry={{ label: 'ensayo.pdf', draft: '«ensayo.pdf» [archivo f1] ' }}
        style={{}}
      >
        <div>Documento</div>
      </BoardCell>
    </OpenMesasProvider>
  );
}
function OverviewButton() {
  const api = useOpenMesas();
  return <button onClick={() => api?.setOverviewOpen(true)}>overview</button>;
}

function renderAt(path: string, tabs: string[]) {
  localStorage.setItem(
    'openMesas:u1',
    JSON.stringify({
      tabs: tabs.map((id) => ({ id, title: '', mode: 'single', seats: [] })),
      background: [],
    })
  );
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<Shell />} />
        <Route path="/c/:id" element={<Shell />} />
      </Routes>
    </MemoryRouter>
  );
}

const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent);

describe('open mesas as tabs', () => {
  beforeEach(() => {
    localStorage.clear();
    // Wide enough for every tab.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  });

  it('opens the route mesa as a tab (active), with titles and states from the feed', () => {
    renderAt('/c/c', ['a', 'b']);
    expect(tabNames()).toEqual([
      'Turnos peluqueríaWorking',
      'Ensayo memes',
      'Plan de viajeNeeds you',
    ]);
    expect(screen.getByRole('tab', { name: /Plan de viaje/ })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(JSON.parse(localStorage.getItem('openMesas:u1')!).tabs).toHaveLength(3);
  });

  it('on the home no tab is active', () => {
    renderAt('/', ['a', 'b']);
    screen.getAllByRole('tab').forEach((t) => expect(t).toHaveAttribute('aria-selected', 'false'));
  });

  it('closing the active tab shows its right neighbour; closing a working one never stops it', () => {
    renderAt('/c/b', ['a', 'b', 'c']);
    fireEvent.click(screen.getByRole('button', { name: 'Close «Ensayo memes»' }));
    expect(where).toBe('/c/c');
    fireEvent.click(screen.getByRole('button', { name: 'Close «Turnos peluquería»' }));
    const saved = JSON.parse(localStorage.getItem('openMesas:u1')!);
    expect(saved.tabs.map((t: { id: string }) => t.id)).toEqual(['c']);
    // It was working: the bell will say when it is ready.
    expect(saved.background).toEqual([{ id: 'a', title: 'Turnos peluquería' }]);
  });

  it('keyboard: ⌘2 goes to the second, ⌃Tab to the next, ⌘⇧→ moves, ⌘W closes', () => {
    renderAt('/c/a', ['a', 'b', 'c']);
    // jsdom's navigator is not a Mac: Ctrl is the modifier.
    fireEvent.keyDown(document, { key: '2', code: 'Digit2', ctrlKey: true });
    expect(where).toBe('/c/b');
    fireEvent.keyDown(document, { key: 'Tab', ctrlKey: true });
    expect(where).toBe('/c/c');
    fireEvent.keyDown(document, { key: 'Tab', ctrlKey: true });
    expect(where).toBe('/c/a');
    fireEvent.keyDown(document, { key: 'ArrowRight', ctrlKey: true, shiftKey: true });
    expect(tabNames()[1]).toMatch(/^Turnos peluquería/);
    fireEvent.keyDown(document, { key: 'w', code: 'KeyW', ctrlKey: true });
    expect(screen.queryByRole('tab', { name: /Turnos/ })).toBeNull();
    expect(where).toBe('/c/c');
  });

  it('a tab reorders by dragging onto another', () => {
    renderAt('/c/a', ['a', 'b', 'c']);
    const tabs = document.querySelectorAll('.mtab');
    const data = new Map<string, string>();
    const dt = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      get types() {
        return [...data.keys()];
      },
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart(tabs[0]!, { dataTransfer: dt });
    fireEvent.dragOver(tabs[2]!, { dataTransfer: dt });
    fireEvent.drop(tabs[2]!, { dataTransfer: dt });
    expect(tabNames()[2]).toMatch(/^Turnos peluquería/);
  });
});

describe('«Mover a…» and dropping a card on a tab', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  });

  it('«Mover a…» lists the other open mesas and «Nueva mesa»; the destination shows what came', () => {
    renderAt('/c/b', ['a', 'b', 'c']);
    fireEvent.click(screen.getByRole('button', { name: 'Move ensayo.pdf to another table' }));
    const menu = screen.getByRole('menu', { name: 'Move to…' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent)
    ).toEqual(['Turnos peluquería', 'Plan de viaje', 'New table']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Plan de viaje' }));
    expect(where).toBe('/c/c');
    expect(screen.getByTestId('carried')).toHaveTextContent(
      'ensayo.pdf · Ensayo memes · «ensayo.pdf» [archivo f1]'
    );
  });

  it('a card dropped on a tab goes there', () => {
    renderAt('/c/b', ['a', 'b', 'c']);
    const data = new Map<string, string>();
    const dt = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      get types() {
        return [...data.keys()];
      },
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart(document.querySelector('.bcell')!, { dataTransfer: dt });
    const target = document.querySelectorAll('.mtab')[0]!;
    fireEvent.dragOver(target, { dataTransfer: dt });
    expect(target).toHaveAttribute('data-drop');
    expect(screen.getByText('Drop to take it to «Turnos peluquería»')).toBeInTheDocument();
    fireEvent.drop(target, { dataTransfer: dt });
    expect(where).toBe('/c/a');
    expect(screen.getByTestId('carried')).toHaveTextContent('ensayo.pdf · Ensayo memes');
  });
});

describe('«Todas las mesas» (overview)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  });

  it('opens with ⌘⇧M on the current mesa; arrows move, ⌘⇧→ reorders, ⌫ closes, ↵ opens, Escape goes back', async () => {
    renderAt('/c/b', ['a', 'b', 'c']);
    fireEvent.keyDown(document, { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true });
    const dialog = screen.getByRole('dialog', { name: 'All tables' });
    const opens = () =>
      within(dialog).getAllByRole('button', { name: / · (Single|Mixing|Council)$/ });
    expect(opens().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Turnos peluquería · Single',
      'Ensayo memes · Single',
      'Plan de viaje · Single',
    ]);
    expect(within(dialog).getByText('Working')).toBeInTheDocument();
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(r));
    });
    expect(opens()[1]).toHaveFocus();
    // Reorder: «Ensayo memes» one to the right.
    fireEvent.keyDown(opens()[1]!, { key: 'ArrowRight', ctrlKey: true, shiftKey: true });
    expect(opens()[2]).toHaveAccessibleName('Ensayo memes · Single');
    // Close the first with ⌫.
    fireEvent.keyDown(opens()[0]!, { key: 'Backspace' });
    expect(opens()).toHaveLength(2);
    // ↵ opens and goes back to the mesa.
    fireEvent.keyDown(opens()[0]!, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: 'All tables' })).toBeNull();
    expect(where).toBe('/c/c');
    // Escape goes back.
    fireEvent.click(screen.getByText('overview'));
    expect(screen.getByRole('dialog', { name: 'All tables' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'All tables' })).toBeNull();
  });
});
