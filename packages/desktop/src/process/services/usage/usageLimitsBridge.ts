/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import os from 'node:os';
import path from 'node:path';

import { ipcBridge } from '@/common';
import type { ClaudeSwapSnapshot, UsageLimitsResponse } from '@/common/types/provider/usageLimits';
import { createAntigravityUsage, isAntigravityUsageEnabled, runAgy } from './antigravityUsage';
import { createClaudeSwapClient, isClaudeSwapEnabled, runCswap } from './claudeSwap';
import { createClaudeUsageProbe, isClaudeUsageProbeEnabled, runClaudeUsageCommand } from './claudeUsageProbe';
import { defaultUsageLimitsPaths, readUsageLimits } from './usageLimitsReader';

/** Several windows poll at once; share one read per short interval. */
const CACHE_MS = 5_000;
/**
 * The renderer gives up after 5 s. A `cswap list` that is fetching usage can
 * take longer, so answer with the previous account list meanwhile.
 */
const SWAP_WAIT_MS = 2_500;

let cached: { at: number; value: Promise<UsageLimitsResponse> } | null = null;

/**
 * Usage limits bridge: the renderer cannot touch the file system, so the main
 * process reads the agents' local usage files and returns a snapshot.
 *
 * Claude: claude-swap's account list is the default when it is installed;
 * otherwise the status-line files, kept fresh by the `/usage` probe.
 */
export function initUsageLimitsBridge(): void {
  const claudeSwap = isClaudeSwapEnabled() ? createClaudeSwapClient({ now: Date.now, run: runCswap }) : null;
  const claudeProbe = isClaudeUsageProbeEnabled()
    ? createClaudeUsageProbe({
        usageDir: defaultUsageLimitsPaths().claudeUsageDir,
        now: Date.now,
        run: runClaudeUsageCommand,
      })
    : null;
  const antigravity = isAntigravityUsageEnabled()
    ? createAntigravityUsage({
        workDir: path.join(os.homedir(), '.aionui-usage', 'antigravity'),
        now: Date.now,
        run: runAgy,
      })
    : null;
  let lastSwap: ClaudeSwapSnapshot | null = null;

  const readSwap = async (): Promise<ClaudeSwapSnapshot | null> => {
    if (!claudeSwap) return null;
    const pending = claudeSwap.read().then((snapshot) => {
      lastSwap = snapshot;
      return snapshot;
    });
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), SWAP_WAIT_MS));
    const result = await Promise.race([pending, timeout]);
    if (result === 'timeout') {
      // Show the new list on the next poll once the slow read lands.
      void pending.then(() => {
        cached = null;
      });
      return lastSwap;
    }
    return result;
  };

  const read = async (): Promise<UsageLimitsResponse> => {
    const [swap, limits] = await Promise.all([readSwap(), readUsageLimits()]);
    if (!swap) {
      // No claude-swap: refresh Claude Code's own plan limits in the background;
      // the next poll after it finishes reads the new data.
      void claudeProbe?.maybeRefresh().then((updated) => {
        if (updated) cached = null;
      });
    }
    // Antigravity answers in a few seconds; show its limits from the next poll on.
    void antigravity?.maybeRefresh().then((updated) => {
      if (updated) cached = null;
    });
    const gemini = antigravity?.current();
    return { ...limits, ...(swap ? { claude_swap: swap } : {}), ...(gemini ? { antigravity: gemini } : {}) };
  };

  ipcBridge.usageLimits.get.provider(() => {
    const now = Date.now();
    if (!cached || now - cached.at > CACHE_MS) {
      cached = {
        at: now,
        value: read().catch(
          (error: unknown): UsageLimitsResponse => ({
            errors: [error instanceof Error ? error.message : String(error)],
          })
        ),
      };
    }
    return cached.value;
  });

  ipcBridge.usageLimits.switchClaudeAccount.provider(async ({ number }) => {
    if (!claudeSwap) return { ok: false, error: 'claude-swap is turned off (AIONUI_CLAUDE_SWAP)' };
    const result = await claudeSwap.switchTo(number);
    cached = null;
    return result;
  });
}
