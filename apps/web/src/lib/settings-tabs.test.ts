import { describe, it, expect } from 'vitest';
import {
  SETTINGS_TABS,
  SETTINGS_TAB_GROUPS,
  isSettingsTab,
  visibleSettingsTabs,
  normalizeSettingsTab,
  resolveInitialSettingsTab,
  settingsTabPath,
} from './settings-tabs';

describe('settings-tabs', () => {
  it('builds deep-link paths', () => {
    expect(settingsTabPath('profile')).toBe('/settings');
    expect(settingsTabPath('providers')).toBe('/settings?tab=providers');
    expect(settingsTabPath('memory')).toBe('/settings?tab=memory');
    expect(settingsTabPath('connectors')).toBe('/settings?tab=connectors');
    // Ajustes → Datos: import / export (native assistant phase 2).
    expect(settingsTabPath('data')).toBe('/settings?tab=data');
    expect(isSettingsTab('data')).toBe(true);
  });

  it('validates tab keys', () => {
    expect(isSettingsTab('usage')).toBe(true);
    expect(isSettingsTab('skills')).toBe(true);
    expect(isSettingsTab('connectors')).toBe(true);
    expect(settingsTabPath('skills')).toBe('/settings?tab=skills');
    expect(isSettingsTab('billing')).toBe(false);
    expect(isSettingsTab('plan')).toBe(false);
    expect(normalizeSettingsTab('billing')).toBeNull();
    expect(isSettingsTab(null)).toBe(false);
    // Integrations and MCP are no longer sections of their own.
    expect(isSettingsTab('integrations')).toBe(false);
    expect(isSettingsTab('mcp')).toBe(false);
  });

  it('maps the old Integrations and MCP ids to Connectors', () => {
    expect(normalizeSettingsTab('integrations')).toBe('connectors');
    expect(normalizeSettingsTab('mcp')).toBe('connectors');
    expect(normalizeSettingsTab('conectores')).toBe('connectors');
    expect(normalizeSettingsTab('providers')).toBe('providers');
    expect(normalizeSettingsTab('toString')).toBeNull();
    expect(normalizeSettingsTab('nope')).toBeNull();
    expect(resolveInitialSettingsTab('/settings', '?tab=integrations')).toBe('connectors');
    expect(resolveInitialSettingsTab('/settings', '?tab=mcp')).toBe('connectors');
  });

  it('resolves the initial tab with the documented precedence', () => {
    expect(resolveInitialSettingsTab('/settings', '?tab=providers')).toBe('providers');
    expect(resolveInitialSettingsTab('/settings/usage', '')).toBe('usage');
    expect(resolveInitialSettingsTab('/settings/usage', '?tab=memory')).toBe('memory');
    expect(resolveInitialSettingsTab('/settings', '?codex=connected')).toBe('providers');
    expect(resolveInitialSettingsTab('/settings', '?google=connected')).toBe('connectors');
    expect(
      resolveInitialSettingsTab('/settings', '?tab=integrations&google=error&reason=access_denied')
    ).toBe('connectors');
    expect(resolveInitialSettingsTab('/settings', '?tab=nope')).toBe('profile');
    expect(resolveInitialSettingsTab('/settings', '')).toBe('profile');
  });

  it('«Computadora» deep-links (also as ?tab=computadora) and shows in every edition', () => {
    expect(settingsTabPath('computer')).toBe('/settings?tab=computer');
    expect(resolveInitialSettingsTab('/settings', '?tab=computer')).toBe('computer');
    expect(normalizeSettingsTab('computadora')).toBe('computer');
    const tabs = visibleSettingsTabs();
    expect(tabs.indexOf('computer')).toBe(tabs.indexOf('connectors') + 1);
    expect(tabs).not.toContain('plan');
  });

  it('places every section in exactly one side-list group', () => {
    const grouped = SETTINGS_TAB_GROUPS.flat();
    expect([...grouped].sort()).toEqual([...SETTINGS_TABS].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });
});
