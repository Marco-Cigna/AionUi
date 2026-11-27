/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readUsageLimits } from '@process/services/usage/usageLimitsReader';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const NOW_S = Math.floor(NOW / 1000);

let root: string;
let codexSessionsDir: string;
let claudeUsageDir: string;

const rateLimitsLine = (used: number) =>
  JSON.stringify({
    timestamp: new Date(NOW - 60_000).toISOString(),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: NOW_S + 3600 } },
    },
  });

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'aionui-usage-'));
  codexSessionsDir = path.join(root, 'codex', 'sessions');
  claudeUsageDir = path.join(root, 'claude');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('readUsageLimits', () => {
  it('returns no snapshots and no errors when nothing has been written yet', async () => {
    await expect(readUsageLimits({ codexSessionsDir, claudeUsageDir }, NOW)).resolves.toEqual({
      claude: undefined,
      codex: undefined,
      errors: [],
    });
  });

  it('reads the newest Codex rollout that carries rate limits', async () => {
    const older = path.join(codexSessionsDir, '2026', '11', '26');
    const newer = path.join(codexSessionsDir, '2026', '11', '27');
    await mkdir(older, { recursive: true });
    await mkdir(newer, { recursive: true });
    await writeFile(path.join(older, 'rollout-a.jsonl'), `${rateLimitsLine(11)}\n`);
    // The newest file has no rate limits yet (fresh session) — fall back to the next one.
    await writeFile(path.join(newer, 'rollout-b.jsonl'), '{"type":"session_meta"}\n');
    await writeFile(path.join(newer, 'rollout-c.jsonl'), `${rateLimitsLine(33)}\n`);
    // Pin every mtime: a real "now" mtime would make the older rollout the newest after NOW.
    await utimes(path.join(older, 'rollout-a.jsonl'), new Date(NOW - 86_400_000), new Date(NOW - 86_400_000));
    await utimes(path.join(newer, 'rollout-b.jsonl'), new Date(NOW), new Date(NOW));
    await utimes(path.join(newer, 'rollout-c.jsonl'), new Date(NOW - 5000), new Date(NOW - 5000));

    const { codex, errors } = await readUsageLimits({ codexSessionsDir, claudeUsageDir }, NOW);
    expect(errors).toEqual([]);
    expect(codex?.windows[0]).toMatchObject({ id: 'primary', used_percent: 33 });
  });

  it('reads Claude rate limits, sessions and compactions written by the status-line script', async () => {
    await mkdir(path.join(claudeUsageDir, 'sessions'), { recursive: true });
    await writeFile(
      path.join(claudeUsageDir, 'rate-limits.json'),
      JSON.stringify({
        updated_at_ms: NOW - 1000,
        rate_limits: { five_hour: { used_percentage: 12, resets_at: NOW_S + 600 } },
      })
    );
    await writeFile(
      path.join(claudeUsageDir, 'sessions', 'abc.json'),
      JSON.stringify({
        session_id: 'abc',
        updated_at_ms: NOW - 500,
        prompt_cache: { warm: true, expires_at: NOW_S + 120 },
      })
    );
    await writeFile(path.join(claudeUsageDir, 'sessions', 'broken.json'), '{not json');
    await writeFile(
      path.join(claudeUsageDir, 'compactions.jsonl'),
      `${JSON.stringify({ session_id: 'abc', trigger: 'auto', at_ms: NOW - 2000 })}\n`
    );

    const { claude, errors } = await readUsageLimits({ codexSessionsDir, claudeUsageDir }, NOW);
    expect(errors).toEqual([]);
    expect(claude?.updated_at_ms).toBe(NOW - 500);
    expect(claude?.windows).toEqual([
      { id: 'five_hour', used_percent: 12, window_minutes: 300, resets_at_ms: (NOW_S + 600) * 1000 },
    ]);
    expect(claude?.sessions).toHaveLength(1);
    expect(claude?.sessions?.[0]).toMatchObject({ session_id: 'abc', prompt_cache: { warm: true } });
    expect(claude?.sessions?.[0].compactions).toHaveLength(1);
  });
});
