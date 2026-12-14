import { describe, it, expect } from 'vitest';
import { isRecoveredFailure } from './registry';
import { latestVersions } from '../../lib/deliverables';
import type { ToolCallRecord } from '../../types/chat';

const call = (name: string, result: unknown) =>
  ({ id: name, name, args: {}, result }) as ToolCallRecord;

describe('recovered failures', () => {
  const py = call('run_python', { error: 'boom' });
  const file = call('create_file', { file: { id: 'f', filename: 'a.pptx' } });

  it('a failed step followed by a working result is history', () => {
    expect(isRecoveredFailure([py], [py, file])).toBe(true);
  });
  it('a failure that is the last result still asks for the user', () => {
    expect(isRecoveredFailure([py], [file, py])).toBe(false);
  });
  it('a group with any success is not a failure', () => {
    const ok = call('run_python', { stdout: '1' });
    expect(isRecoveredFailure([py, ok], [py, ok, file])).toBe(false);
  });
});

describe('latestVersions', () => {
  it('keeps one entry per name, the latest, with its version count', () => {
    const out = latestVersions([
      { id: '1', filename: 'deck.pptx' },
      { id: '2', filename: 'notes.md' },
      { id: '3', filename: 'deck.pptx' },
      { id: '4', filename: 'deck.pptx' },
    ]);
    expect(out.map((f) => [f.id, f.versions])).toEqual([
      ['4', 3],
      ['2', 1],
    ]);
  });
});
