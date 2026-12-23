/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import { ipcBridge } from '@/common';
import type {
  ITeamTaskItem,
  TeamAssistant,
  TTeamEfficiencySettings,
  TTeamResourceLock,
  TTeamUsageSummary,
  TUpdateTeamEfficiencySettings,
} from '@/common/types/team/teamTypes';
import { useUsageLimits } from '@/renderer/components/agent/usage/usageStores';
import { DEFAULT_EFFICIENCY_SETTINGS, normalizeEfficiencySettings, suggestLeadFallback } from './teamPresets';

import { mergeBoardTask } from './teamBoardState';

export type PlanLimitWarning = {
  provider: string;
  usedPercent: number;
  suggestedBackend: string;
  suggestedModel?: string;
};

export function useTeamEfficiency(team_id: string, assistants: TeamAssistant[]) {
  const [usageVisible, setUsageVisible] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [dismissedLimitKey, setDismissedLimitKey] = useState<string | null>(null);
  const autoPausedKeyRef = useRef<string | null>(null);

  const { data: persistedSettings, mutate: mutateSettings } = useSWR<TTeamEfficiencySettings>(
    team_id ? `team-efficiency-settings/${team_id}` : null,
    async () => normalizeEfficiencySettings(await ipcBridge.team.getEfficiencySettings.invoke({ team_id })),
    { refreshInterval: 60_000, revalidateOnFocus: true }
  );

  const settings = persistedSettings ?? DEFAULT_EFFICIENCY_SETTINGS;

  const { data: usage, mutate: mutateUsage } = useSWR<TTeamUsageSummary>(
    team_id && usageVisible ? `team-usage/${team_id}` : null,
    () => ipcBridge.team.getUsage.invoke({ team_id, limit: 150 }),
    { refreshInterval: 60_000, revalidateOnFocus: true }
  );

  const { data: locks = [], mutate: mutateLocks } = useSWR<TTeamResourceLock[]>(
    team_id ? `team-locks/${team_id}` : null,
    () => ipcBridge.team.listLocks.invoke({ team_id }),
    { refreshInterval: 15_000, revalidateOnFocus: true }
  );

  const { data: cachedTasks, mutate: mutateTasks } = useSWR<ITeamTaskItem[]>(
    team_id ? `team-board-tasks/${team_id}` : null,
    () => ipcBridge.team.listTasks.invoke({ team_id, limit: 500, include_open: true }),
    { refreshInterval: 60_000, revalidateOnFocus: true }
  );

  const tasks = cachedTasks ?? [];
  const hasSnapshot = cachedTasks !== undefined;

  // Live refresh on task and agent status changes.
  useEffect(() => {
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let reconcileTasks = false;
    const scheduleRefresh = (tasksChanged = false) => {
      reconcileTasks ||= tasksChanged;
      if (refresh !== undefined) return;
      refresh = setTimeout(() => {
        refresh = undefined;
        if (reconcileTasks) void mutateTasks();
        reconcileTasks = false;
        void mutateLocks();
        void mutateUsage();
      }, 350);
    };
    const unsubTask = ipcBridge.team.taskChanged.on((evt) => {
      if (evt.team_id !== team_id) return;
      const task = evt.task;
      if (!task || !hasSnapshot) return scheduleRefresh(true);
      void mutateTasks((rows) => rows && mergeBoardTask(rows, task), { revalidate: false });
      // Terminal changes may unblock other rows, even outside the loaded page.
      scheduleRefresh(task.status === 'completed' || task.status === 'deleted' || task.blocked_by.length > 0);
    });
    const unsubAgent = ipcBridge.team.agentStatusChanged.on((evt) => {
      if (evt.team_id === team_id) scheduleRefresh();
    });
    return () => {
      clearTimeout(refresh);
      unsubTask();
      unsubAgent();
    };
  }, [hasSnapshot, mutateLocks, mutateTasks, mutateUsage, team_id]);

  const updateSettings = useCallback(
    async (patch: TUpdateTeamEfficiencySettings) => {
      setBusyAction('settings');
      try {
        const updated = normalizeEfficiencySettings(
          await ipcBridge.team.updateEfficiencySettings.invoke({ team_id, settings: patch })
        );
        await mutateSettings(updated, { revalidate: false });
        return updated;
      } finally {
        setBusyAction(null);
      }
    },
    [mutateSettings, team_id]
  );

  const togglePause = useCallback(async () => {
    setBusyAction('pause');
    try {
      const res = settings.paused
        ? await ipcBridge.team.resumeTeam.invoke({ team_id })
        : await ipcBridge.team.pauseTeam.invoke({ team_id });
      await Promise.all([mutateSettings(), mutateTasks()]);
      return res;
    } finally {
      setBusyAction(null);
    }
  }, [mutateSettings, mutateTasks, settings.paused, team_id]);

  const handoffAgent = useCallback(
    async (slot_id: string, summary?: string, force_now = false) => {
      setBusyAction(`handoff:${slot_id}`);
      try {
        const res = await ipcBridge.team.handoffAgent.invoke({
          team_id,
          slot_id,
          summary,
          force_now,
        });
        await mutateUsage();
        return res;
      } finally {
        setBusyAction(null);
      }
    },
    [mutateUsage, team_id]
  );

  const sleepAgent = useCallback(
    async (slot_id: string) => {
      setBusyAction(`sleep:${slot_id}`);
      try {
        const res = await ipcBridge.team.sleepAgent.invoke({ team_id, slot_id });
        await mutateLocks();
        return res;
      } finally {
        setBusyAction(null);
      }
    },
    [mutateLocks, team_id]
  );

  const switchLeadProvider = useCallback(
    async (backend: string, model?: string, reason?: string, force_now = false) => {
      setBusyAction('switch-lead');
      try {
        const res = await ipcBridge.team.switchLeadProvider.invoke({
          team_id,
          backend,
          model,
          reason,
          force_now,
        });
        await mutateUsage();
        return res;
      } finally {
        setBusyAction(null);
      }
    },
    [mutateUsage, team_id]
  );

  // Phase 7.5: plan-limit warning & optional auto-pause using existing usageLimits store.
  const limitsSnapshot = useUsageLimits();
  const leadAssistant = useMemo(() => assistants.find((a) => a.role === 'leader') ?? assistants[0], [assistants]);

  const planLimitWarning = useMemo<PlanLimitWarning | null>(() => {
    const data = limitsSnapshot.data;
    if (!data || !leadAssistant) return null;
    const leadBackend = leadAssistant.assistant_backend.toLowerCase();
    const providerKey = leadBackend.includes('claude') ? 'claude' : leadBackend.includes('codex') ? 'codex' : null;
    if (!providerKey) return null;

    const providerLimits = providerKey === 'claude' ? data.claude : data.codex;
    const windows = providerLimits?.windows ?? [];
    const maxUsed = windows.reduce((max, win) => Math.max(max, win.used_percent ?? 0), 0);
    const warnThreshold = Math.min(85, settings.auto_pause_at_limit_percent ?? 85);
    if (maxUsed < warnThreshold) return null;

    const { backend: suggestedBackend, model: suggestedModel } = suggestLeadFallback(providerKey, {
      fallback_lead_backend: settings.fallback_lead_backend,
      fallback_lead_model: settings.fallback_lead_model,
    });
    const key = `${providerKey}:${Math.floor(maxUsed / 5) * 5}`;
    if (dismissedLimitKey === key) return null;

    return {
      provider: providerKey,
      usedPercent: Math.round(maxUsed),
      suggestedBackend,
      suggestedModel,
    };
  }, [
    dismissedLimitKey,
    leadAssistant,
    limitsSnapshot.data,
    settings.auto_pause_at_limit_percent,
    settings.fallback_lead_backend,
    settings.fallback_lead_model,
  ]);

  useEffect(() => {
    if (!planLimitWarning || !settings.auto_pause_at_limit_percent || settings.paused) return;
    if (planLimitWarning.usedPercent < settings.auto_pause_at_limit_percent) return;
    const pauseKey = `${team_id}:${planLimitWarning.provider}:${settings.auto_pause_at_limit_percent}`;
    if (autoPausedKeyRef.current === pauseKey) return;
    autoPausedKeyRef.current = pauseKey;
    void ipcBridge.team.pauseTeam.invoke({ team_id }).then(() => mutateSettings());
  }, [mutateSettings, planLimitWarning, settings.auto_pause_at_limit_percent, settings.paused, team_id]);

  const dismissPlanLimitWarning = useCallback(() => {
    if (!planLimitWarning) return;
    setDismissedLimitKey(`${planLimitWarning.provider}:${Math.floor(planLimitWarning.usedPercent / 5) * 5}`);
  }, [planLimitWarning]);

  return {
    settings,
    setUsageVisible,
    loadUsage: () => ipcBridge.team.getUsage.invoke({ team_id, limit: 150 }),
    settingsAvailable: persistedSettings !== undefined,
    usage,
    locks,
    tasks,
    busyAction,
    planLimitWarning,
    dismissPlanLimitWarning,
    updateSettings,
    togglePause,
    handoffAgent,
    sleepAgent,
    switchLeadProvider,
    refreshAll: () => Promise.all([mutateSettings(), mutateUsage(), mutateLocks(), mutateTasks()]),
  };
}
