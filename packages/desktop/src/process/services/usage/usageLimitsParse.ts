/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AgentUsageSnapshot,
  ClaudeSessionSnapshot,
  CompactionEvent,
  PromptCacheSnapshot,
  UsageLimitWindow,
} from '@/common/types/provider/usageLimits';

/**
 * Pure parsers for the usage files written by Codex (session rollout logs) and
 * by AionUi's Claude Code status-line script. No I/O here so they are unit-testable.
 */

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** Accept epoch seconds, epoch milliseconds or an ISO date string; return epoch ms. */
export function toEpochMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return toEpochMs(numeric);
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

/** Accept a TTL as seconds (number) or a duration string such as `5m`, `1h`, `300s`. */
export function toTtlSeconds(value: unknown): number | undefined {
  const numeric = asNumber(value);
  if (numeric !== undefined) return numeric > 0 ? numeric : undefined;
  if (typeof value !== 'string') return undefined;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h)?\s*$/i.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  const factor = unit === 'h' ? 3600 : unit === 'm' ? 60 : unit === 'ms' ? 0.001 : 1;
  return amount * factor;
}

export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/** Zero out a window whose reset time has already passed since the data was written. */
export function applyReset(window: UsageLimitWindow, nowMs: number): UsageLimitWindow {
  if (window.resets_at_ms !== undefined && window.resets_at_ms <= nowMs) {
    return { ...window, used_percent: 0, reset_passed: true };
  }
  return window;
}

/** Find the last `rate_limits` object in a chunk of Codex rollout JSONL. */
export function findLastCodexRateLimits(jsonl: string): { rate_limits: JsonObject; timestamp_ms?: number } | null {
  const lines = jsonl.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.includes('"rate_limits"')) continue;
    try {
      const parsed = JSON.parse(line) as JsonObject;
      const payload = isObject(parsed.payload) ? parsed.payload : parsed;
      if (isObject(payload.rate_limits)) {
        return { rate_limits: payload.rate_limits, timestamp_ms: toEpochMs(parsed.timestamp) };
      }
    } catch {
      // A partial line at the start of a tail read — keep scanning backwards.
    }
  }
  return null;
}

/** Convert a Codex `rate_limits` object into a usage snapshot. */
export function parseCodexRateLimits(rateLimits: JsonObject, updatedAtMs: number, nowMs: number): AgentUsageSnapshot {
  const windows: UsageLimitWindow[] = [];
  for (const id of ['primary', 'secondary'] as const) {
    const raw = rateLimits[id];
    if (!isObject(raw)) continue;
    const used = asNumber(raw.used_percent);
    if (used === undefined) continue;
    windows.push(
      applyReset(
        {
          id,
          used_percent: clampPercent(used),
          window_minutes: asNumber(raw.window_minutes),
          resets_at_ms: toEpochMs(raw.resets_at),
        },
        nowMs
      )
    );
  }

  const snapshot: AgentUsageSnapshot = { source: 'codex', updated_at_ms: updatedAtMs, windows };
  if (isObject(rateLimits.credits)) {
    const credits = rateLimits.credits;
    snapshot.credits = {
      has_credits: credits.has_credits === true,
      unlimited: credits.unlimited === true,
      balance: typeof credits.balance === 'string' ? credits.balance : undefined,
    };
  }
  if (typeof rateLimits.plan_type === 'string') snapshot.plan_type = rateLimits.plan_type;
  return snapshot;
}

const CLAUDE_WINDOWS: Array<{ key: string; id: string; minutes?: number }> = [
  { key: 'five_hour', id: 'five_hour', minutes: 300 },
  { key: 'seven_day', id: 'seven_day', minutes: 10080 },
  { key: 'spend_limit', id: 'spend' },
];

/** Convert the Claude Code status-line `rate_limits` object into usage windows. */
export function parseClaudeRateLimits(rateLimits: unknown, nowMs: number): UsageLimitWindow[] {
  if (!isObject(rateLimits)) return [];
  const windows: UsageLimitWindow[] = [];
  for (const { key, id, minutes } of CLAUDE_WINDOWS) {
    const raw = rateLimits[key];
    if (!isObject(raw)) continue;
    const used = asNumber(raw.used_percentage);
    if (used === undefined) continue;
    const window: UsageLimitWindow = {
      id,
      used_percent: clampPercent(used),
      window_minutes: minutes,
      resets_at_ms: toEpochMs(raw.resets_at),
    };
    const usedUsd = asNumber(raw.used_usd);
    const limitUsd = asNumber(raw.limit_usd);
    if (usedUsd !== undefined) window.used_usd = usedUsd;
    if (limitUsd !== undefined) window.limit_usd = limitUsd;
    if (typeof raw.period === 'string') window.period = raw.period;
    windows.push(applyReset(window, nowMs));
  }
  return windows;
}

/** `/usage` limit kinds mapped to the status-line `rate_limits` keys. */
const USAGE_REPORT_KINDS: Record<string, string> = {
  session: 'five_hour',
  weekly_all: 'seven_day',
};

/**
 * Extract plan limits from the stream-json output of `claude -p /usage`.
 *
 * Claude Code only pipes `rate_limits` to an interactive status line, so
 * sessions AionUi runs headlessly never report them. The `/usage` local command
 * reports the same account-level limits (no model call) in the `usage_report`
 * of its synthetic assistant message. Returns them in the status-line
 * `rate_limits` shape so `parseClaudeRateLimits` reads both sources, or null
 * when the output holds no limits (e.g. an API-key login, which has no plan).
 */
export function parseClaudeUsageReport(streamJson: string): JsonObject | null {
  for (const line of streamJson.split(/\r?\n/)) {
    if (!line.includes('"usage_report"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(parsed) || !isObject(parsed.usage_report)) continue;
    const rateLimits = parsed.usage_report.rate_limits;
    if (!isObject(rateLimits) || !Array.isArray(rateLimits.limits)) continue;

    const result: JsonObject = {};
    for (const limit of rateLimits.limits) {
      if (!isObject(limit) || typeof limit.kind !== 'string') continue;
      const key = USAGE_REPORT_KINDS[limit.kind];
      const percent = asNumber(limit.percent);
      if (!key || percent === undefined) continue;
      result[key] = { used_percentage: percent, resets_at: limit.resets_at };
    }
    const extra = rateLimits.extra_usage;
    if (isObject(extra) && extra.is_enabled === true) {
      const utilization = asNumber(extra.utilization);
      // Report the share only: the units of `used_credits` are not documented.
      if (utilization !== undefined) {
        result.spend_limit = { used_percentage: utilization, period: 'monthly' };
      }
    }
    return Object.keys(result).length > 0 ? result : null;
  }
  return null;
}

/**
 * Parse Claude Code's `prompt_cache` object. `warm` is re-evaluated against the
 * expiry time so a cache that expired after the last status-line write reads cold.
 */
export function parsePromptCache(raw: unknown, nowMs: number): PromptCacheSnapshot | undefined {
  if (!isObject(raw) || typeof raw.warm !== 'boolean') return undefined;
  const expiresAt = toEpochMs(raw.expires_at);
  const cache: PromptCacheSnapshot = {
    warm: raw.warm && (expiresAt === undefined || expiresAt > nowMs),
    ttl_seconds: toTtlSeconds(raw.ttl),
    expires_at_ms: expiresAt,
  };
  const hitRatio = asNumber(raw.hit_ratio);
  if (hitRatio !== undefined) cache.hit_ratio = hitRatio > 1 ? hitRatio / 100 : hitRatio;
  const rebuilds = asNumber(raw.expected_rebuilds);
  if (rebuilds !== undefined) cache.expected_rebuilds = rebuilds;
  return cache;
}

/** Parse one `sessions/<id>.json` file written by the status-line script. */
export function parseClaudeSessionFile(
  raw: unknown,
  nowMs: number,
  compactions: CompactionEvent[]
): ClaudeSessionSnapshot | null {
  if (!isObject(raw) || typeof raw.session_id !== 'string') return null;
  const contextWindow = isObject(raw.context_window) ? raw.context_window : undefined;
  return {
    session_id: raw.session_id,
    cwd: typeof raw.cwd === 'string' ? raw.cwd : undefined,
    model: typeof raw.model === 'string' ? raw.model : undefined,
    updated_at_ms: asNumber(raw.updated_at_ms) ?? 0,
    context_used_percent: asNumber(contextWindow?.used_percentage),
    context_window_size: asNumber(contextWindow?.context_window_size),
    prompt_cache: parsePromptCache(raw.prompt_cache, nowMs),
    compactions: compactions.filter((event) => event.session_id === raw.session_id),
  };
}

/** Parse compactions.jsonl lines written by the PostCompact hook. */
export function parseCompactionLog(jsonl: string): CompactionEvent[] {
  const events: CompactionEvent[] = [];
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as JsonObject;
      const atMs = asNumber(parsed.at_ms);
      if (atMs === undefined) continue;
      events.push({
        at_ms: atMs,
        session_id: typeof parsed.session_id === 'string' ? parsed.session_id : undefined,
        cwd: typeof parsed.cwd === 'string' ? parsed.cwd : undefined,
        trigger: typeof parsed.trigger === 'string' ? parsed.trigger : undefined,
      });
    } catch {
      // skip malformed / partial lines
    }
  }
  return events;
}
