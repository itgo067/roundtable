import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  type FitViewOptions,
  applyNodeChanges,
  Panel,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Icon } from '../ui/Icon';
import {
  compactNumber,
  evidenceFor,
  planStages,
  type FactoryActivity,
  type FactoryTask,
  type FactoryView,
  type Lineage,
} from '../../lib/imagine-factory';
import { FactoryPreviewCard, roleLabel } from './FactoryCards';
import { ShotThumb } from './FactoryShots';
import { InlineCode } from './inline-code';
import { humanCriterion } from './human-criterion';
import { VERIFIER_ROLES, findingsOf, plainDetail, plainTitle } from './plain-detail';
import { PixelLoader } from './PixelLoader';

/*
 * The factory as a living graph (docs/imagine.md, «Fábrica: la Mesa»): one
 * column per stage, one node per task, curves to what each task waits on.
 * Done nodes are settled (green), working ones glow with their dot-matrix
 * loader and what they are doing now, a verifier that found problems lists
 * them (amber), what is next is dashed. Drawn with React Flow (pan, zoom,
 * minimap, animated edges); its panel shows the app live, or the criteria of
 * the node you pick, in plain words. On a phone the columns become rows.
 */

export type NodeState = 'done' | 'live' | 'found' | 'waiting' | 'failed' | 'next';

const AGENT_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

/** Who did the work, in one word («Claude Code», «Codex»; our models: none shown). */
function whoOf(t: FactoryTask): string | null {
  return t.agent ? (AGENT_LABEL[t.agent] ?? t.agent) : null;
}

/** The problems a verifier attempt found (its review evidence), most serious first. */
export function problemsOf(t: FactoryTask): string[] {
  const review = t.evidence
    .filter((e) => !e.ok && e.kind === 'review')
    .flatMap((e) => findingsOf(e.detail));
  if (review.length > 0 || !VERIFIER_ROLES.has(t.role)) return review;
  // A tester's failing checks, in plain words (a command's verdict is its last line).
  return t.evidence
    .filter((e) => !e.ok && e.kind !== 'screenshot' && e.detail)
    .map((e) => plainDetail(e.kind === 'command' ? tailLine(e.detail) : e.detail))
    .filter(Boolean);
}

const tailLine = (d: string) =>
  d
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-1)[0] ?? '';

export function nodeState(l: Lineage): NodeState {
  const cur = l.current;
  if (cur.status === 'done') return 'done';
  if (cur.status === 'running' || cur.status === 'verifying') return 'live';
  // A verifier whose last word was «problems found» (its fixes are under way).
  const lastFailed = [...l.attempts].reverse().find((a) => a.status === 'failed');
  if (lastFailed && problemsOf(lastFailed).length > 0) return 'found';
  if (cur.status === 'awaiting_approval' || cur.status === 'blocked') return 'waiting';
  if (cur.status === 'failed') return 'failed';
  return 'next';
}

function Status({
  l,
  state,
  activity,
}: {
  l: Lineage;
  state: NodeState;
  activity?: FactoryActivity;
}) {
  const { t } = useTranslation();
  const fixes = l.attempts.length - 1;
  if (state === 'live')
    return (
      <span className="fxg-node__doing">
        <PixelLoader kind={activity?.kind ?? 'think'} />
        <span>
          {activity && activity.kind !== 'say' ? (
            <>
              {t(`app.factory.doing.${activity.kind}`)}
              {activity.target && (
                <>
                  {' '}
                  <code className="fx-code">{activity.target}</code>
                </>
              )}
            </>
          ) : (
            t('app.factory.doing.think')
          )}
        </span>
      </span>
    );
  if (state === 'done')
    return (
      <span className="fxg-node__done">
        <Icon name="check" size={12} />
        {fixes > 0 ? t('app.factory.node.doneAfter', { count: fixes }) : t('app.factory.node.done')}
      </span>
    );
  if (state === 'found') {
    const last = [...l.attempts].reverse().find((a) => a.status === 'failed')!;
    const ps = problemsOf(last);
    return (
      <span className="fxg-node__found">
        <span>{t('app.factory.node.found', { count: ps.length })}</span>
        <ul>
          {ps.slice(0, 3).map((p, i) => (
            <li key={i}>
              <InlineCode text={p} />
            </li>
          ))}
        </ul>
      </span>
    );
  }
  if (state === 'waiting')
    return (
      <span className="fxg-node__waiting">
        {t(
          l.current.status === 'awaiting_approval'
            ? 'app.factory.node.approval'
            : 'app.factory.node.blocked'
        )}
      </span>
    );
  if (state === 'failed')
    return <span className="fxg-node__failed">{t(`app.factory.task.${l.current.status}`)}</span>;
  return <span className="fxg-node__next">{t('app.factory.node.next')}</span>;
}

/** What the panel shows for a picked node: its criteria in plain words. */
function NodeDetails({ l, onClose }: { l: Lineage; onClose: () => void }) {
  const { t } = useTranslation();
  const task = l.current;
  const shots = task.evidence.filter((e) => e.kind === 'screenshot' && e.artifact);
  return (
    <section className="fxg-panel__body" aria-label={roleLabel(t, l.role)}>
      <div className="fxg-panel__head">
        <span>
          <b>{roleLabel(t, l.role)}</b> <InlineCode text={plainTitle(l.attempts[0]!.title)} />
        </span>
        <button
          type="button"
          className="fxg-panel__close"
          onClick={onClose}
          aria-label={t('app.factory.panel.close')}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      <ul className="fxg-crits">
        {task.acceptance.map((c) => {
          const e = evidenceFor(task, c.id);
          const m = !e ? 'wait' : e.ok ? 'ok' : 'bad';
          return (
            <li key={c.id} data-m={m}>
              <Icon name={m === 'ok' ? 'check' : m === 'bad' ? 'x' : 'clock'} size={13} />
              <span>
                <InlineCode text={humanCriterion(c.text, t as never)} />
                {e && !e.ok && e.kind !== 'review' && e.detail && (
                  <span className="fxg-crits__why">
                    <InlineCode text={plainDetail(e.detail)} />
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {shots.length > 0 && (
        <div className="fxt__shots">
          {shots.map((e, i) => (
            <ShotThumb key={`${e.criterionId}:${i}`} e={e} />
          ))}
        </div>
      )}
    </section>
  );
}

/** «3 min · 21 pasos · 1,2 M tokens»: how long a task took (or has been running), its steps and tokens. */
function useTelemetry(t: FactoryTask): string | null {
  const { t: tr, i18n } = useTranslation();
  if (!t.startedAt) return null;
  const ms = (t.endedAt ?? Date.now()) - t.startedAt;
  if (ms < 0) return null;
  const time =
    ms < 60_000
      ? tr('app.factory.node.secs', { count: Math.max(1, Math.round(ms / 1000)) })
      : tr('app.factory.node.mins', { count: Math.round(ms / 60_000) });
  return [
    time,
    ...(t.steps ? [tr('app.factory.node.steps', { count: t.steps })] : []),
    ...(t.tokens
      ? [tr('app.factory.node.tokens', { n: compactNumber(t.tokens, i18n.language) })]
      : []),
    ...(t.ladder ? [tr('app.factory.node.step', { n: t.ladder.step, of: t.ladder.of })] : []),
  ].join(' · ');
}

type TaskData = {
  l: Lineage;
  activity?: FactoryActivity;
  picked: boolean;
  vertical: boolean;
};

function TaskNode({ data }: NodeProps<Node<TaskData>>) {
  const { t } = useTranslation();
  const { l, activity, picked, vertical } = data;
  const state = nodeState(l);
  const who = whoOf(l.current);
  const telemetry = useTelemetry(l.current);
  return (
    <div className="fxg-node" data-node={l.id} data-state={state} data-picked={picked || undefined}>
      <Handle
        type="target"
        position={vertical ? Position.Top : Position.Left}
        isConnectable={false}
      />
      <span className="fxg-node__head">
        <b>{roleLabel(t, l.role)}</b>
        {who && <span className="fxg-node__who">{who}</span>}
      </span>
      <Status l={l} state={state} activity={activity} />
      {telemetry && (state === 'done' || state === 'live') && (
        <span className="fxg-node__meta tnum">{telemetry}</span>
      )}
      {l.current.ladder?.climbed && (state === 'done' || state === 'live') && (
        <span className="fxg-node__meta">
          {t(`app.factory.node.climbed.${l.current.ladder.climbed}`)}
        </span>
      )}
      <Handle
        type="source"
        position={vertical ? Position.Bottom : Position.Right}
        isConnectable={false}
      />
    </div>
  );
}

function RequestNode({ data }: NodeProps<Node<{ title: string; vertical: boolean }>>) {
  return (
    <div className="fxg-node fxg-node--request" data-node="__request">
      <span className="fxg-node__head">
        <b>{data.title}</b>
      </span>
      <Handle
        type="source"
        position={data.vertical ? Position.Bottom : Position.Right}
        isConnectable={false}
      />
    </div>
  );
}

function StageLabel({ data }: NodeProps<Node<{ label: string }>>) {
  return <span className="fxg-col__name">{data.label}</span>;
}

const NODE_TYPES = { task: TaskNode, request: RequestNode, stage: StageLabel };

const W = 216;
const GAP_X = 76;
const GAP_Y = 22;

/** A node's height, near enough for the layout (React Flow measures the real one). */
function heightOf(l: Lineage): number {
  const st = nodeState(l);
  if (st === 'found') {
    const last = [...l.attempts].reverse().find((a) => a.status === 'failed');
    return 92 + Math.min(3, last ? problemsOf(last).length : 0) * 34;
  }
  if (st !== 'done' && st !== 'live') return 78;
  return l.current.ladder?.climbed ? 118 : 100;
}

/** No task waits on itself through others (the planner checks it too). */
export function hasCycle(all: Lineage[]): boolean {
  const by = new Map(all.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const stack = new Set<string>();
  const visit = (id: string): boolean => {
    if (stack.has(id)) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    stack.add(id);
    const cyc = (by.get(id)?.after ?? []).some((a) => by.has(a) && visit(a));
    stack.delete(id);
    return cyc;
  };
  return all.some((l) => visit(l.id));
}

/**
 * The width the graph gets (columns on a wide screen, rows on a phone),
 * read before the first paint so the canvas never starts in the wrong layout.
 * Null until then; 1200 where nothing has a size (tests).
 */
function useWidth(ref: React.RefObject<HTMLElement | null>): number | null {
  const [w, setW] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width || 1200);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e!.contentRect.width && setW(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

const FIT: FitViewOptions = {
  padding: { top: '56px', right: '24px', bottom: '24px', left: '24px' },
  maxZoom: 1,
  duration: 250,
};

export function FactoryGraph({ state, live }: { state: FactoryView; live: boolean }) {
  const { t } = useTranslation();
  const stages = planStages(state);
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const vertical = width !== null && width < 640;
  const [pick, setPick] = useState<string | null>(null);
  const flow = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const all = stages.flatMap((s) => s.rows.flat());
  const byId = new Map(all.map((l) => [l.id, l]));

  const { nodes, edges } = useMemo(() => {
    const ns: Node[] = [];
    const es: Edge[] = [];
    const cols: Lineage[][] = stages.map((s) => s.rows.flat());
    const START = '__request';
    const label = (id: string, text: string, c: number) =>
      ns.push({
        id: `label:${id}`,
        type: 'stage',
        position: vertical ? { x: 0, y: c * 170 - 30 } : { x: c * (W + GAP_X), y: -34 },
        data: { label: text, vertical },
        selectable: false,
        draggable: false,
      });
    label('request', t('app.factory.graph.request'), 0);
    stages.forEach((st, c) => label(st.stage, t(`app.factory.stage.${st.stage}`), c + 1));
    ns.push({
      id: START,
      type: 'request',
      position: { x: 0, y: 0 },
      data: { title: state.title, vertical },
      selectable: false,
    });
    cols.forEach((col, c) => {
      let y = 0;
      col.forEach((l, r) => {
        const pos = vertical
          ? { x: r * (W + 16), y: (c + 1) * 170 }
          : { x: (c + 1) * (W + GAP_X), y };
        y += heightOf(l) + GAP_Y;
        ns.push({
          id: l.id,
          type: 'task',
          position: pos,
          data: { l, activity: state.activity?.[l.current.id], picked: pick === l.id, vertical },
        });
        const st = nodeState(l);
        const kind = st === 'live' ? 'live' : st === 'next' ? 'next' : 'done';
        const from = l.after.filter((a) => byId.has(a));
        for (const f of from.length > 0 ? from : [START])
          es.push({
            id: `${f}->${l.id}`,
            source: f,
            target: l.id,
            animated: kind === 'live',
            className: `fxg-edge fxg-edge--${kind}`,
          });
      });
    });
    return { nodes: ns, edges: es };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.revision, state.activity, pick, vertical]);

  // React Flow writes each node's measured size back through onNodesChange
  // (the minimap draws only measured nodes); keep it across recomputes.
  const [shown, setShown] = useState<Node[]>(nodes);
  useEffect(() => {
    setShown((prev) => {
      // A turned layout moves the handles: let the canvas measure afresh.
      const same = (a: Node, b: Node) => a.data.vertical === b.data.vertical;
      const seen = new Map(prev.map((n) => [n.id, n]));
      return nodes.map((n) => {
        const was = seen.get(n.id);
        return was?.measured && same(was, n) ? { ...n, measured: was.measured } : n;
      });
    });
  }, [nodes]);

  // Fit again when the plan grows or the canvas changes size (the board
  // opens narrow and grows; a fit made then would leave the graph tiny).
  const fitW = Math.round((width ?? 0) / 40);
  useEffect(() => {
    const id = requestAnimationFrame(() => flow.current?.fitView(FIT));
    return () => cancelAnimationFrame(id);
  }, [nodes.length, vertical, fitW]);

  if (stages.length === 0) return null;
  const picked = pick ? byId.get(pick) : undefined;
  const hasApp = Boolean(state.preview && state.slug);
  const sound = !hasCycle(all);

  return (
    <section className="bcard fxg" aria-label={t('app.factory.graph.label')}>
      <div className="fxg-canvas" ref={box} data-vertical={vertical || undefined}>
        {width !== null && (
          <ReactFlow
            // Turning the layout moves every handle: a fresh canvas measures them again.
            key={vertical ? 'v' : 'h'}
            nodes={shown[0]?.data.vertical === vertical ? shown : nodes}
            edges={edges}
            onNodesChange={(changes) =>
              setShown((ns) =>
                applyNodeChanges(
                  changes.filter((c) => c.type === 'dimensions'),
                  ns
                )
              )
            }
            nodeTypes={NODE_TYPES}
            onInit={(i) => {
              flow.current = i;
              void i.fitView(FIT);
            }}
            onNodeClick={(_, n) => {
              if (n.type === 'task') setPick((p) => (p === n.id ? null : n.id));
            }}
            fitView
            fitViewOptions={FIT}
            minZoom={0.35}
            maxZoom={1.6}
            nodesDraggable={false}
            nodesConnectable={false}
            zoomOnScroll={false}
            preventScrolling={false}
            proOptions={{ hideAttribution: true }}
            colorMode="system"
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} />
            <Controls showInteractive={false} position="bottom-left" />
            {!vertical && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                nodeBorderRadius={8}
                nodeClassName={(n) =>
                  `fxg-mini fxg-mini--${n.type === 'task' ? nodeState((n.data as TaskData).l) : n.type}`
                }
              />
            )}
            <Panel position="top-left" className="fxg-badge">
              <Icon name={sound ? 'check' : 'x'} size={12} />
              {sound
                ? t('app.factory.graph.valid', { count: all.length })
                : t('app.factory.graph.cycle')}
            </Panel>
          </ReactFlow>
        )}
      </div>
      {(picked || hasApp) && (
        <aside className="fxg-panel" aria-live="polite">
          {picked ? (
            <NodeDetails l={picked} onClose={() => setPick(null)} />
          ) : (
            <FactoryPreviewCard state={state} live={live} />
          )}
        </aside>
      )}
    </section>
  );
}

export default FactoryGraph;
