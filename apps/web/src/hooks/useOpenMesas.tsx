import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { mesaSeats, type ActivityItem } from '../lib/conversation-feed';
import {
  closeTab,
  dismissBackground,
  loadOpenMesas,
  mesaShortcut,
  moveTab,
  openTab,
  saveOpenMesas,
  type OpenMesa,
  type OpenMesasState,
} from '../lib/open-mesas';

export type MesaState = 'running' | 'needs' | 'failed' | 'done';

/** A result card carried to another mesa («Mover a…» or dropped on a tab). */
export interface Carry {
  /** What it is, as people read it («ensayo-memes.pdf», «la nota Objetivos»). */
  label: string;
  /** The mesa it came from (title). */
  from: string;
  /** What the destination composer starts with (a file reference or the card's text). */
  draft: string;
}

/** Drag type of a result card (MesasAbiertas: drop it on a tab). */
export const CARD_DRAG_TYPE = 'application/x-roundtable-card';
/** Drag type of a whole mesa (a tab, the strip's handle, a miniature). */
export const MESA_DRAG_TYPE = 'application/x-roundtable-mesa';

export interface OpenMesasApi {
  tabs: OpenMesa[];
  /** The mesa on screen (none on the home, Ajustes, Pendientes…). */
  activeId: string | null;
  stateOf: (id: string) => MesaState | null;
  /** Mesas closed while working that have finished since («Listo» in the bell). */
  ready: Array<{ id: string; title: string }>;
  go: (id: string) => void;
  /** Goes to the tab at `index` (0-based); -1 is the last. */
  goIndex: (index: number) => void;
  step: (delta: 1 | -1) => void;
  close: (id: string) => void;
  move: (id: string, to: number) => void;
  /** The mesa on screen tells its title, mode, seats and state. */
  report: (mesa: Pick<OpenMesa, 'id'> & Partial<OpenMesa> & { state?: MesaState }) => void;
  newMesa: () => void;
  /** Leaves the mesa for the home; its tab stays open. */
  minimize: () => void;
  overviewOpen: boolean;
  setOverviewOpen: (open: boolean) => void;
  /** Takes a result to another mesa (null: a new one). */
  carry: (to: string | null, what: Carry) => void;
  dismissReady: (id: string) => void;
}

const OpenMesasContext = createContext<OpenMesasApi | null>(null);

/** The open mesas, or null outside the signed-in shell (tests, auth pages). */
export function useOpenMesas(): OpenMesasApi | null {
  return useContext(OpenMesasContext);
}

function feedState(item: ActivityItem | undefined): MesaState | null {
  if (!item) return null;
  if (item.running) return 'running';
  if (item.status === 'needs_you') return 'needs';
  if (item.status === 'failed') return 'failed';
  return 'done';
}

/**
 * Holds the open mesas for the signed-in shell (Layout): opens the route's
 * mesa as a tab, keeps the list per user in this browser, answers the
 * keyboard (⌘1…9, ⌃Tab, ⌘W, ⌘⇧←/→, ⌘⇧M and their ⌥ alternates) and knows
 * each mesa's state from the activity feed (plus the live report of the one
 * on screen).
 */
export function OpenMesasProvider({
  userId,
  activeId,
  feed,
  onNewMesa,
  confirmLeave,
  children,
}: {
  userId: string | null;
  activeId: string | null;
  feed: readonly ActivityItem[];
  onNewMesa: () => void;
  /** False when the user cancels leaving (an incognito stream would be lost). */
  confirmLeave: () => boolean;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [state, setState] = useState<OpenMesasState>(() => loadOpenMesas(userId));
  const [live, setLive] = useState<Record<string, MesaState>>({});
  const [overviewOpen, setOverviewOpen] = useState(false);
  const loadedFor = useRef(userId);

  // Another account signs in: its own tabs.
  useEffect(() => {
    if (loadedFor.current === userId) return;
    loadedFor.current = userId;
    setState(loadOpenMesas(userId));
  }, [userId]);
  useEffect(() => saveOpenMesas(userId, state), [userId, state]);

  const byId = useMemo(() => new Map(feed.map((i) => [i.id, i])), [feed]);

  // The route's mesa is always an open tab (titles and seats follow the feed).
  useEffect(() => {
    if (!activeId) return;
    const item = byId.get(activeId);
    setState((s) =>
      openTab(s, {
        id: activeId,
        title: item?.title,
        mode: item?.mode,
        seats: item ? mesaSeats(item) : undefined,
      })
    );
  }, [activeId, byId]);

  // Tabs pick up renames and seats from the feed.
  useEffect(() => {
    setState((s) => {
      let next = s;
      for (const t of s.tabs) {
        const item = byId.get(t.id);
        if (item) next = openTab(next, { id: t.id, title: item.title, seats: mesaSeats(item) });
      }
      return next;
    });
  }, [byId]);

  const stateOf = useCallback(
    (id: string): MesaState | null => (id === activeId && live[id]) || feedState(byId.get(id)),
    [activeId, live, byId]
  );

  const go = useCallback(
    (id: string) => {
      if (id === activeId) return;
      if (!confirmLeave()) return;
      setState((s) => dismissBackground(s, id));
      navigate(`/c/${encodeURIComponent(id)}`);
    },
    [activeId, confirmLeave, navigate]
  );

  const goIndex = useCallback(
    (index: number) => {
      const tab = index < 0 ? state.tabs[state.tabs.length - 1] : state.tabs[index];
      if (tab) go(tab.id);
    },
    [state.tabs, go]
  );

  const step = useCallback(
    (delta: 1 | -1) => {
      const n = state.tabs.length;
      if (n === 0) return;
      const at = state.tabs.findIndex((t) => t.id === activeId);
      const next = at === -1 ? (delta === 1 ? 0 : n - 1) : (at + delta + n) % n;
      go(state.tabs[next]!.id);
    },
    [state.tabs, activeId, go]
  );

  const close = useCallback(
    (id: string) => {
      const onScreen = id === activeId;
      if (onScreen && !confirmLeave()) return;
      // Closing never stops a run: it keeps working and the bell reports it.
      const running = stateOf(id) === 'running';
      const { state: next, next: to } = closeTab(state, id, running);
      setState(next);
      if (onScreen) navigate(to ? `/c/${encodeURIComponent(to)}` : '/');
    },
    [activeId, confirmLeave, stateOf, state, navigate]
  );

  const move = useCallback((id: string, to: number) => setState((s) => moveTab(s, id, to)), []);

  const report = useCallback<OpenMesasApi['report']>(({ state: st, ...mesa }) => {
    setState((s) => (s.tabs.some((t) => t.id === mesa.id) ? openTab(s, mesa) : s));
    if (st) setLive((l) => (l[mesa.id] === st ? l : { ...l, [mesa.id]: st }));
  }, []);

  const minimize = useCallback(() => {
    if (!confirmLeave()) return;
    navigate('/');
  }, [confirmLeave, navigate]);

  const carry = useCallback(
    (to: string | null, what: Carry) => {
      if (!confirmLeave()) return;
      // The composer's draft mechanism prefills the destination (file
      // references stay hidden, lib/file-refs); `carry` adds the line
      // «Trajiste <x> desde «<mesa>»» above it.
      const carryState = {
        draft: what.draft,
        draftAt: Date.now(),
        carry: { label: what.label, from: what.from },
      };
      if (to) {
        setState((s) => dismissBackground(s, to));
        navigate(`/c/${encodeURIComponent(to)}`, { state: carryState });
      } else navigate('/', { state: carryState });
    },
    [confirmLeave, navigate]
  );

  const ready = useMemo(
    () =>
      state.background
        .filter((b) => {
          const st = feedState(byId.get(b.id));
          return st !== null && st !== 'running' && st !== 'needs' && st !== 'failed';
        })
        .map((b) => ({ id: b.id, title: byId.get(b.id)?.title || b.title })),
    [state.background, byId]
  );

  // Keyboard: every drag has its shortcut.
  const keysRef = useRef({ goIndex, step, close, move, activeId, tabs: state.tabs });
  keysRef.current = { goIndex, step, close, move, activeId, tabs: state.tabs };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const sc = mesaShortcut(e);
      if (!sc) return;
      const k = keysRef.current;
      if (sc.kind === 'overview') {
        e.preventDefault();
        setOverviewOpen((o) => !o);
        return;
      }
      if (k.tabs.length === 0) return;
      e.preventDefault();
      if (sc.kind === 'goto') k.goIndex(sc.index);
      else if (sc.kind === 'last') k.goIndex(-1);
      else if (sc.kind === 'next') k.step(1);
      else if (sc.kind === 'prev') k.step(-1);
      else if (sc.kind === 'close' && k.activeId) k.close(k.activeId);
      else if (sc.kind === 'move' && k.activeId) {
        const at = k.tabs.findIndex((t) => t.id === k.activeId);
        if (at !== -1) k.move(k.activeId, at + sc.delta);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const api: OpenMesasApi = {
    tabs: state.tabs,
    activeId,
    stateOf,
    ready,
    go,
    goIndex,
    step,
    close,
    move,
    report,
    newMesa: onNewMesa,
    minimize,
    overviewOpen,
    setOverviewOpen,
    carry,
    dismissReady: (id) => setState((s) => dismissBackground(s, id)),
  };
  return <OpenMesasContext.Provider value={api}>{children}</OpenMesasContext.Provider>;
}
