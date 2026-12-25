import { describe, expect, it, vi } from 'vitest';
import { ensureCswap } from '../../../scripts/ensure-cswap.mjs';

type RunResult = { status: number | null; stdout?: string; error?: Error };

const notFound: RunResult = { status: null, error: new Error('ENOENT') };

/** Each `cswap --version` call answers with the next version; undefined means cswap is not installed. */
function fakePc(versions: Array<string | undefined>, uv: RunResult = { status: 0 }) {
  const answers = [...versions];
  return vi.fn((command: string): RunResult => {
    if (command === 'uv') return uv;
    const version = answers.shift();
    return version ? { status: 0, stdout: `cswap ${version}\n` } : notFound;
  });
}

const uvCalls = (run: ReturnType<typeof fakePc>) => run.mock.calls.filter(([command]) => command === 'uv');

describe('ensureCswap', () => {
  it('accepts an installed claude-swap without running uv', () => {
    const run = fakePc(['1.8.0']);

    expect(ensureCswap({ run })).toEqual({ ok: true, message: 'claude-swap 1.8.0' });
    expect(uvCalls(run)).toHaveLength(0);
  });

  it('compares versions by number, so 1.10.0 is newer than 1.8.0', () => {
    expect(ensureCswap({ run: fakePc(['1.10.0']) }).ok).toBe(true);
  });

  it('installs claude-swap when it is missing', () => {
    const run = fakePc([undefined, '1.8.0']);

    expect(ensureCswap({ run }).ok).toBe(true);
    expect(uvCalls(run)).toHaveLength(1);
  });

  it('upgrades a claude-swap that is too old', () => {
    const run = fakePc(['1.7.9', '1.8.0']);

    expect(ensureCswap({ run }).ok).toBe(true);
    expect(uvCalls(run)).toHaveLength(1);
  });

  it('points to the uv installer when uv is missing', () => {
    const result = ensureCswap({ run: fakePc([undefined], notFound) });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('https://docs.astral.sh/uv/');
  });

  it('fails when the install does not produce a working cswap', () => {
    const result = ensureCswap({ run: fakePc([undefined, undefined], { status: 1 }) });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('cswap was not found on PATH');
  });

  it('reports an old version in check mode without changing anything', () => {
    const run = fakePc(['1.7.9']);
    const result = ensureCswap({ checkOnly: true, run });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('found 1.7.9');
    expect(uvCalls(run)).toHaveLength(0);
  });
});
