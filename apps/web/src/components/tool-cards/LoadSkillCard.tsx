import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import type { ToolCardProps } from './types';
import { AlertIcon } from './icons';
import { CODE_WELL, PanelItem, ToolDisclosure } from './ToolDisclosure';
import { SkillIcon } from './deliverable-icons';

interface LoadedSkill {
  name: string;
  title: string;
  description?: string;
  instructions?: string;
  error?: string;
  pending: boolean;
}

function readSkill(call: ToolCallRecord): LoadedSkill {
  const args = (call.args ?? {}) as { name?: string };
  const res = call.result as
    | { name?: string; title?: string; description?: string; instructions?: string; error?: string }
    | undefined;
  const name = res?.name ?? args.name?.replace(/^\//, '') ?? '';
  return {
    name,
    title: res?.title ?? name,
    description: res?.description,
    instructions: res?.instructions,
    error: typeof res?.error === 'string' ? res.error : undefined,
    pending: call.result === undefined,
  };
}

/**
 * Card for `load_skill`: says which skill(s) guided the answer. Collapsed by
 * default; expands into each skill's description and full instructions so the
 * user can see exactly what the model followed.
 */
export function LoadSkillCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  const skills = calls.map(readSkill);
  const loaded = skills.filter((s) => !s.error);
  const names = (loaded.length ? loaded : skills).map((s) => s.title).join(', ');
  const allPending = skills.every((s) => s.pending);
  const label = allPending
    ? t('chat.skills.loading', { name: names })
    : loaded.length === 0
      ? t('chat.skills.notFound', { name: names })
      : t('chat.skills.used', { count: loaded.length, name: names });

  return (
    <ToolDisclosure
      icon={<SkillIcon />}
      label={label}
      state={allPending ? 'running' : loaded.length === 0 ? 'error' : 'done'}
    >
      {skills.map((s, i) => (
        <PanelItem key={i} index={i}>
          <span className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
            {s.title}{' '}
            <span className="font-mono-ui text-xs font-normal" style={{ color: 'var(--text-3)' }}>
              /{s.name}
            </span>
          </span>
          {s.description && (
            <span className="text-xs" style={{ color: 'var(--text-2)' }}>
              {s.description}
            </span>
          )}
          {s.error && (
            <span
              className="inline-flex items-center gap-1.5 text-xs"
              style={{ color: 'var(--danger)' }}
            >
              <AlertIcon />
              {s.error}
            </span>
          )}
          {s.instructions && (
            <pre
              className="text-xs"
              style={{
                ...CODE_WELL,
                color: 'var(--text-2)',
                maxHeight: 280,
                overflowY: 'auto',
                fontFamily: 'inherit',
              }}
            >
              {s.instructions}
            </pre>
          )}
        </PanelItem>
      ))}
    </ToolDisclosure>
  );
}

/**
 * The skills that guided a turn, once each, as quiet chips in the turn's
 * header («Skill · Investigación profunda»). The description is the tooltip.
 */
export function SkillChips({ calls }: { calls: ToolCallRecord[] }) {
  const { t } = useTranslation();
  const seen = new Set<string>();
  const skills = calls.map(readSkill).filter((s) => {
    const key = s.name || s.title;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return (
    <>
      {skills.map((s) => (
        <span
          key={s.name || s.title}
          className="chip turn__skill"
          title={s.error ?? s.description ?? `/${s.name}`}
          data-state={s.pending ? 'running' : s.error ? 'error' : 'done'}
        >
          <SkillIcon />
          <span className="sr-only">{t('app.turn.skill')}: </span>
          {s.title}
        </span>
      ))}
    </>
  );
}
