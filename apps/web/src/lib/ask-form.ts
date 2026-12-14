import type { AgentQuestionItem } from '../components/tool-cards/QuestionCard';

/*
 * The agent's form (`ask_user` with `questions`) is answered with ONE user
 * message that reads naturally:
 *   «Conferencia: Web Summit, FIL Lisboa · Regreso: 18 nov · Salida: Quito»
 * The same text is read back to show «Te preguntó / Respondiste» per question.
 */

export const FORM_SEPARATOR = ' · ';

/** The short name that heads a question's answer. */
export function labelOf(q: AgentQuestionItem): string {
  if (q.label) return q.label;
  return q.question.replace(/^[¿¡\s]+/, '').replace(/[?:!.\s]+$/, '');
}

/** What the user gave for one question: picked options and/or free text. */
export interface FormAnswer {
  picked: string[];
  other: string;
}

/** One question's answer as text, or '' when it was left blank. */
export function answerText(a: FormAnswer | undefined): string {
  if (!a) return '';
  const free = a.other.replace(/\s+/g, ' ').trim();
  return [...a.picked, ...(free ? [free] : [])].join(', ');
}

/**
 * The message the form sends. A blank question reads «Label: <skipped>»
 * (the caller passes «sin preferencia» in the user's language).
 */
export function formatFormAnswer(
  items: AgentQuestionItem[],
  answers: Record<string, FormAnswer | undefined>,
  skipped: string
): string {
  return items
    .map((q) => `${labelOf(q)}: ${answerText(answers[q.id]) || skipped}`)
    .join(FORM_SEPARATOR);
}

/**
 * Reads an answer message back into one answer per question, in order. Null
 * when the text was not written by the form (a free reply): the caller then
 * shows the reply as one line.
 */
export function parseFormAnswer(
  items: AgentQuestionItem[],
  message: string
): Array<{ label: string; answer: string }> | null {
  const out: Array<{ label: string; answer: string }> = [];
  let rest = message.trim();
  for (let i = 0; i < items.length; i++) {
    const label = labelOf(items[i]!);
    const head = `${label}: `;
    if (!rest.startsWith(head)) return null;
    rest = rest.slice(head.length);
    let answer: string;
    if (i === items.length - 1) {
      answer = rest;
      rest = '';
    } else {
      const nextHead = `${FORM_SEPARATOR}${labelOf(items[i + 1]!)}: `;
      const at = rest.indexOf(nextHead);
      if (at < 0) return null;
      answer = rest.slice(0, at);
      rest = rest.slice(at + FORM_SEPARATOR.length);
    }
    out.push({ label, answer: answer.trim() });
  }
  return out;
}
