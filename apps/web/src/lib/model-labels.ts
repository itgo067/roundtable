/**
 * Plain-language labels for the model picker. The catalog describes models in
 * engineer shorthand ("text + image + reasoning + tools, 1M context") and by
 * provider id ("deepseek"); people choosing a model need «Lee imágenes ·
 * Razona» and «DeepSeek». Pure helpers: the caller translates the keys.
 */

export type ModelTraitKey =
  | 'images'
  | 'pdf'
  | 'audio'
  | 'reasoning'
  | 'tools'
  | 'longContext'
  | 'veryLongContext';

const CAPABILITY_TRAITS: Record<string, ModelTraitKey> = {
  image: 'images',
  pdf: 'pdf',
  audio: 'audio',
  reasoning: 'reasoning',
  tools: 'tools',
};

/** Context sizes (tokens) from which a model reads as «long» / «very long». */
export const LONG_CONTEXT = 128_000;
export const VERY_LONG_CONTEXT = 500_000;

function parseContext(part: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([KM])?\s+context$/i.exec(part.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? '').toUpperCase();
  return unit === 'M' ? n * 1_000_000 : unit === 'K' ? n * 1_000 : n;
}

/**
 * Traits of a model, in a stable order, from its catalog description (and
 * capability list when present). `rest` keeps a description that is not the
 * catalog shorthand (a human sentence), so nothing is lost.
 */
export function modelTraits(
  description: string | null | undefined,
  capabilities?: readonly string[]
): { traits: ModelTraitKey[]; rest: string | null } {
  const found = new Set<ModelTraitKey>();
  let recognised = false;
  let rest: string | null = null;
  const text = (description ?? '').trim();
  if (text) {
    for (const raw of text.split(',')) {
      const part = raw.trim();
      if (!part) continue;
      const ctx = parseContext(part);
      if (ctx !== null) {
        recognised = true;
        if (ctx >= VERY_LONG_CONTEXT) found.add('veryLongContext');
        else if (ctx >= LONG_CONTEXT) found.add('longContext');
        continue;
      }
      const caps = part.split('+').map((c) => c.trim().toLowerCase());
      if (caps.every((c) => c === 'text' || c in CAPABILITY_TRAITS)) {
        recognised = true;
        for (const c of caps) if (CAPABILITY_TRAITS[c]) found.add(CAPABILITY_TRAITS[c]!);
        continue;
      }
      rest = text;
    }
  }
  for (const c of capabilities ?? []) {
    const key = CAPABILITY_TRAITS[c.toLowerCase()];
    if (key) found.add(key);
  }
  const order: ModelTraitKey[] = [
    'images',
    'pdf',
    'audio',
    'reasoning',
    'tools',
    'veryLongContext',
    'longContext',
  ];
  return {
    traits: order.filter((k) => found.has(k)),
    rest: recognised && rest === null ? null : rest,
  };
}

/**
 * A model's traits as one localized line («Lee imágenes · Razona · Contexto
 * largo»). The API's `description` is an English summary («text + image,
 * 200K context»): lists in the UI never show it raw.
 */
export function modelTraitLine(
  t: (key: string) => string,
  description: string | null | undefined,
  capabilities?: readonly string[]
): string {
  const { traits, rest } = modelTraits(description, capabilities);
  return [...traits.map((k) => t(`app.bar.trait.${k}`)), ...(rest ? [rest] : [])].join(' · ');
}

const PROVIDER_NAMES: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  'google-vertex': 'Google Vertex AI',
  deepseek: 'DeepSeek',
  mistral: 'Mistral',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  xai: 'xAI',
  cohere: 'Cohere',
  perplexity: 'Perplexity',
  togetherai: 'Together AI',
  'fireworks-ai': 'Fireworks AI',
  azure: 'Azure OpenAI',
  'amazon-bedrock': 'Amazon Bedrock',
  minimax: 'MiniMax',
  'minimax-coding-plan': 'MiniMax',
  moonshotai: 'Moonshot AI',
  alibaba: 'Alibaba Qwen',
  zhipuai: 'Zhipu AI',
  cerebras: 'Cerebras',
  ollama: 'Ollama',
  huggingface: 'Hugging Face',
  'github-copilot': 'GitHub Copilot',
  'github-models': 'GitHub Models',
};

/**
 * Display name of a provider id. Known ids use their brand name; unknown ones
 * are title-cased ("my-gateway" -> "My Gateway"). `catalog` (id -> name) wins
 * when the caller has the provider catalog loaded.
 */
export function providerName(
  id: string | null | undefined,
  catalog?: ReadonlyMap<string, string>
): string {
  if (!id) return '';
  const fromCatalog = catalog?.get(id);
  if (fromCatalog) return fromCatalog;
  if (PROVIDER_NAMES[id]) return PROVIDER_NAMES[id]!;
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * A readable name for a raw model id when the model list does not know it:
 * «gpt-5.6-luna» → «GPT-5.6 Luna», «claude-sonnet-4-5» → «Claude Sonnet 4.5».
 */
export function prettyModelId(id: string): string {
  // «openai:gpt-4o» (Council ids) and «meta/llama-3» (gateways): the model part.
  const cut = Math.max(id.lastIndexOf('/'), id.lastIndexOf(':'));
  const base = cut >= 0 ? id.slice(cut + 1) : id;
  return (
    base
      .split(/[-_]/)
      .filter(Boolean)
      .map((part) =>
        /^(gpt|o\d|glm|gemma)/i.test(part) && part.length <= 6
          ? part.toUpperCase()
          : part.charAt(0).toUpperCase() + part.slice(1)
      )
      .join(' ')
      .replace(/^GPT (\d)/, 'GPT-$1')
      .replace(/(\d) (\d)\b/g, '$1.$2')
      // OpenAI writes its size suffixes in lower case: «GPT-4o mini», «GPT-5 nano».
      .replace(
        /^(GPT-\S+) (Mini|Nano)\b/,
        (_, head: string, size: string) => `${head} ${size.toLowerCase()}`
      )
  );
}

/**
 * A display name without build suffixes: «GPT-5.6 Luna 1017» → «GPT-5.6 Luna»,
 * «Claude Sonnet 4 20250514» → «Claude Sonnet 4». Dates and 4+ digit build
 * numbers go; real version numbers («4.5», «2.5») stay.
 */
export function cleanModelName(name: string): string {
  const cleaned = name
    .replace(/[\s-]+(\d{4}-\d{2}-\d{2}|\d{8}|\d{4,})(?=\s|$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || name;
}
