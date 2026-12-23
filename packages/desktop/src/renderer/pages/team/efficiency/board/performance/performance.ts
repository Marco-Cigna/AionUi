/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import type { ITeamTaskItem, TTeamUsageSummary } from '@/common/types/team/teamTypes';

export const hour = 3600000;
export const phases = [
  'work',
  'checks',
  'ready',
  'dependency',
  'resource',
  'waiting',
  'quota',
  'unavailable',
  'idle',
] as const;

export function utilisation(time?: TTeamUsageSummary['worker_time']) {
  const rows = new Map<string, { parts: Record<string, number>; busy: number; total: number }>();
  let busy = 0;
  let missed = 0;
  for (const [slot, parts] of Object.entries(time?.by_slot ?? {})) {
    const total = phases.reduce((n, key) => n + (parts[key] ?? 0), 0);
    if (total <= 0) continue;
    const working = (parts.work ?? 0) + (parts.checks ?? 0);
    busy += working;
    missed += parts.ready ?? 0;
    rows.set(slot, { parts, busy: working, total });
  }
  // Worker-seconds, not wall time. Never charge one ready job to every idle teammate.
  return { rows, missed, efficiency: busy + missed ? busy / (busy + missed) : undefined };
}

export function availableIdle(
  slot: string,
  tasks: ITeamTaskItem[],
  live?: NonNullable<TTeamUsageSummary['live_workers']>[string]
) {
  return (
    live?.phase === 'idle' &&
    !live.queued &&
    !live.checks?.length &&
    !live.locks?.length &&
    !tasks.some((task) => task.owner === slot && (task.status === 'in_progress' || task.status === 'pending'))
  );
}

export function period(hours: number) {
  return hours === 168
    ? new Intl.NumberFormat(undefined, { style: 'unit', unit: 'day', unitDisplay: 'short' }).format(7)
    : duration(hours * hour);
}

export function duration(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const [unit, scale] =
    ms >= hour ? (['hour', hour] as const) : ms >= 60000 ? (['minute', 60000] as const) : (['second', 1000] as const);
  return new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit,
    unitDisplay: 'short',
    maximumFractionDigits: 1,
  }).format(ms / scale);
}
