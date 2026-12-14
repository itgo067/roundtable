import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import type { ContactItem, NoteItem } from '../../lib/assistant-api';
import { birthdayLabel, telHref } from '../../lib/contacts-format';
import { errorOf } from '../../lib/human-error';
import { Icon } from '../ui/Icon';
import type { ToolCardProps } from './types';
import { ResultCard } from './ResultCard';
import { FailureCard } from './Failure';

/*
 * Cards for the phase 2 native tools (apps/api/src/tools/contacts.ts and the
 * notes module): a saved or edited contact is the Mesa's «Contacto» card
 * (name, a phone to call, email, the next birthday); an edited note is the
 * «Nota editada» card (the new text, its tags and what it said before).
 * Finding contacts and searching notes are quiet lines (AgendaLineCard). A
 * call that came back asking for a detail renders nothing here: the question
 * is asked in the composer.
 */

type Res = Record<string, unknown> & { status?: string; message?: string };
const resOf = (c: ToolCallRecord): Res | undefined =>
  c.result && typeof c.result === 'object' ? (c.result as Res) : undefined;

/** «Cumple en 3 días · Cumple 36» for the next birthday, or null. */
export function useBirthdayLine() {
  const { t, i18n } = useTranslation();
  return (c: Pick<ContactItem, 'birthday' | 'daysToBirthday' | 'turns'>): string | null => {
    const date = birthdayLabel(c.birthday, i18n.language);
    if (!date) return null;
    const when =
      c.daysToBirthday === 0
        ? t('agenda.card.birthdayToday')
        : c.daysToBirthday !== null
          ? t('agenda.card.birthdayNext', { count: c.daysToBirthday })
          : null;
    const turns = c.turns !== null ? t('agenda.card.turns', { count: c.turns }) : null;
    return [date, when, turns].filter(Boolean).join(' · ');
  };
}

/** Phone / email links and the birthday, shared by the card and Pendientes → Contactos. */
export function ContactDetails({ contact }: { contact: ContactItem }) {
  const { t } = useTranslation();
  const birthday = useBirthdayLine()(contact);
  const phone = contact.phones[0];
  const email = contact.emails[0];
  return (
    <>
      {phone && (
        <a
          className="res__contact-link tnum"
          href={telHref(phone)}
          aria-label={t('contacts.callAria', { name: contact.name })}
        >
          <Icon name="phone" size={13} />
          {phone}
        </a>
      )}
      {email && (
        <a
          className="res__contact-link"
          href={`mailto:${email}`}
          aria-label={t('contacts.mailAria', { name: contact.name })}
        >
          <Icon name="mail" size={13} />
          {email}
        </a>
      )}
      {birthday && (
        <p className="meta res__repeat">
          <Icon name="gift" size={13} />
          {birthday}
        </p>
      )}
    </>
  );
}

/** «Contacto» card for `contact_upsert`. */
export function ContactCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  return (
    <>
      {calls.map((call, i) => {
        const res = resOf(call);
        const args = (call.args ?? {}) as { name?: string };
        const tag = t(
          res?.status === 'updated' ? 'agenda.card.contactUpdated' : 'agenda.card.contact'
        );
        if (!res)
          return (
            <ResultCard key={i} kind="contact" icon="user" tag={tag} running>
              <p className="res__title">{args.name ?? t('app.card.saving')}</p>
            </ResultCard>
          );
        if (res.status === 'needs_clarification') return null;
        const contact = res.contact as ContactItem | undefined;
        const failure = errorOf(res);
        if (failure || !contact)
          return (
            <FailureCard
              key={i}
              icon="user"
              tag={tag}
              title={args.name}
              error={res.message ?? failure ?? 'error'}
            />
          );
        return (
          <ResultCard key={i} kind="contact" icon="user" tag={tag}>
            <p className="res__title">{contact.name}</p>
            {contact.aliases.length > 0 && <p className="meta">{contact.aliases.join(', ')}</p>}
            <ContactDetails contact={contact} />
            <Link to="/tasks" state={{ tab: 'contacts' }} className="link-btn w-fit text-xs">
              {t('agenda.card.openContacts')}
            </Link>
          </ResultCard>
        );
      })}
    </>
  );
}

/** «Nota editada» card for `update_note`. */
export function NoteEditedCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  const tag = t('agenda.card.noteEdited');
  return (
    <>
      {calls.map((call, i) => {
        const res = resOf(call);
        if (!res)
          return (
            <ResultCard key={i} kind="note" icon="pencil" tag={tag} running>
              <p className="res__title">{t('app.card.saving')}</p>
            </ResultCard>
          );
        if (res.status === 'needs_clarification') return null;
        const note = res.note as NoteItem | undefined;
        const failure = errorOf(res);
        if (failure || !note)
          return (
            <FailureCard
              key={i}
              icon="pencil"
              tag={tag}
              error={res.message ?? failure ?? 'error'}
            />
          );
        const [first, ...rest] = note.content
          .split(/\n+/)
          .map((l) => l.replace(/^\s*[-*•]\s*/, '').trim())
          .filter(Boolean);
        const previous = typeof res.previous === 'string' ? res.previous : null;
        return (
          <ResultCard key={i} kind="note" icon="pencil" tag={tag}>
            <p className="res__title">{first}</p>
            {rest.length > 0 && (
              <ul className="res__list">
                {rest.slice(0, 6).map((l, j) => (
                  <li key={j}>{l}</li>
                ))}
              </ul>
            )}
            {(note.tags?.length ?? 0) > 0 && (
              <p className="res__tags">
                {note.tags!.map((tagName) => (
                  <span key={tagName} className="chip chip--tag">
                    #{tagName}
                  </span>
                ))}
              </p>
            )}
            {previous && previous !== note.content && (
              <p className="meta res__before">
                <span className="res__before-label">{t('agenda.card.before')}</span>{' '}
                <del>{previous.replace(/\s+/g, ' ').slice(0, 140)}</del>
              </p>
            )}
          </ResultCard>
        );
      })}
    </>
  );
}
