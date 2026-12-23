/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useMemo, useState } from 'react';
import { ipcBridge } from '@/common';
import type { ITeamSlotWork, TeamAssistant, TTeamUsageSummary } from '@/common/types/team/teamTypes';
import type { TeamMemberDisplayStatus } from '../../teamBoardState';
import { currentAction, handleFrame, lastAction, type Action, type Signal } from './toolActivity';

export type WorkerTools = ReadonlyMap<string, { current?: Action; last?: { action: Action; at: number } }>;
type Props = {
  members: TeamAssistant[];
  slots: Readonly<Record<string, ITeamSlotWork | undefined>>;
  statuses: ReadonlyMap<string, TeamMemberDisplayStatus>;
  snapshot?: { time: number; data: TTeamUsageSummary['live_workers'] };
};

/** One subscription for the board. Coalesce bursts without retaining message payloads. */
export function useToolActivity({ members, slots, statuses, snapshot }: Props): WorkerTools {
  const [signals, setSignals] = useState<Map<string, Signal>>(() => new Map());
  const key = JSON.stringify(members.map((m) => m.conversation_id).filter(Boolean));
  useEffect(() => {
    const conversations = new Set<string>(JSON.parse(key));
    const active = new Map<string, Signal>();
    setSignals(new Map());
    let pending: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = ipcBridge.conversation.responseStream.on((frame) => {
      const id = frame.conversation_id;
      if (!conversations.has(id)) return;
      const prev = active.get(id);
      const next = handleFrame(prev, frame, Date.now());
      if (!next || prev === next) return;
      active.set(id, next);
      if (!pending)
        pending = setTimeout(() => {
          pending = undefined;
          setSignals(new Map(active));
        }, 120);
    });
    return () => {
      unsubscribe();
      clearTimeout(pending);
    };
  }, [key]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const deadlines: number[] = [];
    if (snapshot) deadlines.push(snapshot.time + 22000);
    for (const signal of signals.values()) {
      if (signal.thinking) deadlines.push(signal.thinking + 8000);
      for (const call of signal.calls.values()) deadlines.push(call.at + 20000);
    }
    const nearest = Math.min(...deadlines.filter((at) => at > now));
    if (!Number.isFinite(nearest)) return;
    const timer = setTimeout(() => setTick(Date.now()), nearest - now + 1);
    return () => clearTimeout(timer);
  }, [signals, snapshot, tick]);
  return useMemo(() => {
    const now = Math.max(tick, Date.now());
    const result = new Map<string, { current?: Action; last?: { action: Action; at: number } }>();
    for (const m of members) {
      const slot = m.slot_id,
        live = snapshot?.data?.[slot],
        signal = signals.get(m.conversation_id);
      const status = statuses.get(slot);
      const current =
        status && ['active', 'testing', 'checking'].includes(status)
          ? currentAction(signal, live, slots[slot], snapshot?.time ?? 0, now)
          : undefined;
      result.set(slot, { current, last: lastAction(signal, live) });
    }
    return result;
  }, [members, slots, statuses, snapshot, signals, tick]);
}
