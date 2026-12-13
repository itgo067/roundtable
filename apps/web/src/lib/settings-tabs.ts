/**
 * Settings sections are deep-linkable via `?tab=<key>` so CTAs like
 * "Go to Providers" land on the Providers section instead of Profile.
 */

export const SETTINGS_TABS = [
  'profile',
  'appearance',
  'sessions',
  'providers',
  'models',
  'council',
  'connectors',
  'computer',
  'skills',
  'memory',
  'data',
  'usage',
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

/**
 * Old or localized ids that still arrive in links (bookmarks, the Google OAuth
 * callback of older API builds, tool cards): Integrations and MCP were unified
 * into Connectors.
 */
export const LEGACY_SETTINGS_TABS: Readonly<Record<string, SettingsTab>> = {
  integrations: 'connectors',
  mcp: 'connectors',
  conectores: 'connectors',
  computadora: 'computer',
};

/** Where each section sits in the side list (a hairline separates groups). */
export const SETTINGS_TAB_GROUPS: ReadonlyArray<ReadonlyArray<SettingsTab>> = [
  ['profile', 'appearance', 'sessions'],
  ['providers', 'models', 'council'],
  ['connectors', 'computer', 'skills', 'memory'],
  ['data', 'usage'],
];

/**
 * The tabs this instance shows, in side-list order. «Computadora» shows in
 * every edition: each one has a computer to name (this device or the
 * server) even when it offers no controls.
 */
export function visibleSettingsTabs(): SettingsTab[] {
  return SETTINGS_TAB_GROUPS.flat();
}

export function isSettingsTab(value: unknown): value is SettingsTab {
  return typeof value === 'string' && (SETTINGS_TABS as readonly string[]).includes(value);
}

/** A current tab id, or the section a legacy id now lives in; null otherwise. */
export function normalizeSettingsTab(value: unknown): SettingsTab | null {
  if (isSettingsTab(value)) return value;
  if (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(LEGACY_SETTINGS_TABS, value)
  ) {
    return LEGACY_SETTINGS_TABS[value]!;
  }
  return null;
}

/** Path that opens Settings on the given tab. */
export function settingsTabPath(tab: SettingsTab): string {
  return tab === 'profile' ? '/settings' : `/settings?tab=${tab}`;
}

/**
 * Which tab Settings opens on:
 * 1. an explicit `?tab=` (current id, or a legacy one mapped to its new home);
 * 2. the legacy `/settings/usage` path;
 * 3. the Codex OAuth callback (`?codex=…`), whose notice lives on Providers;
 * 4. the Google OAuth callback (`?google=…`), whose notice lives on Connectors;
 * 5. Profile.
 */
export function resolveInitialSettingsTab(pathname: string, search: string): SettingsTab {
  const params = new URLSearchParams(search);
  const tab = normalizeSettingsTab(params.get('tab'));
  if (tab) return tab;
  if (pathname.endsWith('/usage')) return 'usage';
  if (params.has('codex')) return 'providers';
  if (params.has('google')) return 'connectors';
  return 'profile';
}
