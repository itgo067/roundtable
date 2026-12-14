import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api-client';
import { assistantApi, type ContactInput, type ContactItem } from '../../lib/assistant-api';
import { birthdayLabel, contactInitials } from '../../lib/contacts-format';
import { Icon } from '../ui/Icon';
import { ContactDetails } from '../tool-cards/ContactCards';
import { EmptyState, ListSkeleton, LoadError, useDraft } from './shared';

/**
 * «Contactos»: the people the assistant knows (phase 2). Search by name,
 * nickname, phone or email; add, edit and delete; the next birthdays on top.
 * The agent reads the same contacts («llama a Marta»).
 */

const UPCOMING_DAYS = 30;

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/** `1990-11-12` / `--11-12` → its parts for the form. */
function birthdayParts(b: string | null): { year: string; month: string; day: string } {
  const m = b ? /^(?:(\d{4})|-)-(\d{2})-(\d{2})$/.exec(b) : null;
  return m
    ? { year: m[1] ?? '', month: String(Number(m[2])), day: String(Number(m[3])) }
    : { year: '', month: '', day: '' };
}

function ContactForm({
  contact,
  label,
  onSaved,
  onClose,
}: {
  contact?: ContactItem;
  label: string;
  onSaved: (c: ContactItem) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const start = birthdayParts(contact?.birthday ?? null);
  const [name, setName] = useState(contact?.name ?? '');
  const [aliases, setAliases] = useState(contact?.aliases.join(', ') ?? '');
  const [phone, setPhone] = useState(contact?.phones[0] ?? '');
  const [email, setEmail] = useState(contact?.emails[0] ?? '');
  const [day, setDay] = useState(start.day);
  const [month, setMonth] = useState(start.month);
  const [year, setYear] = useState(start.year);
  const [notes, setNotes] = useState(contact?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const months = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(i18n.language, { month: 'long', timeZone: 'UTC' });
    return Array.from({ length: 12 }, (_, i) => fmt.format(new Date(Date.UTC(2000, i, 15))));
  }, [i18n.language]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const mm = month.padStart(2, '0');
    const dd = day.padStart(2, '0');
    const birthday =
      month && day ? (year.trim() ? `${year.trim()}-${mm}-${dd}` : `--${mm}-${dd}`) : null;
    const body: ContactInput & { name: string } = {
      name: name.trim(),
      aliases: splitList(aliases),
      // Only the first phone / email is edited here; the others are kept.
      phones: [phone.trim(), ...(contact?.phones.slice(1) ?? [])].filter(Boolean),
      emails: [email.trim(), ...(contact?.emails.slice(1) ?? [])].filter(Boolean),
      birthday,
      notes: notes.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const res = contact
        ? await assistantApi.updateContact(contact.id, body)
        : await assistantApi.createContact(body);
      onSaved(res.contact);
      onClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '';
      setError(
        err instanceof ApiError && err.status === 422
          ? /exist/i.test(msg)
            ? t('contacts.duplicate')
            : /birthday|date/i.test(msg)
              ? t('contacts.badBirthday')
              : t('contacts.failed')
          : t('contacts.failed')
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="panel panel--pad ag-form ct-form"
      aria-label={label}
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="ag-form__grid">
        <label className="field ag-form__wide">
          <span className="field__label">{t('contacts.name')}</span>
          <input
            className="input"
            value={name}
            maxLength={200}
            required
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field__label">{t('contacts.phone')}</span>
          <input
            className="input tnum"
            type="tel"
            value={phone}
            maxLength={200}
            onChange={(e) => setPhone(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field__label">{t('contacts.email')}</span>
          <input
            className="input"
            type="email"
            value={email}
            maxLength={200}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <fieldset className="field ag-form__wide ct-form__bday">
          <legend className="field__label">{t('contacts.birthday')}</legend>
          <label className="sr-only" htmlFor={`${ids}-day`}>
            {t('contacts.day')}
          </label>
          <select
            id={`${ids}-day`}
            className="input"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          >
            <option value="">{t('contacts.day')}</option>
            {Array.from({ length: 31 }, (_, i) => (
              <option key={i} value={String(i + 1)}>
                {i + 1}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor={`${ids}-month`}>
            {t('contacts.month')}
          </label>
          <select
            id={`${ids}-month`}
            className="input"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          >
            <option value="">{t('contacts.month')}</option>
            {months.map((m, i) => (
              <option key={i} value={String(i + 1)}>
                {m}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor={`${ids}-year`}>
            {t('contacts.birthdayYear')}
          </label>
          <input
            id={`${ids}-year`}
            className="input tnum ct-form__year"
            inputMode="numeric"
            pattern="\d{4}"
            maxLength={4}
            placeholder={t('contacts.birthdayYear')}
            value={year}
            onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))}
          />
          <span className="field__hint">{t('contacts.birthdayHint')}</span>
        </fieldset>
        <label className="field ag-form__wide">
          <span className="field__label">{t('contacts.aliases')}</span>
          <input
            className="input"
            value={aliases}
            placeholder={t('contacts.aliasesHint')}
            onChange={(e) => setAliases(e.target.value)}
          />
        </label>
        <label className="field ag-form__wide">
          <span className="field__label">{t('contacts.notes')}</span>
          <textarea
            className="input ct-form__notes"
            value={notes}
            maxLength={4000}
            rows={2}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="field__error">
          {error}
        </p>
      )}
      <div className="ag-form__foot">
        <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
          {t('contacts.cancel')}
        </button>
        <button type="submit" className="btn-primary btn-sm" disabled={busy || !name.trim()}>
          {t('contacts.save')}
        </button>
      </div>
    </form>
  );
}

function ContactRow({
  contact,
  onChanged,
  onDeleted,
}: {
  contact: ContactItem;
  onChanged: (c: ContactItem) => void;
  onDeleted: (id: string) => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [failed, setFailed] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const trashRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  useEffect(() => {
    if (confirm) keepRef.current?.focus();
  }, [confirm]);

  const remove = async () => {
    try {
      await assistantApi.deleteContact(contact.id);
      onDeleted(contact.id);
    } catch {
      setFailed(true);
    }
  };

  if (editing)
    return (
      <li className="ct-row ct-row--editing">
        <ContactForm
          contact={contact}
          label={t('contacts.editAria', { name: contact.name })}
          onSaved={onChanged}
          onClose={() => setEditing(false)}
        />
      </li>
    );
  return (
    <li className="row ct-row">
      <span className="ct-row__avatar" aria-hidden>
        {contactInitials(contact.name)}
      </span>
      <div className="row__main ct-row__main">
        <p className="task-row__text">{contact.name}</p>
        {contact.aliases.length > 0 && <p className="row__meta">{contact.aliases.join(', ')}</p>}
        <div className="ct-row__details">
          <ContactDetails contact={contact} />
        </div>
        {contact.notes && <p className="row__meta ct-row__notes">{contact.notes}</p>}
        {confirm && (
          <div role="alertdialog" aria-labelledby={`${ids}-q`} className="ag-confirm">
            <p id={`${ids}-q`}>{t('contacts.confirmDelete', { name: contact.name })}</p>
            <div className="ag-confirm__row">
              <button
                ref={keepRef}
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => {
                  setConfirm(false);
                  trashRef.current?.focus();
                }}
              >
                {t('agenda.keep')}
              </button>
              <button type="button" className="btn-danger btn-sm" onClick={() => void remove()}>
                {t('contacts.confirmYes')}
              </button>
            </div>
          </div>
        )}
        {failed && (
          <p role="alert" className="field__error">
            {t('contacts.failed')}
          </p>
        )}
      </div>
      <div className="row__actions">
        <button
          ref={editRef}
          type="button"
          className="icon-btn icon-btn--sm"
          aria-label={t('contacts.editAria', { name: contact.name })}
          title={t('contacts.edit')}
          onClick={() => setEditing(true)}
        >
          <Icon name="pencil" size={15} />
        </button>
        <button
          ref={trashRef}
          type="button"
          className="icon-btn icon-btn--sm"
          aria-expanded={confirm}
          aria-label={t('contacts.deleteAria', { name: contact.name })}
          title={t('contacts.delete')}
          onClick={() => setConfirm(true)}
        >
          <Icon name="trash" size={15} />
        </button>
      </div>
    </li>
  );
}

export function ContactsPanel() {
  const { t, i18n } = useTranslation();
  const draft = useDraft();
  const ids = useId();
  const [query, setQuery] = useState('');
  const [contacts, setContacts] = useState<ContactItem[] | null>(null);
  const [error, setError] = useState(false);
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);

  const load = useCallback((q: string) => {
    setError(false);
    assistantApi
      .contacts(q.trim() || undefined)
      .then((r) => setContacts(r.contacts))
      .catch(() => setError(true));
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => load(query), query ? 200 : 0);
    return () => clearTimeout(timer);
  }, [query, load]);

  const upcoming = (contacts ?? [])
    .filter((c) => c.daysToBirthday !== null && c.daysToBirthday <= UPCOMING_DAYS)
    .sort((a, b) => (a.daysToBirthday ?? 0) - (b.daysToBirthday ?? 0))
    .slice(0, 6);

  return (
    <div className="ct">
      <div className="ag-add ct__bar">
        <label htmlFor={`${ids}-q`} className="sr-only">
          {t('contacts.search')}
        </label>
        <input
          id={`${ids}-q`}
          type="search"
          className="input"
          value={query}
          placeholder={t('contacts.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          ref={addRef}
          type="button"
          className="btn-secondary"
          aria-expanded={adding}
          aria-label={t('contacts.add')}
          onClick={() => setAdding(!adding)}
        >
          <Icon name="plus" size={16} />
          <span className="ag-add__label">{t('contacts.add')}</span>
        </button>
      </div>
      {adding && (
        <ContactForm
          label={t('contacts.add')}
          onSaved={() => load(query)}
          onClose={() => {
            setAdding(false);
            addRef.current?.focus();
          }}
        />
      )}
      {!query && upcoming.length > 0 && (
        <section className="section ct__upcoming" aria-labelledby={`${ids}-up`}>
          <h2 id={`${ids}-up`} className="section__title">
            {t('contacts.upcoming')}
          </h2>
          <ul className="ct__chips">
            {upcoming.map((c) => (
              <li key={c.id} className="chip ct__chip">
                <Icon name="gift" size={13} />
                <span>{c.name}</span>
                <span className="tnum ct__chip-day">
                  {c.daysToBirthday === 0
                    ? t('agenda.card.birthdayToday')
                    : birthdayLabel(
                        c.nextBirthday ? `--${c.nextBirthday.slice(5)}` : null,
                        i18n.language
                      )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {error ? (
        <LoadError message={t('tasks.loadError')} onRetry={() => load(query)} />
      ) : contacts === null ? (
        <ListSkeleton />
      ) : contacts.length === 0 ? (
        query ? (
          <div className="ag-nomatch">
            <p className="ag-day__empty">{t('contacts.noMatch', { q: query })}</p>
            <button type="button" className="link-btn" onClick={() => setQuery('')}>
              {t('app.mesas.clear')}
            </button>
          </div>
        ) : (
          <EmptyState
            title={t('contacts.emptyTitle')}
            hint={t('contacts.emptyHint')}
            onAsk={() => draft(t('contacts.emptyDraft'))}
          />
        )
      ) : (
        <>
          <p className="meta ct__count tnum">{t('contacts.count', { count: contacts.length })}</p>
          <ul className="panel rows ct__list">
            {contacts.map((c) => (
              <ContactRow
                key={c.id}
                contact={c}
                onChanged={(next) =>
                  setContacts((prev) => prev?.map((x) => (x.id === next.id ? next : x)) ?? prev)
                }
                onDeleted={(id) => setContacts((prev) => prev?.filter((x) => x.id !== id) ?? prev)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
