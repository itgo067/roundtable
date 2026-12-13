import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiDelete, apiPatch, apiPost } from '../lib/api-client';
import { friendlyError } from '../lib/settings-errors';
import { storage } from '../lib/storage';

export interface LocalizedText {
  es: string;
  en: string;
}

export interface BuiltinSkill {
  name: string;
  title: LocalizedText;
  description: LocalizedText;
  instructions: string;
}

export interface UserSkill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  createdAt: string;
  updatedAt: string;
}

export interface SkillsResponse {
  builtin: BuiltinSkill[];
  user: UserSkill[];
}

export interface SkillInput {
  name: string;
  description: string;
  instructions: string;
}

/** One entry of the composer's `/skill` autocomplete. */
export interface SkillOption {
  name: string;
  title: string;
  description: string;
  source: 'builtin' | 'user';
}

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;

function lang(language: string | undefined): 'es' | 'en' {
  return language?.toLowerCase().startsWith('en') ? 'en' : 'es';
}

/** Flattens the API response into autocomplete options for the UI language. */
export function toSkillOptions(data: SkillsResponse, language?: string): SkillOption[] {
  const l = lang(language);
  return [
    ...data.builtin.map((s) => ({
      name: s.name,
      title: s.title[l],
      description: s.description[l],
      source: 'builtin' as const,
    })),
    ...data.user.map((s) => ({
      name: s.name,
      title: s.name,
      description: s.description,
      source: 'user' as const,
    })),
  ];
}

function errorMessage(error: unknown, fallback: string): string {
  return friendlyError(error, fallback);
}

/** Skills catalog + CRUD for the user's own skills (Settings > Skills). */
export function useSkills() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<SkillsResponse>({ builtin: [], user: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const refetch = useCallback(() => {
    if (!storage.get('token')) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api<SkillsResponse>('/skills', { method: 'GET', skipCache: true })
      .then((res) => setData({ builtin: res?.builtin ?? [], user: res?.user ?? [] }))
      .catch((e) => setError(errorMessage(e, t('settings.skills.loadFailed'))))
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const createSkill = useCallback(
    async (input: SkillInput) => {
      setSaving(true);
      setError(null);
      try {
        const created = await apiPost<UserSkill>('/skills', input);
        setData((d) => ({
          ...d,
          user: [...d.user, created].sort((a, b) => a.name.localeCompare(b.name)),
        }));
        return created;
      } catch (e) {
        setError(errorMessage(e, t('settings.skills.saveFailed')));
        throw e;
      } finally {
        setSaving(false);
      }
    },
    [t]
  );

  const updateSkill = useCallback(
    async (id: string, input: SkillInput) => {
      setSaving(true);
      setError(null);
      try {
        const updated = await apiPatch<UserSkill>(`/skills/${encodeURIComponent(id)}`, input);
        setData((d) => ({ ...d, user: d.user.map((s) => (s.id === id ? updated : s)) }));
        return updated;
      } catch (e) {
        setError(errorMessage(e, t('settings.skills.saveFailed')));
        throw e;
      } finally {
        setSaving(false);
      }
    },
    [t]
  );

  const deleteSkill = useCallback(
    async (id: string) => {
      setDeletingId(id);
      setError(null);
      try {
        await apiDelete(`/skills/${encodeURIComponent(id)}`);
        setData((d) => ({ ...d, user: d.user.filter((s) => s.id !== id) }));
      } catch (e) {
        setError(errorMessage(e, t('settings.skills.deleteFailed')));
        throw e;
      } finally {
        setDeletingId(null);
      }
    },
    [t]
  );

  const options = useMemo(() => toSkillOptions(data, i18n.language), [data, i18n.language]);

  return {
    builtin: data.builtin,
    userSkills: data.user,
    options,
    loading,
    error,
    saving,
    deletingId,
    refetch,
    createSkill,
    updateSkill,
    deleteSkill,
  };
}

/**
 * Read-only skill options for the composer autocomplete. Fetched once per mount
 * (the 3 s GET cache dedupes simultaneous mounts); failures just mean no
 * suggestions.
 */
export function useSkillOptions(): SkillOption[] {
  const { i18n } = useTranslation();
  const [data, setData] = useState<SkillsResponse | null>(null);

  useEffect(() => {
    if (!storage.get('token')) return;
    let alive = true;
    api<SkillsResponse>('/skills', { method: 'GET' })
      .then((res) => {
        if (alive && res) setData({ builtin: res.builtin ?? [], user: res.user ?? [] });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  return useMemo(() => (data ? toSkillOptions(data, i18n.language) : []), [data, i18n.language]);
}
