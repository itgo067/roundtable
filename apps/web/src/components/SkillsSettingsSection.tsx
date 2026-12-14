import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SKILL_NAME_PATTERN, useSkills, type UserSkill } from '../hooks/useSkills';
import { ConfirmActionModal } from './ConfirmActionModal';
import { SectionHead } from './settings/SectionHead';
import { Icon } from './ui/Icon';

interface FormState {
  id: string | null;
  name: string;
  description: string;
  instructions: string;
}

const EMPTY: FormState = { id: null, name: '', description: '', instructions: '' };

/** Settings > Skills: built-in catalog (read-only) plus the user's own skills (CRUD). */
export function SkillsSettingsSection({ headingId = 'skills-title' }: { headingId?: string }) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const skills = useSkills();
  const [form, setForm] = useState<FormState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<UserSkill | null>(null);
  const language = i18n.language?.toLowerCase().startsWith('en') ? 'en' : 'es';

  const nameValid = form ? SKILL_NAME_PATTERN.test(form.name) : false;
  const canSave =
    form !== null && nameValid && form.description.trim() !== '' && form.instructions.trim() !== '';

  const save = async () => {
    if (!form || !canSave) return;
    const input = {
      name: form.name,
      description: form.description.trim(),
      instructions: form.instructions.trim(),
    };
    try {
      if (form.id) await skills.updateSkill(form.id, input);
      else await skills.createSkill(input);
      setForm(null);
    } catch {
      // The hook already exposes the error message.
    }
  };

  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.skills')}
        description={t('settings.skills.subtitle')}
      />

      {skills.error && (
        <div role="alert" className="notice settings-block" data-tone="danger">
          <span>{skills.error}</span>
        </div>
      )}

      <div className="section">
        <SectionHead
          level={3}
          title={t('settings.skills.mineTitle')}
          actions={
            !form ? (
              <button type="button" className="btn-secondary" onClick={() => setForm(EMPTY)}>
                <Icon name="plus" size={16} />
                {t('settings.skills.add')}
              </button>
            ) : null
          }
        />

        {form && (
          <form
            className="panel panel--pad settings-block settings-form"
            data-tone="accent"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="field">
              <label htmlFor={`${ids}-name`} className="field__label">
                {t('settings.skills.nameLabel')}
              </label>
              <div className="skill-name">
                <span aria-hidden>/</span>
                <input
                  id={`${ids}-name`}
                  className="input"
                  value={form.name}
                  maxLength={48}
                  placeholder="weekly-report"
                  onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })}
                  aria-invalid={form.name !== '' && !nameValid}
                  aria-describedby={`${ids}-name-hint`}
                />
              </div>
              <p
                id={`${ids}-name-hint`}
                className={form.name !== '' && !nameValid ? 'field__error' : 'field__hint'}
              >
                {t('settings.skills.nameHint')}
              </p>
            </div>
            <div className="field">
              <label htmlFor={`${ids}-desc`} className="field__label">
                {t('settings.skills.descriptionLabel')}
              </label>
              <input
                id={`${ids}-desc`}
                className="input"
                value={form.description}
                maxLength={200}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor={`${ids}-instr`} className="field__label">
                {t('settings.skills.instructionsLabel')}
              </label>
              <textarea
                id={`${ids}-instr`}
                className="input settings-textarea settings-textarea--tall"
                rows={10}
                maxLength={20000}
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                aria-describedby={`${ids}-instr-hint`}
              />
              <p id={`${ids}-instr-hint`} className="field__hint">
                {t('settings.skills.instructionsHint')}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={!canSave || skills.saving} className="btn-primary">
                {skills.saving ? t('settings.skills.saving') : t('settings.skills.save')}
              </button>
              <button type="button" className="btn-ghost" onClick={() => setForm(null)}>
                {t('settings.skills.cancel')}
              </button>
            </div>
          </form>
        )}

        {skills.loading ? (
          <p className="row__meta" role="status">
            {t('settings.skills.loading')}
          </p>
        ) : skills.userSkills.length === 0 && !form ? (
          <div className="empty">
            <p className="empty__body">{t('settings.skills.empty')}</p>
          </div>
        ) : skills.userSkills.length > 0 ? (
          <ul className="panel rows" aria-label={t('settings.skills.mineTitle')}>
            {skills.userSkills.map((s) => (
              <li key={s.id} className="row">
                <div className="row__main">
                  <p className="row__title skill-slug">/{s.name}</p>
                  <p className="row__meta">{s.description}</p>
                </div>
                <div className="row__actions">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() =>
                      setForm({
                        id: s.id,
                        name: s.name,
                        description: s.description,
                        instructions: s.instructions,
                      })
                    }
                  >
                    {t('settings.skills.edit')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    data-tone="danger"
                    onClick={() => setPendingDelete(s)}
                  >
                    {t('settings.skills.delete')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {skills.builtin.length > 0 && (
        <div className="section">
          <SectionHead level={3} title={t('settings.skills.builtinTitle')} />
          <ul className="panel rows" aria-label={t('settings.skills.builtinTitle')}>
            {skills.builtin.map((s) => (
              <li key={s.name} className="row">
                <div className="row__main">
                  <p className="row__title">
                    <span className="skill-slug">/{s.name}</span>
                    <span className="skill-title"> · {s.title[language]}</span>
                  </p>
                  <p className="row__meta">{s.description[language]}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {pendingDelete && (
        <ConfirmActionModal
          title={t('settings.skills.deleteTitle')}
          message={t('settings.skills.deleteMessage', { name: pendingDelete.name })}
          confirmLabel={t('settings.skills.delete')}
          cancelLabel={t('settings.skills.cancel')}
          destructive
          loading={skills.deletingId === pendingDelete.id}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            void skills
              .deleteSkill(pendingDelete.id)
              .then(() => setPendingDelete(null))
              .catch(() => setPendingDelete(null));
          }}
        />
      )}
    </section>
  );
}
