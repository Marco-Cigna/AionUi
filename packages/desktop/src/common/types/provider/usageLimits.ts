/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Account-level subscription usage snapshots for CLI agents that sign in with a
 * consumer plan (Claude Pro/Max, ChatGPT). Read by the main process from local
 * files the agents themselves write — never fetched with the user's credentials.
 */

/** One rolling usage window, e.g. Claude's 5-hour window or Codex's weekly window. */
export type UsageLimitWindow = {
  /** Stable key: `five_hour`, `seven_day`, `spend`, `primary`, `secondary`. */
  id: string;
  /** Percentage of the window already used, 0–100. */
  used_percent: number;
  /** Window length in minutes when the source reports it. */
  window_minutes?: number;
  /** Per-model limits only: the model the window applies to, e.g. `Opus`. */
  model?: string;
  /** Epoch milliseconds when the window resets, when known. */
  resets_at_ms?: number;
  /** Spend-limit windows only: amount used and limit in USD. */
  used_usd?: number;
  limit_usd?: number;
  /** Spend-limit windows only: `daily` | `weekly` | `monthly`. */
  period?: string;
  /**
   * The reset time passed after the agent last wrote this data, so the real
   * usage is now lower (`used_percent` is reported as 0 until fresh data).
   */
  reset_passed?: boolean;
};

/** Prompt-cache state as reported by Claude Code's status line. */
export type PromptCacheSnapshot = {
  warm: boolean;
  /** Cache TTL in seconds. */
  ttl_seconds?: number;
  /** Epoch milliseconds when the cache entry expires. */
  expires_at_ms?: number;
  /** Fraction 0–1 of input served from cache. */
  hit_ratio?: number;
  /** Cache rebuilds that followed a compaction or a clearing of old tool results. */
  expected_rebuilds?: number;
};

/** A compaction recorded by the Claude Code PostCompact hook. */
export type CompactionEvent = {
  session_id?: string;
  cwd?: string;
  trigger?: 'manual' | 'auto' | string;
  at_ms: number;
};

export type AgentUsageSource = 'claude' | 'codex' | 'antigravity';

export type AgentUsageSnapshot = {
  source: AgentUsageSource;
  /** Epoch milliseconds the agent last wrote this data. */
  updated_at_ms: number;
  windows: UsageLimitWindow[];
  /** Codex only: prepaid credits on the account. */
  credits?: { has_credits: boolean; unlimited: boolean; balance?: string };
  /** Plan name when the source reports it, e.g. `plus`, `pro`. */
  plan_type?: string;
  /** Claude only: latest prompt-cache state per Claude session. */
  sessions?: ClaudeSessionSnapshot[];
};

export type ClaudeSessionSnapshot = {
  session_id: string;
  cwd?: string;
  model?: string;
  updated_at_ms: number;
  context_used_percent?: number;
  context_window_size?: number;
  prompt_cache?: PromptCacheSnapshot;
  compactions: CompactionEvent[];
};

/**
 * One Claude account managed by claude-swap (`cswap`), from `cswap list --json`.
 * claude-swap polls each account's plan usage itself; AionUi only reads it.
 */
export type ClaudeSwapAccount = {
  /** claude-swap slot number, used to switch to the account. */
  number: number;
  email: string;
  alias?: string;
  active: boolean;
  /** Held out of claude-swap's auto-rotation. Switching to it still works. */
  disabled?: boolean;
  /** Plan label, e.g. `Pro`, `Max`. */
  plan?: string;
  /**
   * claude-swap `usageStatus`: `ok`, `api_key`, `token_expired`,
   * `relogin_required`, `no_credentials`, `unavailable`, ...
   */
  status: string;
  windows: UsageLimitWindow[];
  /** Epoch milliseconds the shown usage was fetched. */
  updated_at_ms?: number;
  /** The latest fetch failed and older data is shown (e.g. `http-429`). */
  usage_error?: string;
};

export type ClaudeSwapSnapshot = {
  /** Epoch milliseconds AionUi read the account list. */
  read_at_ms: number;
  accounts: ClaudeSwapAccount[];
};

export type ClaudeSwapSwitchRequest = { number: number };

export type ClaudeSwapSwitchResult =
  | { ok: true; active_number: number; message?: string; warnings: string[] }
  | { ok: false; error: string };

export type UsageLimitsResponse = {
  /** Absent when the agent has never written usage data on this machine. */
  claude?: AgentUsageSnapshot;
  /** Claude accounts from claude-swap; when present, the panel shows these instead of `claude`. */
  claude_swap?: ClaudeSwapSnapshot;
  codex?: AgentUsageSnapshot;
  /** Antigravity (`agy`, Gemini) limits per model group; absent when agy is not installed. */
  antigravity?: AgentUsageSnapshot;
  /** Human-readable reasons a source could not be read (missing files are not errors). */
  errors: string[];
};
