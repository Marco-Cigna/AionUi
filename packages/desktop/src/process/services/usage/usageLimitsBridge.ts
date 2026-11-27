/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { UsageLimitsResponse } from '@/common/types/provider/usageLimits';
import { createClaudeUsageProbe, isClaudeUsageProbeEnabled, runClaudeUsageCommand } from './claudeUsageProbe';
import { defaultUsageLimitsPaths, readUsageLimits } from './usageLimitsReader';

/** Several windows poll at once; share one read per short interval. */
const CACHE_MS = 5_000;

let cached: { at: number; value: Promise<UsageLimitsResponse> } | null = null;

/**
 * Usage limits bridge: the renderer cannot touch the file system, so the main
 * process reads the agents' local usage files and returns a snapshot.
 */
export function initUsageLimitsBridge(): void {
  const claudeProbe = isClaudeUsageProbeEnabled()
    ? createClaudeUsageProbe({
        usageDir: defaultUsageLimitsPaths().claudeUsageDir,
        now: Date.now,
        run: runClaudeUsageCommand,
      })
    : null;

  ipcBridge.usageLimits.get.provider(() => {
    // Refresh Claude plan limits in the background while the renderer polls;
    // the next poll after it finishes reads the new data.
    void claudeProbe?.maybeRefresh().then((updated) => {
      if (updated) cached = null;
    });

    const now = Date.now();
    if (!cached || now - cached.at > CACHE_MS) {
      cached = {
        at: now,
        value: readUsageLimits().catch(
          (error: unknown): UsageLimitsResponse => ({
            errors: [error instanceof Error ? error.message : String(error)],
          })
        ),
      };
    }
    return cached.value;
  });
}
