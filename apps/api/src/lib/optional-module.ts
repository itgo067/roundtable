/**
 * Resolves the default export of a dynamically imported module under both
 * module systems: ESM gives `{ default: value }`, while a CommonJS build
 * (the compiled API) wraps module.exports, so the value lands on
 * `{ default: { default: value } }`.
 */
export function resolveDefaultExport<T>(
  mod: unknown,
  isValue: (value: unknown) => value is T
): T | null {
  const first = (mod as { default?: unknown } | null)?.default;
  if (isValue(first)) return first;
  const second = (first as { default?: unknown } | null | undefined)?.default;
  return isValue(second) ? second : null;
}
