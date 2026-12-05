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

/**
 * If `/quota` ever reaches a model, the cheapest one answers and the turn is capped.
 * agy rejects a model it no longer offers (gemini-3.8-flash-low went that way), so
 * when it does, the probe switches to the lowest-tier model agy lists and keeps it
 * in `guard-model.txt` for the next runs.
 */
export const DEFAULT_GUARD_MODEL = 'gemini-4-hydrogen-low';
const GUARD_MODEL_FILE = 'guard-model.txt';

export function probeArgs(logFile: string, model: string = DEFAULT_GUARD_MODEL): string[] {
  return [
    '-p',
    '/quota',
    '--output-format',
    'json',
    '--model',
    model,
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

/** agy prints the JSON result as the last line; earlier lines can be log noise. */
function lastJsonLine(stdout: string): unknown {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .findLast((l) => l.startsWith('{'));
  try {
    return line ? JSON.parse(line) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * When agy refused `--model` as unknown, the model names it offers instead
 * (`Gemini 4 Hydrogen (Low)`, ...); otherwise undefined.
 */
export function parseUnknownModel(stdout: string): string[] | undefined {
  const parsed = lastJsonLine(stdout);
  if (!isObject(parsed) || typeof parsed.error !== 'string') return undefined;
  if (!/not recognized as a known model/i.test(parsed.error)) return undefined;
  const listed = parsed.error.split(/available models:/i)[1] ?? '';
  return listed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** `Gemini 4 Hydrogen (Low)` → `gemini-4-hydrogen-low`, the form `--model` takes. */
export function modelIdFromName(name: string): string {
  return name.toLowerCase().replace(/[()]/g, ' ').trim().split(/\s+/).join('-');
}

/** Gemini tiers and efforts, cheapest first. Unknown words rank after the known ones. */
const TIER_ORDER = ['lite', 'flash', 'hydrogen', 'neon', 'carbon', 'pro', 'ultra'];
const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The cheapest model agy lists (a Gemini one when there is any), as a `--model` id. */
export function pickLowestTierModel(names: string[]): string | undefined {
  const gemini = names.filter((n) => /^gemini\b/i.test(n));
  const pool = gemini.length > 0 ? gemini : names.filter((n) => !/^orchestrator\b/i.test(n));
  const rank = (name: string): [number, number] => {
    const words = name.toLowerCase().split(/[^a-z0-9.]+/);
    const tiers = words.map((w) => TIER_ORDER.indexOf(w)).filter((i) => i >= 0);
    const effort = EFFORT_ORDER.indexOf(/\(([^)]+)\)/.exec(name)?.[1].trim().toLowerCase() ?? '');
    return [tiers.length > 0 ? Math.min(...tiers) : TIER_ORDER.length, effort >= 0 ? effort : EFFORT_ORDER.length];
  };
  const best = pool
    .map((name, index) => ({ name, index, rank: rank(name) }))
    .toSorted((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.index - b.index)[0];
  return best ? modelIdFromName(best.name) : undefined;
}

/** Parse `agy -p /quota --output-format json`. */
export function parseAntigravityQuota(stdout: string, nowMs: number): AntigravityQuotaResult {
  const parsed = lastJsonLine(stdout);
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
  let guardModel: string | undefined;

  const modelFile = path.join(deps.workDir, GUARD_MODEL_FILE);
  const readGuardModel = async (): Promise<string> => {
    if (guardModel) return guardModel;
    const saved = (await fs.readFile(modelFile, 'utf8').catch(() => '')).trim();
    guardModel = /^[a-z0-9][a-z0-9.-]*$/.test(saved) ? saved : DEFAULT_GUARD_MODEL;
    return guardModel;
  };

  /** Run the probe; a failed run that still printed output (agy exits 1 on errors) returns it with the error. */
  const runProbe = async (logFile: string, model: string): Promise<{ stdout: string; error?: unknown }> => {
    // One run's log at a time: start each run with a fresh file.
    await fs.rm(logFile, { force: true });
    try {
      return { stdout: await deps.run(probeArgs(logFile, model), deps.workDir) };
    } catch (error) {
      const stdout = isObject(error) && typeof error.stdout === 'string' ? error.stdout : '';
      if (!stdout) throw error;
      return { stdout, error };
    }
  };

  const refresh = async (): Promise<boolean> => {
    lastAttemptMs = deps.now();
    const logFile = path.join(deps.workDir, 'agy-quota.log');
    try {
      await fs.mkdir(deps.workDir, { recursive: true });
      const model = await readGuardModel();
      let run = await runProbe(logFile, model);
      const offered = parseUnknownModel(run.stdout);
      if (offered) {
        // agy dropped the guard model: switch to the cheapest one it offers now.
        const replacement = pickLowestTierModel(offered);
        if (!replacement || replacement === model) {
          retryAtMs = deps.now() + FAILURE_BACKOFF_MS;
          return false;
        }
        guardModel = replacement;
        await fs.writeFile(modelFile, `${replacement}\n`, 'utf8');
        run = await runProbe(logFile, replacement);
      }
      const result = parseAntigravityQuota(run.stdout, deps.now());
      if (result.kind === 'ok') {
        snapshot = result.snapshot;
        return true;
      }
      // A run that failed outright is retried soon; a model turn waits a day.
      const notACommand = result.kind === 'not_a_command' && run.error === undefined;
      retryAtMs = deps.now() + (notACommand ? NOT_A_COMMAND_BACKOFF_MS : FAILURE_BACKOFF_MS);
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

/** Run `agy` from PATH (`agy.exe` on Windows). A failed run rejects with its stdout attached. */
export function runAgy(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'agy',
      args,
      { cwd, timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => (error ? reject(Object.assign(error, { stdout })) : resolve(stdout))
    );
  });
}

/** Set `AIONUI_ANTIGRAVITY_USAGE=off` to skip reading Antigravity limits. */
export function isAntigravityUsageEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|off|false|no)$/i.test(env.AIONUI_ANTIGRAVITY_USAGE?.trim() ?? '');
}
