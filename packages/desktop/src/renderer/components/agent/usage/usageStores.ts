/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useSyncExternalStore } from 'react';

import { ipcBridge } from '@/common';
import type { TokenUsageData } from '@/common/config/storage';
import type { ClaudeSwapSwitchResult, UsageLimitsResponse } from '@/common/types/provider/usageLimits';
import { isElectronDesktop } from '@/renderer/utils/platform';
import {
  loadTrackerState,
  pruneTrackerState,
  recordUsage,
  saveTrackerState,
  type UsageTrackerState,
} from './conversationUsageTracker';

/**
 * App-wide usage stores shared by the send-box indicators and the sidebar
 * panel, so every surface shows the same numbers without duplicate polling.
 */

// ---------------------------------------------------------------------------
// Conversation usage tracker (cache estimate, compactions, daily spend)
// ---------------------------------------------------------------------------

let trackerState: UsageTrackerState | null = null;
const trackerListeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

const getTrackerState = (): UsageTrackerState => {
  if (!trackerState) trackerState = pruneTrackerState(loadTrackerState(), Date.now());
  return trackerState;
};

const subscribeTracker = (listener: () => void): (() => void) => {
  trackerListeners.add(listener);
  return () => trackerListeners.delete(listener);
};

/** Record a usage report for a conversation (no-op when nothing changed). */
export function trackConversationUsage(conversation_id: string, usage: TokenUsageData): void {
  const prev = getTrackerState();
  const next = recordUsage(prev, conversation_id, usage, Date.now());
  if (next === prev) return;
  trackerState = next;
  trackerListeners.forEach((listener) => listener());
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveTrackerState(pruneTrackerState(getTrackerState(), Date.now())), 1000);
}

export function useUsageTracker(): UsageTrackerState {
  return useSyncExternalStore(subscribeTracker, getTrackerState, getTrackerState);
}

/** Feed a conversation's live usage into the tracker whenever it changes. */
export function useTrackConversationUsage(conversation_id: string, usage: TokenUsageData | null): void {
  useEffect(() => {
    if (usage) trackConversationUsage(conversation_id, usage);
  }, [conversation_id, usage]);
}

// ---------------------------------------------------------------------------
// Subscription usage limits (Claude Code / Codex), polled from the main process
// ---------------------------------------------------------------------------

const POLL_MS = 30_000;
/** The WebUI has no main process to answer; never wait forever. */
const INVOKE_TIMEOUT_MS = 5_000;

type LimitsSnapshot = { data: UsageLimitsResponse | null; loading: boolean; supported: boolean };

let limitsSnapshot: LimitsSnapshot = { data: null, loading: false, supported: true };
const limitsListeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<void> | null = null;

const setLimits = (patch: Partial<LimitsSnapshot>) => {
  limitsSnapshot = { ...limitsSnapshot, ...patch };
  limitsListeners.forEach((listener) => listener());
};

/** Fetch usage limits now (deduplicated while a request is in flight). */
export function refreshUsageLimits(): Promise<void> {
  // The channel is absent in the WebUI shell (and in partial test doubles of ipcBridge).
  const channel = isElectronDesktop() ? ipcBridge.usageLimits?.get : undefined;
  if (!channel) {
    if (limitsSnapshot.supported) setLimits({ supported: false });
    return Promise.resolve();
  }
  if (inFlight) return inFlight;
  setLimits({ loading: true });
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), INVOKE_TIMEOUT_MS));
  inFlight = Promise.race([Promise.resolve().then(() => channel.invoke()), timeout])
    .then((data) => setLimits({ data: data ?? limitsSnapshot.data, loading: false }))
    .catch(() => setLimits({ loading: false }))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Make another claude-swap account the active Claude Code login, then reload the limits. */
export async function switchClaudeAccount(number: number): Promise<ClaudeSwapSwitchResult> {
  const channel = isElectronDesktop() ? ipcBridge.usageLimits?.switchClaudeAccount : undefined;
  if (!channel) return { ok: false, error: 'Switching accounts is available in the desktop app' };
  let result: ClaudeSwapSwitchResult;
  try {
    result = await channel.invoke({ number });
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  // The first call may join a poll that started before the switch; the second reads fresh data.
  await refreshUsageLimits();
  await refreshUsageLimits();
  return result;
}

const subscribeLimits = (listener: () => void): (() => void) => {
  limitsListeners.add(listener);
  if (limitsListeners.size === 1) {
    void refreshUsageLimits();
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshUsageLimits();
    }, POLL_MS);
  }
  return () => {
    limitsListeners.delete(listener);
    if (limitsListeners.size === 0 && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
};

const getLimitsSnapshot = (): LimitsSnapshot => limitsSnapshot;

export function useUsageLimits(): LimitsSnapshot {
  return useSyncExternalStore(subscribeLimits, getLimitsSnapshot, getLimitsSnapshot);
}

// ---------------------------------------------------------------------------
// Clock — re-render once a second while a countdown is visible
// ---------------------------------------------------------------------------

let nowMs = Date.now();
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;

const subscribeClock = (listener: () => void): (() => void) => {
  clockListeners.add(listener);
  if (!clockTimer) {
    nowMs = Date.now();
    clockTimer = setInterval(() => {
      nowMs = Date.now();
      clockListeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
};

const getNow = (): number => nowMs;

/** Current time, ticking every second while any subscriber is mounted. */
export function useNow(): number {
  return useSyncExternalStore(subscribeClock, getNow, getNow);
}
