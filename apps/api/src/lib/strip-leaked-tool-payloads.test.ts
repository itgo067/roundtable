import { describe, expect, it } from 'vitest';
import { looksLikeToolPayload, stripLeakedToolPayloads } from './strip-leaked-tool-payloads';

describe('stripLeakedToolPayloads', () => {
  it('removes fenced json tool args mixed with prose', () => {
    const raw = `Voy a revisar tu calendario de hoy.

\`\`\`json
{
  "dateFrom": "2026-07-19T00:00:00Z",
  "dateTo": "2026-07-19T23:59:59Z"
}
\`\`\``;
    expect(stripLeakedToolPayloads(raw)).toBe('Voy a revisar tu calendario de hoy.');
  });

  it('clears message that is only a json fence', () => {
    const raw = '```json\n{"timeMinIso":"x","timeMaxIso":"y"}\n```';
    expect(stripLeakedToolPayloads(raw)).toBe('');
  });

  it('leaves normal prose alone', () => {
    expect(stripLeakedToolPayloads('Hola, ¿cómo estás?')).toBe('Hola, ¿cómo estás?');
  });

  it('keeps intentional JSON examples that are not tool-shaped', () => {
    // Intentional: Roundtable users often ask for JSON, so it must survive.
    const raw = 'Usa este ejemplo:\n```json\n{"hello":"world"}\n```';
    expect(stripLeakedToolPayloads(raw)).toBe(raw);
  });

  it('removes a leaked tool-call envelope', () => {
    const raw =
      'Déjame buscarlo.\n```json\n{"name":"web_search","arguments":{"query":"clima quito"}}\n```';
    expect(stripLeakedToolPayloads(raw)).toBe('Déjame buscarlo.');
  });

  it('removes a trailing bare tool-args object after prose', () => {
    const raw = 'Voy a buscar eso.\n{"query":"precio bitcoin hoy"}';
    expect(stripLeakedToolPayloads(raw)).toBe('Voy a buscar eso.');
  });

  it('clears a bare envelope that is the whole message', () => {
    expect(stripLeakedToolPayloads('{"tool":"run_python","args":{"code":"print(1)"}}')).toBe('');
  });

  it('removes <tool_call> markup', () => {
    const raw = 'Calculando.\n<tool_call>{"name":"run_python","arguments":{}}</tool_call>\nListo.';
    expect(stripLeakedToolPayloads(raw)).toBe('Calculando.\n\nListo.');
  });

  it('returns the raw text untouched (same string) when nothing leaked', () => {
    const raw = 'Texto\n\n\n\ncon saltos';
    expect(stripLeakedToolPayloads(raw)).toBe(raw);
  });

  it('keeps a JSON answer whose keys are domain data', () => {
    const raw = '{"nombre":"Ana","edad":30}';
    expect(stripLeakedToolPayloads(raw)).toBe(raw);
  });
});

describe('looksLikeToolPayload', () => {
  it('detects an envelope naming an active tool', () => {
    expect(looksLikeToolPayload('{"name":"todo_write"}', ['todo_write'])).toBe(true);
  });
  it('ignores non-objects', () => {
    expect(looksLikeToolPayload('[1,2]')).toBe(false);
  });
  it('falls back to key patterns for malformed JSON', () => {
    expect(looksLikeToolPayload('{"name": "x", "arguments": {')).toBe(true);
  });
});
