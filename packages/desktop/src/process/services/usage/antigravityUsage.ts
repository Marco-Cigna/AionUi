/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { AgentUsageSnapshot, UsageLimitWindow } from '@/common/types/provider/usageLimits';
import { applyReset, clampPercent, toEpochMs } from './usageLimitsParse';

/**
 * Plan limits for Antigravity (`agy`, Google's agent CLI that AionUi runs for
 * Gemini). Its `/quota` local command reports the account's 5-hour and weekly
 * limits per model group without a model call, so it uses none of the quota it
 * reports. The result lives in memory; nothing is written for other tools.
 */

/** Limits move slowly; refresh at most this often while the panel polls. */
export const PROBE_INTERVAL_MS = 5 * 60_000;
/** Wait after `agy` is missing or a run fails before trying again. */
export const FAILURE_BACKOFF_MS = 15 * 60_000;
/**
 * `/quota` came back as a model turn instead of a local command (a future CLI
 * that renamed it): stop for a day rather than spend quota every few minutes.
 */
export const NOT_A_COMMAND_BACKOFF_MS = 24 * 60 * 60_000;
const PROBE_TIMEOUT_MS = 45_000;

/** If `/quota` ever reaches a model, the cheapest one answers and the turn is capped. */
const GUARD_MODEL = 'gemini-3.8-flash-low';

export function probeArgs(logFile: string): string[] {
  return [
    '-p',
    '/quota',
    '--output-format',
    'json',
    '--model',
    GUARD_MODEL,
    '--print-timeout',
    '30s',
    // Keep these runs out of the user's own agy log.
    '--log-file',
    logFile,
  ];
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const WINDOW_MINUTES: Record<string, number> = { '5h': 300, weekly: 10080 };

/** `Gemini Models` → `Gemini`, `Claude and GPT models` → `Claude and GPT`. */
const groupLabel = (name: string): string => name.replace(/\s+models$/i, '').trim() || name;

export type AntigravityQuotaResult =
  | { kind: 'ok'; snapshot: AgentUsageSnapshot }
  /** A local command ran but reported no buckets (e.g. a plan without limits). */
  | { kind: 'empty' }
  /** The output was a model turn or not the `/quota` command at all. */
  | { kind: 'not_a_command' };

/** Parse `agy -p /quota --output-format json`. */
export function parseAntigravityQuota(stdout: string, nowMs: number): AntigravityQuotaResult {
  // agy prints the JSON result as the last line; earlier lines can be log noise.
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .findLast((l) => l.startsWith('{'));
  let parsed: unknown;
  try {
    parsed = line ? JSON.parse(line) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!isObject(parsed) || !isObject(parsed.command) || asNumber(parsed.num_turns) !== 0) {
    return { kind: 'not_a_command' };
  }
  const data = parsed.command.data;
  if (!isObject(data) || !Array.isArray(data.groups)) return { kind: 'not_a_command' };

  const windows: UsageLimitWindow[] = [];
  for (const group of data.groups) {
    if (!isObject(group) || typeof group.name !== 'string' || !Array.isArray(group.buckets)) continue;
    const model = groupLabel(group.name);
    for (const bucket of group.buckets) {
      if (!isObject(bucket)) continue;
      const remaining = asNumber(bucket.remaining_fraction);
      const minutes = typeof bucket.window === 'string' ? WINDOW_MINUTES[bucket.window] : undefined;
      if (remaining === undefined || minutes === undefined) continue;
      // An unused window reports the epoch as its reset time: there is no reset to show.
      const resetsAt = toEpochMs(bucket.reset_time);
      windows.push(
        applyReset(
          {
            id: typeof bucket.id === 'string' ? bucket.id : `${model}-${bucket.window}`,
            used_percent: clampPercent((1 - remaining) * 100),
            window_minutes: minutes,
            model,
            resets_at_ms: resetsAt !== undefined && resetsAt > 0 ? resetsAt : undefined,
          },
          nowMs
        )
      );
    }
  }
  if (windows.length === 0) return { kind: 'empty' };
  return { kind: 'ok', snapshot: { source: 'antigravity', updated_at_ms: nowMs, windows } };
}

export type AntigravityUsageDeps = {
  /** Directory for the probe's working folder and log. */
  workDir: string;
  now: () => number;
  /** Run agy with the given arguments in `cwd`; resolve stdout. */
  run: (args: string[], cwd: string) => Promise<string>;
};

export type AntigravityUsage = {
  /** Latest snapshot, or undefined when agy is unavailable or has not answered yet. */
  current: () => AgentUsageSnapshot | undefined;
  /** Refresh when stale; resolves `true` once a new snapshot is stored. Never rejects. */
  maybeRefresh: () => Promise<boolean>;
};

export function createAntigravityUsage(deps: AntigravityUsageDeps): AntigravityUsage {
  let snapshot: AgentUsageSnapshot | undefined;
  let lastAttemptMs = -Infinity;
  let retryAtMs = 0;
  let inFlight: Promise<boolean> | null = null;

  const refresh = async (): Promise<boolean> => {
    lastAttemptMs = deps.now();
    const logFile = path.join(deps.workDir, 'agy-quota.log');
    try {
      await fs.mkdir(deps.workDir, { recursive: true });
      // One run's log at a time: start each run with a fresh file.
      await fs.rm(logFile, { force: true });
      const result = parseAntigravityQuota(await deps.run(probeArgs(logFile), deps.workDir), deps.now());
      if (result.kind === 'ok') {
        snapshot = result.snapshot;
        return true;
      }
      retryAtMs = deps.now() + (result.kind === 'not_a_command' ? NOT_A_COMMAND_BACKOFF_MS : FAILURE_BACKOFF_MS);
      return false;
    } catch {
      retryAtMs = deps.now() + FAILURE_BACKOFF_MS;
      return false;
    }
  };

  return {
    current: () => snapshot,
    maybeRefresh: () => {
      if (inFlight) return inFlight;
      const now = deps.now();
      if (now < retryAtMs || now - lastAttemptMs < PROBE_INTERVAL_MS) return Promise.resolve(false);
      inFlight = refresh()
        .catch(() => false)
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}

/** Run `agy` from PATH (`agy.exe` on Windows). */
export function runAgy(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'agy',
      args,
      { cwd, timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    );
  });
}

/** Set `AIONUI_ANTIGRAVITY_USAGE=off` to skip reading Antigravity limits. */
export function isAntigravityUsageEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|off|false|no)$/i.test(env.AIONUI_ANTIGRAVITY_USAGE?.trim() ?? '');
}
