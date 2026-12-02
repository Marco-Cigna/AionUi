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

const DEFAULT_SETTINGS: TTeamEfficiencySettings = {
  idle_notify: 'passive',
  team_settled_wake: true,
  background_batch_window_ms: 4000,
  wake_diff_enabled: true,
  delivery_retry_backoff_ms: 1500,
  task_scoped_sessions: true,
  context_budget_percent: 60,
  context_budget_max_tokens: 120000,
  auto_rotate_on_budget: true,
  auto_dispatch: true,
  max_workers: 2,
  worker_idle_timeout_secs: 600,
  lead_only_chat: false,
  paused: false,
  auto_pause_at_limit_percent: null,
  fallback_lead_backend: null,
  fallback_lead_model: null,
  role_templates: [],
};

export type PlanLimitWarning = {
  provider: string;
  usedPercent: number;
  suggestedBackend: string;
  suggestedModel?: string;
};

export function useTeamEfficiency(team_id: string, assistants: TeamAssistant[]) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [dismissedLimitKey, setDismissedLimitKey] = useState<string | null>(null);
  const autoPausedKeyRef = useRef<string | null>(null);

  const { data: settings = DEFAULT_SETTINGS, mutate: mutateSettings } = useSWR<TTeamEfficiencySettings>(
    team_id ? `team-efficiency-settings/${team_id}` : null,
    () => ipcBridge.team.getEfficiencySettings.invoke({ team_id }),
    { refreshInterval: 15_000, revalidateOnFocus: false }
  );

  const { data: usage, mutate: mutateUsage } = useSWR<TTeamUsageSummary>(
    team_id ? `team-usage/${team_id}` : null,
    () => ipcBridge.team.getUsage.invoke({ team_id, limit: 150 }),
    { refreshInterval: 10_000, revalidateOnFocus: false }
  );

  const { data: locks = [], mutate: mutateLocks } = useSWR<TTeamResourceLock[]>(
    team_id ? `team-locks/${team_id}` : null,
    () => ipcBridge.team.listLocks.invoke({ team_id }),
    { refreshInterval: 5_000, revalidateOnFocus: false }
  );

  const { data: tasks = [], mutate: mutateTasks } = useSWR<ITeamTaskItem[]>(
    team_id ? `team-board-tasks/${team_id}` : null,
    () => ipcBridge.team.listTasks.invoke({ team_id, limit: 500 }),
    { refreshInterval: 10_000, revalidateOnFocus: false }
  );

  // Live refresh on task and agent status changes.
  useEffect(() => {
    const unsubTask = ipcBridge.team.taskChanged.on((evt) => {
      if (evt.team_id === team_id) {
        void mutateTasks();
        void mutateUsage();
      }
    });
    const unsubAgent = ipcBridge.team.agentStatusChanged.on((evt) => {
      if (evt.team_id === team_id) {
        void mutateLocks();
        void mutateUsage();
      }
    });
    return () => {
      unsubTask();
      unsubAgent();
    };
  }, [mutateLocks, mutateTasks, mutateUsage, team_id]);

  const updateSettings = useCallback(
    async (patch: TUpdateTeamEfficiencySettings) => {
      setBusyAction('settings');
      try {
        const updated = await ipcBridge.team.updateEfficiencySettings.invoke({ team_id, settings: patch });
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

    const suggestedBackend = settings.fallback_lead_backend?.trim() || (providerKey === 'claude' ? 'codex' : 'claude');
    const suggestedModel = settings.fallback_lead_model?.trim() || undefined;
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
