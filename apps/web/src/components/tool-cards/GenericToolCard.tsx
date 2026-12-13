import { useTranslation } from 'react-i18next';
import type { ToolCardProps } from './types';
import { ToolIcon } from './icons';
import { CODE_WELL, FieldLabel, PanelItem, ToolDisclosure } from './ToolDisclosure';
import { toolLineLabel } from '../../lib/tool-labels';

/** Cap on the JSON shown per field, so a huge tool result can't freeze the UI. */
const MAX_JSON_CHARS = 4_000;

function toJson(value: unknown): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '');
  } catch {
    text = String(value);
  }
  return text.length > MAX_JSON_CHARS ? `${text.slice(0, MAX_JSON_CHARS)}\n…` : text;
}

const WELL = { ...CODE_WELL, maxHeight: 240, overflowY: 'auto' as const };

/**
 * Fallback card for any tool without a registered card: ONE quiet line in
 * human words («Leí informe.pdf», «Revisé los archivos de esta mesa», «Usé
 * Update contact»), never a raw tool id. The technical detail (each call's
 * input and result as JSON) stays behind the collapsed line.
 */
export function GenericToolCard({
  toolName,
  calls,
  label: given,
}: ToolCardProps & { label?: string }) {
  const { t } = useTranslation();
  const label = given ?? toolLineLabel(toolName, calls, t as never);
  const running = calls.some((c) => c.result === undefined);

  return (
    <ToolDisclosure
      icon={<ToolIcon />}
      label={label}
      ariaLabel={label}
      state={running ? 'running' : 'done'}
    >
      {calls.map((call, i) => (
        <PanelItem key={i} index={i}>
          <FieldLabel>{t('chat.message.toolCard.input')}</FieldLabel>
          <pre style={WELL}>{toJson(call.args ?? {})}</pre>
          <FieldLabel>{t('chat.message.toolCard.output')}</FieldLabel>
          <pre style={call.result === undefined ? { ...WELL, color: 'var(--text-3)' } : WELL}>
            {call.result === undefined ? t('chat.message.toolCard.pending') : toJson(call.result)}
          </pre>
        </PanelItem>
      ))}
    </ToolDisclosure>
  );
}
