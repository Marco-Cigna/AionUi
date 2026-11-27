/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFile } from 'node:child_process';

import type {
  ClaudeSwapAccount,
  ClaudeSwapSnapshot,
  ClaudeSwapSwitchResult,
  UsageLimitWindow,
} from '@/common/types/provider/usageLimits';
import { applyReset, clampPercent, toEpochMs } from './usageLimitsParse';

/**
 * Claude account usage and switching through claude-swap (`cswap`), when it is
 * installed. claude-swap keeps each account's credentials and polls their plan
 * usage on its own schedule; AionUi only calls its documented JSON interface
 * (`cswap list --json`, `cswap switch <n> --json`, schema v1) and never reads
 * or handles any credential itself.
 */

/** `cswap --json` payload version this parser understands; a bump is a breaking change. */
const SCHEMA_VERSION = 1;
/** claude-swap serves cached usage for ~3 minutes; reading it more often adds nothing. */
export const LIST_CACHE_MS = 60_000;
/** Wait after `cswap` is missing or fails before trying again. */
export const UNAVAILABLE_BACKOFF_MS = 10 * 60_000;
const LIST_TIMEOUT_MS = 20_000;
const SWITCH_TIMEOUT_MS = 60_000;

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const asString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

function parseWindow(raw: unknown, id: string, nowMs: number, extra: Partial<UsageLimitWindow> = {}) {
  if (!isObject(raw)) return null;
  const pct = asNumber(raw.pct);
  if (pct === undefined) return null;
  return applyReset({ id, used_percent: clampPercent(pct), resets_at_ms: toEpochMs(raw.resetsAt), ...extra }, nowMs);
}

function parseUsage(usage: unknown, nowMs: number): UsageLimitWindow[] {
  if (!isObject(usage)) return [];
  const windows: UsageLimitWindow[] = [];
  const push = (window: UsageLimitWindow | null) => {
    if (window) windows.push(window);
  };
  push(parseWindow(usage.fiveHour, 'five_hour', nowMs, { window_minutes: 300 }));
  push(parseWindow(usage.sevenDay, 'seven_day', nowMs, { window_minutes: 10080 }));
  if (Array.isArray(usage.scoped)) {
    for (const scoped of usage.scoped) {
      const model = isObject(scoped) ? asString(scoped.name) : undefined;
      if (model) push(parseWindow(scoped, `seven_day_${model}`, nowMs, { window_minutes: 10080, model }));
    }
  }
  if (isObject(usage.spend)) {
    const spend = parseWindow(usage.spend, 'spend', nowMs);
    if (spend && usage.spend.currency === 'USD') {
      spend.used_usd = asNumber(usage.spend.used);
      spend.limit_usd = asNumber(usage.spend.limit);
    }
    push(spend);
  }
  return windows;
}

/** Parse `cswap list --json`; null when it is not a schema-v1 account list. */
export function parseClaudeSwapList(stdout: string, nowMs: number): ClaudeSwapSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isObject(parsed) || parsed.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.accounts)) return null;

  const accounts: ClaudeSwapAccount[] = [];
  for (const row of parsed.accounts) {
    if (!isObject(row)) continue;
    const number = asNumber(row.number);
    const email = asString(row.email);
    if (number === undefined || !email) continue;
    // `usage` is decision-grade; when it is null, `lastGoodUsage` is the display fallback.
    const usage = row.usage ?? row.lastGoodUsage;
    const fetchedAt = asString(row.usageFetchedAt) ?? asString(row.lastGoodFetchedAt);
    const account: ClaudeSwapAccount = {
      number,
      email,
      active: row.active === true,
      status: asString(row.usageStatus) ?? 'unavailable',
      windows: parseUsage(usage, nowMs),
      updated_at_ms: fetchedAt ? toEpochMs(fetchedAt) : undefined,
    };
    const alias = asString(row.alias);
    if (alias) account.alias = alias;
    if (row.disabled === true) account.disabled = true;
    const plan = isObject(row.plan) ? asString(row.plan.label) : undefined;
    if (plan) account.plan = plan;
    const usageError = asString(row.usageError);
    if (usageError) account.usage_error = usageError;
    accounts.push(account);
  }
  return { read_at_ms: nowMs, accounts };
}

/** Parse `cswap switch <n> --json`, success or error envelope. */
export function parseClaudeSwapSwitch(stdout: string, requested: number): ClaudeSwapSwitchResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, error: stdout.trim() || 'claude-swap returned no result' };
  }
  if (!isObject(parsed)) return { ok: false, error: 'claude-swap returned no result' };
  if (isObject(parsed.error)) {
    return { ok: false, error: asString(parsed.error.message) ?? asString(parsed.error.type) ?? 'Switch failed' };
  }
  const to = isObject(parsed.to) ? asNumber(parsed.to.number) : undefined;
  if (to !== requested) {
    return { ok: false, error: asString(parsed.message) ?? `claude-swap did not switch to account ${requested}` };
  }
  const warnings = Array.isArray(parsed.warnings)
    ? parsed.warnings.filter((w): w is string => typeof w === 'string')
    : [];
  return { ok: true, active_number: to, message: asString(parsed.message), warnings };
}

/** Runs `cswap` with arguments; resolves stdout and the exit code, rejects only when it cannot start. */
export type CswapRunner = (args: string[], timeoutMs: number) => Promise<{ stdout: string; code: number }>;

export type ClaudeSwapClient = {
  /** Account list, cached for `LIST_CACHE_MS`; null when claude-swap is unavailable. */
  read: () => Promise<ClaudeSwapSnapshot | null>;
  switchTo: (number: number) => Promise<ClaudeSwapSwitchResult>;
};

export function createClaudeSwapClient(deps: { now: () => number; run: CswapRunner }): ClaudeSwapClient {
  let cached: { at: number; value: ClaudeSwapSnapshot | null } | null = null;
  let inFlight: Promise<ClaudeSwapSnapshot | null> | null = null;
  let unavailableUntil = 0;

  const fetchList = async (): Promise<ClaudeSwapSnapshot | null> => {
    try {
      const { stdout } = await deps.run(['list', '--json'], LIST_TIMEOUT_MS);
      const snapshot = parseClaudeSwapList(stdout, deps.now());
      // No accounts managed (or an unknown schema): nothing to show, fall back to Claude Code's own data.
      if (!snapshot || snapshot.accounts.length === 0) unavailableUntil = deps.now() + UNAVAILABLE_BACKOFF_MS;
      return snapshot && snapshot.accounts.length > 0 ? snapshot : null;
    } catch {
      unavailableUntil = deps.now() + UNAVAILABLE_BACKOFF_MS;
      return null;
    }
  };

  const read = (): Promise<ClaudeSwapSnapshot | null> => {
    const now = deps.now();
    if (cached && now - cached.at < LIST_CACHE_MS) return Promise.resolve(cached.value);
    if (now < unavailableUntil) return Promise.resolve(null);
    if (inFlight) return inFlight;
    inFlight = fetchList()
      .then((value) => {
        cached = { at: deps.now(), value };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  const switchTo = async (number: number): Promise<ClaudeSwapSwitchResult> => {
    if (!Number.isInteger(number) || number < 1) return { ok: false, error: `Invalid account number: ${number}` };
    try {
      const { stdout } = await deps.run(['switch', String(number), '--json'], SWITCH_TIMEOUT_MS);
      return parseClaudeSwapSwitch(stdout, number);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      // The active account changed (or may have): read the list fresh next time.
      cached = null;
      unavailableUntil = 0;
    }
  };

  return { read, switchTo };
}

/** Run `cswap` from PATH (a uv/pipx tool shim, `cswap.exe` on Windows). */
export const runCswap: CswapRunner = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      'cswap',
      args,
      // NO_COLOR keeps any human-readable text in error messages free of ANSI codes.
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } },
      (error, stdout) => {
        // A non-zero exit still prints a JSON error envelope; only a failure to start or a timeout rejects.
        const code = error && typeof error.code === 'number' ? error.code : 0;
        if (error && (typeof error.code !== 'number' || error.killed)) reject(error);
        else resolve({ stdout, code });
      }
    );
  });

/** Set `AIONUI_CLAUDE_SWAP=off` to ignore claude-swap. */
export function isClaudeSwapEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|off|false|no)$/i.test(env.AIONUI_CLAUDE_SWAP?.trim() ?? '');
}
