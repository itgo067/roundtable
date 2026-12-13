/**
 * Per-provider "how do I get an API key?" guidance for first-run onboarding
 * and the Settings > Providers list.
 *
 * Roundtable is free and bring-your-own-key: the user pastes a key from the
 * model provider, and that provider bills usage directly. The biggest barrier
 * for non-technical users is not knowing what an API key is or where to get
 * one, so for the common providers we link straight to the page that creates
 * a key and give a recognisable key prefix as the input placeholder.
 *
 * Only providers whose key page we are confident about are listed; everything
 * else falls back to the provider docs link that comes from the catalog.
 * `freeTier` is a hint ("has a free tier at the time of writing"); the UI
 * always tells the user to check the provider's own pricing.
 */

export type ProviderAuthKind = 'apiKey' | 'cloud';

export interface ProviderGuide {
  /** Page where a signed-in user creates an API key. */
  keyUrl?: string;
  /** Typical key prefix, used as the input placeholder (e.g. "sk-ant-"). */
  keyPrefix?: string;
  /** Provider offers a free tier / free models at the time of writing. */
  freeTier?: boolean;
  /**
   * `cloud` = needs cloud-account credentials (AWS, Azure) rather than a
   * single pasted key; shown last and labelled as advanced in onboarding.
   */
  kind: ProviderAuthKind;
}

export const PROVIDER_GUIDES: Readonly<Record<string, ProviderGuide>> = {
  google: {
    kind: 'apiKey',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyPrefix: 'AIza',
    freeTier: true,
  },
  openrouter: {
    kind: 'apiKey',
    keyUrl: 'https://openrouter.ai/keys',
    keyPrefix: 'sk-or-',
    freeTier: true,
  },
  groq: {
    kind: 'apiKey',
    keyUrl: 'https://console.groq.com/keys',
    keyPrefix: 'gsk_',
    freeTier: true,
  },
  openai: {
    kind: 'apiKey',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyPrefix: 'sk-',
  },
  anthropic: {
    kind: 'apiKey',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyPrefix: 'sk-ant-',
  },
  mistral: {
    kind: 'apiKey',
    keyUrl: 'https://console.mistral.ai/api-keys',
    freeTier: true,
  },
  deepseek: {
    kind: 'apiKey',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    keyPrefix: 'sk-',
  },
  xai: {
    kind: 'apiKey',
    keyUrl: 'https://console.x.ai',
    keyPrefix: 'xai-',
  },
  cohere: {
    kind: 'apiKey',
    keyUrl: 'https://dashboard.cohere.com/api-keys',
    freeTier: true,
  },
  togetherai: {
    kind: 'apiKey',
    keyUrl: 'https://api.together.ai/settings/api-keys',
  },
  'fireworks-ai': {
    kind: 'apiKey',
    keyUrl: 'https://fireworks.ai/account/api-keys',
    keyPrefix: 'fw_',
  },
  perplexity: {
    kind: 'apiKey',
    keyUrl: 'https://www.perplexity.ai/settings/api',
    keyPrefix: 'pplx-',
  },
  'amazon-bedrock': { kind: 'cloud' },
  azure: { kind: 'cloud' },
};

/**
 * Order in which providers are suggested to a first-time user: free tiers
 * and simple single-key sign-ups first, cloud-credential providers last.
 */
export const RECOMMENDED_PROVIDER_ORDER: readonly string[] = [
  'google',
  'openrouter',
  'groq',
  'openai',
  'anthropic',
  'mistral',
  'deepseek',
  'xai',
];

export function getProviderGuide(providerId: string | null | undefined): ProviderGuide | null {
  if (!providerId) return null;
  return PROVIDER_GUIDES[providerId] ?? null;
}

/**
 * Stable sort for first-run lists: recommended providers first (in
 * `RECOMMENDED_PROVIDER_ORDER`), then the rest in their original order, and
 * cloud-credential providers (Bedrock, Azure) at the very end.
 * Pure — returns a new array, never mutates the input.
 */
export function sortProvidersForOnboarding<T extends { id: string }>(providers: readonly T[]): T[] {
  const rank = (id: string): number => {
    const idx = RECOMMENDED_PROVIDER_ORDER.indexOf(id);
    if (idx !== -1) return idx;
    if (PROVIDER_GUIDES[id]?.kind === 'cloud') return 2000;
    return 1000;
  };
  return providers
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p.id) - rank(b.p.id) || a.i - b.i)
    .map(({ p }) => p);
}

/** Input placeholder for an API key field: the provider's key prefix, if known. */
export function apiKeyPlaceholder(providerId: string | null | undefined): string {
  const prefix = getProviderGuide(providerId)?.keyPrefix;
  return prefix ? `${prefix}…` : '…';
}
