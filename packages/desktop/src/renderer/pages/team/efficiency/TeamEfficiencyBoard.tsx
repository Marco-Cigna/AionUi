/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Alert, Button, Drawer, Message, Modal, Progress, Select, Spin, Tag, Tooltip } from '@arco-design/web-react';
import { Lock, PauseOne, Play, Refresh, SettingTwo, Sleep } from '@icon-park/react';
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';
import type { ITeamRunAck, ITeamTaskItem, TeamAssistant, TTeam } from '@/common/types/team/teamTypes';
import type { TChatConversation } from '@/common/config/storage';
import { getConversationOrNull } from '@/renderer/pages/conversation/utils/conversationCache';
import TeamActivityView from '../activity/TeamActivityView';
import TeamChatView from '../components/TeamChatView';
import type { TeamRunReconcileResult, TeamRunViewState } from '../hooks/useTeamRunView';
import TeamTaskDetailDrawer from './TeamTaskDetailDrawer';
import { formatTeamStatusSummary, formatTokenCount } from './teamSlashCommands';
import {
  countRunningWorkers,
  memberStatusColor,
  getTaskDisplay,
  shortTaskId,
  type TaskBucket,
  type TeamMemberDisplayStatus,
} from './teamBoardState';
import styles from './TeamEfficiencyBoard.module.css';
import type { useTeamEfficiency } from './useTeamEfficiency';

type BoardSubView = 'board' | 'graph' | 'activity';

type Props = {
  team: TTeam;
  assistants: TeamAssistant[];
  efficiency: ReturnType<typeof useTeamEfficiency>;
  leadAssistant?: TeamAssistant;
  leadConversation?: TChatConversation | null;
  leadConversationLoading: boolean;
  leadConversationError: boolean;
  onRetryLeadConversation: () => void;
  memberStatuses: ReadonlyMap<string, TeamMemberDisplayStatus>;
  teamRunView: TeamRunViewState;
  onTeamRunAck: (ack: ITeamRunAck) => void;
  onTeamSlotPaused: (slot_id: string) => void;
  onRunStateStale: () => Promise<TeamRunReconcileResult>;
  onOpenSettings: () => void;
  onLeadSwitched: () => Promise<void>;
  onPrefillLeadChat: (text: string) => void;
};

const LEAD_PROVIDER_OPTIONS = [
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'gemini', label: 'Gemini' },
];

const WorkerReadOnlyDrawer: React.FC<{
  team_id: string;
  worker: TeamAssistant | null;
  onClose: () => void;
}> = ({ team_id, worker, onClose }) => {
  const { t } = useTranslation();
  const { data: conversation, isLoading } = useSWR<TChatConversation | null>(
    worker?.conversation_id ? `team-worker-readonly/${worker.conversation_id}` : null,
    () => getConversationOrNull(worker!.conversation_id),
    { revalidateOnFocus: false }
  );

  return (
    <Drawer
      width={560}
      visible={Boolean(worker)}
      onCancel={onClose}
      footer={null}
      title={
        worker ? (
          <div className='flex items-center gap-8px'>
            <span className='font-600 text-14px text-t-primary'>{worker.assistant_name}</span>
            <Tag size='small' color='gray'>
              {t('team.efficiency.readOnlySession', { defaultValue: 'Read-only worker session' })}
            </Tag>
          </div>
        ) : null
      }
    >
      {isLoading ? (
        <div className='flex h-240px items-center justify-center'>
          <Spin />
        </div>
      ) : conversation ? (
        <div className='flex h-[calc(100vh-110px)] min-h-0 flex-col'>
          <TeamChatView
            conversation={conversation}
            hideSendBox
            team_id={team_id}
            slot_id={worker?.slot_id}
            assistant_name={worker?.assistant_name}
            assistant_backend={worker?.assistant_backend}
            agent_icon={worker?.icon}
            isLeader={false}
          />
        </div>
      ) : (
        <div className='py-24px text-center text-13px text-t-secondary'>
          {t('team.noMessages', { defaultValue: 'No messages yet.' })}
        </div>
      )}
    </Drawer>
  );
};

const DagGraphView: React.FC<{
  tasks: ITeamTaskItem[];
  onSelect: (task: ITeamTaskItem) => void;
  taskDisplay: ReadonlyMap<string, ReturnType<typeof getTaskDisplay>>;
}> = ({ tasks, onSelect, taskDisplay }) => {
  const activeTasks = useMemo(() => tasks.filter((item) => item.status !== 'deleted'), [tasks]);

  const layout = useMemo(() => {
    const byId = new Map(activeTasks.map((t) => [t.id, t]));
    const depthCache = new Map<string, number>();
    const depthOf = (id: string, stack = new Set<string>()): number => {
      if (depthCache.has(id)) return depthCache.get(id)!;
      if (stack.has(id)) return 0;
      stack.add(id);
      const task = byId.get(id);
      if (!task || task.blocked_by.length === 0) {
        depthCache.set(id, 0);
        return 0;
      }
      const d = 1 + Math.max(...task.blocked_by.map((dep) => depthOf(dep, stack)));
      depthCache.set(id, d);
      return d;
    };

    const cols = new Map<number, ITeamTaskItem[]>();
    for (const task of activeTasks) {
      const col = depthOf(task.id);
      const list = cols.get(col) ?? [];
      list.push(task);
      cols.set(col, list);
    }

    const pos = new Map<string, { x: number; y: number }>();
    const colW = 210;
    const rowH = 74;
    let maxCol = 0;
    let maxRows = 1;
    cols.forEach((items, colIdx) => {
      maxCol = Math.max(maxCol, colIdx);
      maxRows = Math.max(maxRows, items.length);
      items.forEach((item, rowIdx) => {
        pos.set(item.id, { x: 20 + colIdx * colW, y: 20 + rowIdx * rowH });
      });
    });

    return {
      pos,
      width: Math.max(540, (maxCol + 1) * colW + 40),
      height: Math.max(240, maxRows * rowH + 40),
    };
  }, [activeTasks]);

  return (
    <div className='rounded-10px border border-solid border-border-2 bg-bg-1 p-12px overflow-auto'>
      <svg width={layout.width} height={layout.height} className='block'>
        {activeTasks.flatMap((task) => {
          const target = layout.pos.get(task.id);
          if (!target) return [];
          return task.blocked_by.map((depId) => {
            const source = layout.pos.get(depId);
            if (!source) return null;
            const x1 = source.x + 172;
            const y1 = source.y + 26;
            const x2 = target.x;
            const y2 = target.y + 26;
            const mx = (x1 + x2) / 2;
            return (
              <path
                key={`${depId}->${task.id}`}
                d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                fill='none'
                stroke='var(--color-border-3)'
                strokeWidth={1.5}
              />
            );
          });
        })}
        {activeTasks.map((task) => {
          const pt = layout.pos.get(task.id);
          if (!pt) return null;
          const bucket = taskDisplay.get(task.id)?.bucket ?? 'ready';
          const stroke =
            bucket === 'blocked' || taskDisplay.get(task.id)?.state === 'failed'
              ? 'rgb(var(--danger-6))'
              : bucket === 'running' || bucket === 'done'
                ? 'rgb(var(--success-6))'
                : bucket === 'review'
                  ? 'rgb(var(--warning-6))'
                  : 'var(--color-border-3)';
          return (
            <g
              key={task.id}
              transform={`translate(${pt.x}, ${pt.y})`}
              className='cursor-pointer'
              role='button'
              tabIndex={0}
              aria-label={task.subject}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                onSelect(task);
              }}
              onClick={() => onSelect(task)}
            >
              <rect width={172} height={52} rx={8} fill='var(--color-bg-2)' stroke={stroke} strokeWidth={1.5} />
              <text x={10} y={22} fontSize={12} fontWeight={600} fill='var(--color-text-1)'>
                {task.subject.length > 20 ? `${task.subject.slice(0, 19)}…` : task.subject}
              </text>
              <text x={10} y={40} fontSize={11} fill='var(--color-text-3)'>
                {bucket} {task.kind ? `· ${task.kind}` : ''}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

const TeamEfficiencyBoard: React.FC<Props> = ({
  team,
  assistants,
  efficiency,
  leadAssistant,
  leadConversation,
  leadConversationLoading,
  leadConversationError,
  onRetryLeadConversation,
  memberStatuses,
  teamRunView,
  onTeamRunAck,
  onTeamSlotPaused,
  onRunStateStale,
  onOpenSettings,
  onLeadSwitched,
  onPrefillLeadChat,
}) => {
  const { t } = useTranslation();
  const [subView, setSubView] = useState<BoardSubView>('board');
  const [workerFilter, setWorkerFilter] = useState<TeamMemberDisplayStatus | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const selectTask = (task: ITeamTaskItem) => setSelectedTaskId(task.id);
  const setUsageVisible = efficiency.setUsageVisible;
  useEffect(() => () => setUsageVisible(false), [setUsageVisible]);
  const [inspectWorker, setInspectWorker] = useState<TeamAssistant | null>(null);

  const visibleTasks = useMemo(() => efficiency.tasks.filter((task) => task.status !== 'deleted'), [efficiency.tasks]);
  const taskIds = useMemo(() => visibleTasks.map((task) => task.id), [visibleTasks]);
  const rosterTasks = useMemo(() => {
    const byId = new Map<string, ITeamTaskItem>();
    const byOwner = new Map<string, ITeamTaskItem[]>();
    for (const task of visibleTasks) {
      if (task.status === 'completed') continue;
      byId.set(task.id, task);
      if (task.owner && task.status === 'in_progress') {
        const assignments = byOwner.get(task.owner) ?? [];
        assignments.push(task);
        byOwner.set(task.owner, assignments);
      }
    }
    return { byId, byOwner };
  }, [visibleTasks]);
  const completedIds = useMemo(
    () => new Set(visibleTasks.filter((task) => task.status === 'completed').map((task) => task.id)),
    [visibleTasks]
  );

  const resourceOwners = useMemo(() => {
    const result = new Map<string, string>();
    for (const task of visibleTasks) {
      if (task.status === 'in_progress' && task.exclusive_resource)
        result.set(task.exclusive_resource.trim().toLowerCase(), task.owner ?? task.subject);
    }
    for (const lock of efficiency.locks) result.set(lock.resource.trim().toLowerCase(), lock.holder_slot_id);
    return result;
  }, [visibleTasks, efficiency.locks]);
  const taskDisplay = useMemo(() => {
    const usageByTask = new Map(efficiency.usage?.by_task.map((summary) => [summary.task_id, summary]));
    return new Map(
      visibleTasks.map((task) => {
        const owner = task.owner;
        const latestTurn =
          usageByTask.get(task.id)?.latest_turn_by_slot?.find((turn) => turn.slot_id === owner) ??
          efficiency.usage?.recent_turns.find((turn) => turn.task_id === task.id && turn.slot_id === owner);
        return [
          task.id,
          getTaskDisplay(
            task,
            completedIds,
            owner ? teamRunView.slotWorkBySlot[owner] : undefined,
            owner ? memberStatuses.get(owner) : undefined,
            latestTurn,
            Boolean(task.exclusive_resource && resourceOwners.has(task.exclusive_resource.trim().toLowerCase()))
          ),
        ] as const;
      })
    );
  }, [resourceOwners, completedIds, efficiency.usage, visibleTasks, memberStatuses, teamRunView.slotWorkBySlot]);
  const selectedTask = visibleTasks.find((task) => task.id === selectedTaskId) ?? null;

  const columns = useMemo(() => {
    const grouped: Record<TaskBucket, ITeamTaskItem[]> = {
      blocked: [],
      ready: [],
      running: [],
      waiting: [],
      review: [],
      done: [],
    };
    for (const task of visibleTasks) {
      grouped[taskDisplay.get(task.id)?.bucket ?? 'ready'].push(task);
    }
    return grouped;
  }, [taskDisplay, visibleTasks]);

  const usageBySlot = useMemo(() => {
    const map = new Map<
      string,
      typeof efficiency.usage extends undefined ? never : NonNullable<typeof efficiency.usage>['by_member'][number]
    >();
    for (const item of efficiency.usage?.by_member ?? []) {
      map.set(item.slot_id, item);
    }
    return map;
  }, [efficiency.usage]);

  const totalTokens = efficiency.usage
    ? efficiency.usage.totals.input_tokens +
      efficiency.usage.totals.output_tokens +
      efficiency.usage.totals.cache_read_tokens
    : 0;
  const doneCount = columns.done.length;
  const progressPct = visibleTasks.length > 0 ? Math.round((doneCount / visibleTasks.length) * 100) : 0;
  const tokensPerTask = doneCount > 0 ? Math.round(totalTokens / doneCount) : 0;
  const workerCount = countRunningWorkers(assistants, memberStatuses);

  const leadUsage = leadAssistant ? usageBySlot.get(leadAssistant.slot_id) : undefined;
  const leadWakesEntries = Object.entries(leadUsage?.totals.wakes_by_source ?? {}).sort((a, b) => b[1] - a[1]);
  const totalLeadWakes = leadWakesEntries.reduce((sum, [, count]) => sum + count, 0);

  const handleTogglePause = async () => {
    try {
      const res = await efficiency.togglePause();
      Message.success(
        res.paused
          ? t('team.efficiency.pausedToast', { defaultValue: 'Team paused — no new tasks will dispatch.' })
          : t('team.efficiency.resumedToast', {
              defaultValue: `Team resumed (${res.dispatched_tasks} task(s) dispatched).`,
              count: res.dispatched_tasks,
            })
      );
    } catch (error) {
      Message.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleResetLead = () => {
    if (!leadAssistant) return;
    Modal.confirm({
      title: t('team.efficiency.resetLeadTitle', { defaultValue: 'Rotate Lead session (state.md handoff)?' }),
      content: t('team.efficiency.resetLeadDesc', {
        defaultValue:
          'Saves current board & recent context into state.md, archives the previous state, and starts a clean Lead context without affecting running workers.',
      }),
      onOk: async () => {
        try {
          await efficiency.handoffAgent(leadAssistant.slot_id, undefined, false);
          Message.success(t('team.efficiency.resetLeadOk', { defaultValue: 'Lead rotated cleanly via state.md.' }));
        } catch (error) {
          Message.error(error instanceof Error ? error.message : String(error));
        }
      },
    });
  };

  const handleSwitchLead = async (backend: string, model?: string, reason?: string) => {
    try {
      const res = await efficiency.switchLeadProvider(backend, model, reason, false);
      await onLeadSwitched();
      if (res.runtime_status === 'failed') {
        Message.error(t('team.work.runtimeFailed'));
      } else {
        Message.success(res.divider_message);
      }
    } catch (error) {
      Message.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleSleepWorker = async (worker: TeamAssistant) => {
    try {
      const result = await efficiency.sleepAgent(worker.slot_id);
      await onRunStateStale();
      if (!result.asleep) {
        Message.warning(
          t('team.efficiency.sleepUnavailable', { defaultValue: 'Worker was already asleep or unavailable.' })
        );
        return;
      }
      Message.info(
        t('team.efficiency.workerSlept', {
          defaultValue: `${worker.assistant_name} put to sleep (will auto-wake on next task).`,
          name: worker.assistant_name,
        })
      );
    } catch (error) {
      Message.error(error instanceof Error ? error.message : String(error));
    }
  };

  const columnDefs: Array<{ key: TaskBucket; label: string }> = [
    { key: 'blocked', label: t('team.efficiency.col.blocked', { defaultValue: 'Blocked' }) },
    { key: 'ready', label: t('team.efficiency.col.ready', { defaultValue: 'Ready' }) },
    { key: 'running', label: t('team.efficiency.col.running', { defaultValue: 'Running' }) },
    { key: 'waiting', label: t('team.efficiency.col.waiting', { defaultValue: 'Waiting' }) },
    { key: 'review', label: t('team.efficiency.col.review', { defaultValue: 'Review' }) },
    { key: 'done', label: t('team.efficiency.col.done', { defaultValue: 'Done' }) },
  ];

  const workers = assistants.filter((member) => member.role !== 'leader');
  const visibleWorkers = workers.filter(
    (worker) => !workerFilter || memberStatuses.get(worker.slot_id) === workerFilter
  );
  const renderMember = (assistant: TeamAssistant) => {
    const isLead = assistant.role === 'leader';
    const slotUsage = usageBySlot.get(assistant.slot_id);
    const ctxSize = slotUsage?.latest_context_size ?? 0;
    const ctxWin = slotUsage?.context_window ?? 200_000;
    const ctxPct = ctxWin > 0 ? Math.min(100, Math.round((ctxSize / ctxWin) * 100)) : 0;
    const activeTaskId = teamRunView.slotWorkBySlot[assistant.slot_id]?.active_task_id;
    const currentTask = activeTaskId ? rosterTasks.byId.get(activeTaskId) : undefined;
    const assignments = rosterTasks.byOwner.get(assistant.slot_id) ?? [];
    const tasks = currentTask ? [currentTask, ...assignments.filter((task) => task.id !== activeTaskId)] : assignments;
    const status = memberStatuses.get(assistant.slot_id) ?? 'unknown';
    const slot = teamRunView.slotWorkBySlot[assistant.slot_id];
    const since =
      status === 'idle' ? slot?.idle_since_ms : status === 'active' ? slot?.active_turn_started_at_ms : null;
    const isDormant = status === 'dormant';
    const canSleep = !isLead && status === 'idle' && !activeTaskId && !tasks.length;
    const modelLabel = [assistant.assistant_backend, assistant.model].filter(Boolean).join(' · ');
    return (
      <div
        key={assistant.slot_id}
        className={`min-w-0 rounded-8px border border-solid border-border-2 bg-bg-1 p-8px ${isDormant ? 'opacity-80' : ''}`}
        data-status={status}
      >
        <div className='flex items-center justify-between gap-4px'>
          {isLead ? (
            <div className='min-w-0'>
              <div className='text-11px text-t-secondary'>{t('team.create.teamLeader')}</div>
              <div className='font-600 text-13px text-t-primary break-words'>{assistant.assistant_name}</div>
            </div>
          ) : (
            <Tooltip content={assistant.assistant_name}>
              <Button type='text' size='mini' className='!px-0 min-w-0' onClick={() => setInspectWorker(assistant)}>
                <span className='font-600 text-13px text-t-primary truncate'>{assistant.assistant_name}</span>
              </Button>
            </Tooltip>
          )}
          <div className='flex items-center gap-4px'>
            <Tag size='small' color={memberStatusColor(status)}>
              {t(`team.efficiency.memberState.${status}`, { defaultValue: status })}
            </Tag>
            {canSleep ? (
              <Tooltip content={t('team.efficiency.sleepWorker', { defaultValue: 'Sleep idle worker' })}>
                <Button
                  type='text'
                  size='mini'
                  aria-label={t('team.efficiency.sleepWorker', { defaultValue: 'Sleep idle worker' })}
                  disabled={Boolean(efficiency.busyAction)}
                  loading={efficiency.busyAction === `sleep:${assistant.slot_id}`}
                  icon={<Sleep theme='outline' size='12' fill='currentColor' />}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleSleepWorker(assistant);
                  }}
                />
              </Tooltip>
            ) : null}
          </div>
        </div>
        <div className='mt-2px text-11px text-t-secondary break-words' title={modelLabel}>
          {modelLabel}
        </div>
        {status === 'quota' && slot?.quota_retry_at_ms ? (
          <div className='text-11px text-t-secondary'>
            {t('team.efficiency.nextRetry', {
              time: new Date(slot.quota_retry_at_ms).toLocaleString(),
            })}
          </div>
        ) : since ? (
          <div className='text-11px text-t-secondary'>
            {t('team.efficiency.stateMinutes', { minutes: Math.max(0, Math.floor((now - since) / 60_000)) })}
          </div>
        ) : null}
        {tasks.length > 0 && status === 'queued' && !activeTaskId ? (
          <div className='text-11px text-t-secondary'>{t('team.efficiency.waitingStart')}</div>
        ) : null}
        {tasks.map((task) => (
          <Button
            key={task.id}
            type='text'
            size='mini'
            className='!block !max-w-full !px-0 !h-auto !whitespace-normal text-start'
            onClick={() => selectTask(task)}
          >
            <span className='break-words text-11px text-t-secondary'>
              {task.id !== activeTaskId ? t('team.efficiency.taskState.assigned') + ' · ' : ''}
              {task.subject}
            </span>
          </Button>
        ))}
        <div className='mt-6px flex items-center gap-6px'>
          {slotUsage?.context_window ? (
            <Progress percent={ctxPct} size='mini' showText={false} className='flex-1' />
          ) : null}
          <span className='text-10px text-t-tertiary whitespace-nowrap'>
            {slotUsage?.latest_context_size != null ? `${formatTokenCount(ctxSize)} ctx` : '—'}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className={styles.layout}>
      <div className='flex min-w-0 min-h-0 flex-col gap-10px overflow-y-auto pr-4px'>
        {/* Top KPI Header */}
        <div className='rounded-10px border border-solid border-border-2 bg-bg-1 p-12px shadow-sm'>
          <div className='flex flex-wrap items-center justify-between gap-12px'>
            <div className='flex items-center gap-10px min-w-0'>
              <span className='font-600 text-15px text-t-primary truncate'>{team.name}</span>
              {efficiency.settings.paused ? (
                <Tag color='orangered' size='small'>
                  {t('team.efficiency.pausedBadge', { defaultValue: 'Paused' })}
                </Tag>
              ) : null}
              {efficiency.settings.lead_only_chat ? (
                <Tag color='arcoblue' size='small'>
                  {t('team.efficiency.leadOnlyBadge', { defaultValue: 'Lead-only chat' })}
                </Tag>
              ) : null}
            </div>
            <div className='flex items-center gap-10px'>
              <div className='w-150px'>
                <Progress percent={progressPct} size='small' showText={false} />
                <div className='text-11px text-t-secondary mt-2px'>
                  {doneCount}/{visibleTasks.length} {t('team.efficiency.tasksDone', { defaultValue: 'tasks done' })}
                </div>
              </div>
              <Tooltip content={t('team.efficiency.resetLeadTooltip', { defaultValue: 'Reset Lead via state.md' })}>
                <Button
                  size='mini'
                  icon={<Refresh theme='outline' size='13' fill='currentColor' style={{ marginInlineEnd: 4 }} />}
                  loading={efficiency.busyAction === `handoff:${leadAssistant?.slot_id ?? ''}`}
                  onClick={handleResetLead}
                >
                  {t('team.efficiency.resetLead', { defaultValue: 'Reset Lead' })}
                </Button>
              </Tooltip>
              <Button
                size='mini'
                icon={<SettingTwo theme='outline' size='13' fill='currentColor' style={{ marginInlineEnd: 4 }} />}
                onClick={onOpenSettings}
              >
                {t('team.efficiency.settingsBtn', { defaultValue: 'Settings' })}
              </Button>
            </div>
          </div>

          <div className='flex flex-wrap gap-8px mt-8px' aria-live='polite'>
            {(['approval', 'quota', 'blocked', 'failed', 'active', 'idle'] as const).map((status) => {
              const count = workers.filter((a) => memberStatuses.get(a.slot_id) === status).length;
              return count || workerFilter === status ? (
                <Button
                  key={status}
                  size='mini'
                  type={workerFilter === status ? 'primary' : 'secondary'}
                  aria-pressed={workerFilter === status}
                  onClick={() => setWorkerFilter((current) => (current === status ? null : status))}
                >
                  {t(`team.efficiency.memberState.${status}`)} &middot; {count}
                </Button>
              ) : null;
            })}
          </div>
          {(['user', 'lead'] as const).map((owner) => {
            const items = visibleTasks.filter((task) => {
              const state = taskDisplay.get(task.id)?.state;
              if (owner === 'user') return state === 'approval';
              return (
                state === 'failed' ||
                state === 'quota' ||
                (state === 'assigned' &&
                  task.status === 'in_progress' &&
                  task.owner &&
                  memberStatuses.get(task.owner) === 'idle' &&
                  now - task.updated_at >= 60_000)
              );
            });
            return items.length ? (
              <div key={owner} className='mt-6px flex flex-wrap items-center gap-6px'>
                <span className='font-600 text-12px'>
                  {t(owner === 'user' ? 'team.efficiency.needsYou' : 'team.efficiency.withLead')}
                </span>
                {items.map((task) => (
                  <Button key={task.id} size='mini' onClick={() => selectTask(task)}>
                    {task.subject}
                  </Button>
                ))}
              </div>
            ) : null;
          })}
          <details className='mt-8px' onToggle={(event) => efficiency.setUsageVisible(event.currentTarget.open)}>
            <summary className='cursor-pointer text-12px text-t-secondary'>{t('team.efficiency.metrics')}</summary>
            <div className='mt-10px flex flex-wrap items-start gap-20px pt-8px border-t border-solid border-border-2'>
              <div>
                <div className='font-600 text-15px text-t-primary'>
                  {efficiency.usage ? formatTokenCount(totalTokens) : '...'}
                </div>
                <div className='text-11px text-t-tertiary'>
                  {t('team.efficiency.kpi.tokensWithCache', { defaultValue: 'Team tokens incl. cache reads' })}
                </div>
              </div>
              <div>
                <div className='font-600 text-15px text-t-primary'>
                  {efficiency.usage && doneCount > 0 ? formatTokenCount(tokensPerTask) : '—'}
                </div>
                <div className='text-11px text-t-tertiary'>
                  {t('team.efficiency.kpi.teamAverage', { defaultValue: 'team average per completed task shown' })}
                </div>
              </div>
              <div>
                <div className='font-600 text-15px text-t-primary'>{efficiency.usage ? totalLeadWakes : '—'}</div>
                <div className='text-11px text-t-tertiary'>
                  {t('team.efficiency.kpi.leadWakes', { defaultValue: 'Lead wake-ups' })}
                </div>
                {leadWakesEntries.length > 0 ? (
                  <div className='mt-2px flex flex-wrap gap-4px'>
                    {leadWakesEntries.slice(0, 3).map(([src, cnt]) => (
                      <Tag key={src} size='small'>
                        {t(`team.efficiency.wakeSource.${src}`, { defaultValue: src.replaceAll('_', ' ') })} · {cnt}
                      </Tag>
                    ))}
                    {leadWakesEntries.length > 3 ? (
                      <Tooltip
                        content={leadWakesEntries.map(([source, count]) => (
                          <div key={source}>
                            {t(`team.efficiency.wakeSource.${source}`, { defaultValue: source.replaceAll('_', ' ') })} ·{' '}
                            {count}
                          </div>
                        ))}
                      >
                        <Button size='mini' type='text'>
                          {t('team.efficiency.allWakes', { defaultValue: 'All reasons' })}
                        </Button>
                      </Tooltip>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div>
                <div className='font-600 text-15px text-t-primary'>
                  {workerCount.unknown === workerCount.total && workerCount.total > 0 ? '—' : workerCount.active}/
                  {workerCount.total}
                </div>
                <div className='text-11px text-t-tertiary'>
                  {t('team.efficiency.kpi.workersRunning', { defaultValue: 'workers running' })}
                  {workerCount.unknown > 0
                    ? ` · ${t('team.efficiency.unknownWorkers', { count: workerCount.unknown, defaultValue: '{{count}} unknown' })}`
                    : null}
                </div>
              </div>
            </div>
            {efficiency.usage?.scheduling ? (
              <div className='mt-6px text-12px text-t-secondary'>
                {t('team.efficiency.dispatchMetrics', {
                  started: efficiency.usage.scheduling.started,
                  total: efficiency.usage.scheduling.assignments,
                  seconds: efficiency.usage.scheduling.started
                    ? Math.round(
                        efficiency.usage.scheduling.total_start_delay_ms / efficiency.usage.scheduling.started / 1000
                      )
                    : '-',
                  limits: efficiency.usage.scheduling.quota_incidents,
                })}
              </div>
            ) : null}
          </details>
        </div>

        <section className={styles.roster} aria-label={t('team.create.step.subAgents')}>
          {leadAssistant && <div className={styles.leadNode}>{renderMember(leadAssistant)}</div>}
          {visibleWorkers.length > 0 && (
            <ul className={styles.workerNodes} aria-label={t('team.create.step.subAgents')}>
              {visibleWorkers.map((worker) => (
                <li key={worker.slot_id}>{renderMember(worker)}</li>
              ))}
            </ul>
          )}
        </section>

        {/* Resource Locks Strip */}
        {efficiency.locks.length > 0 ? (
          <div className='flex flex-wrap items-center gap-8px text-12px'>
            <span className='text-t-tertiary font-500'>
              {t('team.efficiency.locksLabel', { defaultValue: 'Shared locks:' })}
            </span>
            {efficiency.locks.map((lock) => {
              const holder =
                assistants.find((a) => a.slot_id === lock.holder_slot_id)?.assistant_name ?? lock.holder_slot_id;
              return (
                <Tag
                  key={lock.resource}
                  color='orangered'
                  icon={<Lock theme='outline' size='12' fill='currentColor' />}
                >
                  {lock.resource} · {holder}
                </Tag>
              );
            })}
          </div>
        ) : null}

        {/* Toolbar */}
        <div className='flex flex-wrap items-center gap-8px'>
          <Button
            type={efficiency.settings.paused ? 'primary' : 'secondary'}
            status={efficiency.settings.paused ? 'success' : 'warning'}
            size='small'
            loading={efficiency.busyAction === 'pause'}
            disabled={!efficiency.settingsAvailable}
            icon={
              efficiency.settings.paused ? (
                <Play theme='outline' size='14' fill='currentColor' />
              ) : (
                <PauseOne theme='outline' size='14' fill='currentColor' />
              )
            }
            onClick={() => void handleTogglePause()}
          >
            {efficiency.settings.paused
              ? t('team.efficiency.resumeTeam', { defaultValue: 'Resume team' })
              : t('team.efficiency.pauseTeam', { defaultValue: 'Pause team' })}
          </Button>
          <span className='text-12px text-t-tertiary'>
            {!efficiency.settingsAvailable
              ? t('team.efficiency.unknownDispatch')
              : efficiency.settings.paused
                ? t('team.efficiency.pauseHint', { defaultValue: 'No new tasks will start until resumed.' })
                : efficiency.settings.auto_dispatch
                  ? t('team.efficiency.runningHint', { maxWorkers: efficiency.settings.max_workers })
                  : t('team.efficiency.dispatchOff', { defaultValue: 'Auto-dispatch off' })}
          </span>
          <div className='flex-1' />
          <div className='flex gap-4px'>
            {(['board', 'graph', 'activity'] as const).map((view) => (
              <Button
                key={view}
                size='small'
                aria-pressed={subView === view}
                type={subView === view ? 'primary' : 'secondary'}
                onClick={() => setSubView(view)}
              >
                {t(`team.efficiency.subview.${view}`)}
              </Button>
            ))}
          </div>
        </div>

        {/* Main Content: Board / Graph / Activity */}
        {subView === 'activity' ? (
          <div className='min-h-420px flex-1 rounded-10px border border-solid border-border-2 bg-bg-1 overflow-hidden'>
            <TeamActivityView team={team} />
          </div>
        ) : subView === 'graph' ? (
          <DagGraphView tasks={visibleTasks} onSelect={selectTask} taskDisplay={taskDisplay} />
        ) : (
          <div className='grid grid-cols-[repeat(auto-fit,minmax(175px,1fr))] gap-8px items-start'>
            {columnDefs.map((col) => {
              const items = columns[col.key];
              return (
                <div key={col.key} className='rounded-10px bg-fill-2 p-8px min-h-180px'>
                  <div className='mb-8px flex items-center justify-between px-4px text-11px font-600 uppercase tracking-wider text-t-secondary'>
                    {col.key === 'done' ? (
                      <Button
                        type='text'
                        size='mini'
                        aria-expanded={showDone}
                        onClick={() => setShowDone((open) => !open)}
                      >
                        {col.label}
                      </Button>
                    ) : (
                      <span>{col.label}</span>
                    )}
                    <span>{items.length}</span>
                  </div>
                  <div className='flex flex-col gap-6px'>
                    {(col.key === 'done' && !showDone ? [] : items).map((task) => {
                      const ownerName = task.owner
                        ? (assistants.find((a) => a.slot_id === task.owner)?.assistant_name ?? task.owner)
                        : undefined;
                      return (
                        <Button
                          key={task.id}
                          type='secondary'
                          onClick={() => selectTask(task)}
                          className='!block !h-auto !whitespace-normal !text-start !rounded-8px !border-border-2 !bg-bg-1 !p-8px'
                        >
                          <span className='block font-600 text-12px text-t-primary leading-snug break-words'>
                            <span className='text-t-secondary font-400 mr-4px' title={task.id}>
                              #{shortTaskId(task.id, taskIds)}
                            </span>
                            {task.subject}
                          </span>
                          <span className='mt-4px flex flex-wrap gap-4px'>
                            {taskDisplay.get(task.id)?.state ? (
                              <Tag size='small' color='orange'>
                                {t(`team.efficiency.taskState.${taskDisplay.get(task.id)?.state}`)}
                              </Tag>
                            ) : null}
                            {task.kind ? (
                              <Tag size='small' color='arcoblue'>
                                {task.kind}
                              </Tag>
                            ) : null}
                            {task.task_class ? <Tag size='small'>{task.task_class}</Tag> : null}
                            {task.exclusive_resource ? (
                              <Tag size='small' color='orangered'>
                                {task.exclusive_resource}
                              </Tag>
                            ) : null}
                          </span>
                          {taskDisplay.get(task.id)?.state === 'resource' && task.exclusive_resource ? (
                            <span className='block mt-4px text-11px text-t-secondary'>
                              {t('team.efficiency.heldBy', {
                                owner:
                                  assistants.find(
                                    (a) =>
                                      a.slot_id === resourceOwners.get(task.exclusive_resource!.trim().toLowerCase())
                                  )?.assistant_name ?? resourceOwners.get(task.exclusive_resource.trim().toLowerCase()),
                              })}
                            </span>
                          ) : null}
                          {ownerName ? (
                            <span className='block mt-4px text-11px text-t-secondary truncate'>{ownerName}</span>
                          ) : null}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Docked Lead Chat Panel */}
      <aside className='flex min-h-0 min-w-0 flex-col rounded-10px border border-solid border-border-2 bg-bg-1 overflow-hidden'>
        <div className='flex flex-col gap-4px border-b border-solid border-border-2 px-12px py-8px'>
          <div className='flex items-center justify-between gap-8px'>
            <span className='font-600 text-13px text-t-primary'>
              {leadAssistant?.assistant_name ?? t('team.efficiency.leadLabel', { defaultValue: 'Lead' })}
              {leadAssistant ? (
                <span className='ml-6px text-11px font-normal text-t-secondary'>
                  {t(`team.efficiency.memberState.${memberStatuses.get(leadAssistant.slot_id) ?? 'unknown'}`)}
                </span>
              ) : null}
            </span>
            <Select
              size='mini'
              style={{ width: 120 }}
              loading={efficiency.busyAction === 'switch-lead'}
              value={leadAssistant?.assistant_backend ?? 'claude'}
              onChange={(backend: string) => void handleSwitchLead(backend, undefined, 'user_dropdown')}
            >
              {LEAD_PROVIDER_OPTIONS.map((opt) => (
                <Select.Option key={opt.value} value={opt.value}>
                  {opt.label}
                </Select.Option>
              ))}
            </Select>
          </div>
          <div className='flex items-center justify-between gap-6px text-11px text-t-tertiary'>
            <span>
              {t('team.efficiency.leadChatHint', {
                defaultValue: 'Type /handoff, /pause, /resume, /status, or /lead <provider>',
              })}
            </span>
            <Button
              type='text'
              size='mini'
              onClick={async () => {
                const usage = await efficiency.loadUsage().catch(() => efficiency.usage);
                Modal.info({
                  title: t('team.efficiency.statusTitle', { defaultValue: 'Team Status (0 tokens)' }),
                  content: (
                    <pre className='m-0 whitespace-pre-wrap text-12px font-mono'>
                      {formatTeamStatusSummary({
                        t,
                        assistants,
                        statuses: memberStatuses,
                        runningTasks: columns.running.length,
                        tasks: visibleTasks,
                        usage,
                        settings: efficiency.settings,
                      })}
                    </pre>
                  ),
                });
              }}
            >
              /status
            </Button>
          </div>
        </div>

        {/* Phase 7.5: Plan-limit warning banner */}
        {efficiency.planLimitWarning ? (
          <div className='p-8px pb-0'>
            <Alert
              type='warning'
              content={
                <div className='flex flex-col gap-6px text-12px'>
                  <span>
                    {t('team.efficiency.limitBanner', {
                      defaultValue: `${efficiency.planLimitWarning.provider} usage limit at ${efficiency.planLimitWarning.usedPercent}%.`,
                      provider: efficiency.planLimitWarning.provider,
                      percent: efficiency.planLimitWarning.usedPercent,
                    })}
                  </span>
                  <div className='flex items-center gap-6px'>
                    <Button
                      type='primary'
                      size='mini'
                      onClick={() =>
                        void handleSwitchLead(
                          efficiency.planLimitWarning!.suggestedBackend,
                          efficiency.planLimitWarning!.suggestedModel,
                          'plan_limit_banner'
                        )
                      }
                    >
                      {t('team.efficiency.switchLeadTo', {
                        defaultValue: `Switch Lead to ${efficiency.planLimitWarning.suggestedBackend}`,
                        backend: efficiency.planLimitWarning.suggestedBackend,
                      })}
                    </Button>
                    <Button size='mini' onClick={efficiency.dismissPlanLimitWarning}>
                      {t('team.efficiency.notNow', { defaultValue: 'Not now' })}
                    </Button>
                  </div>
                </div>
              }
            />
          </div>
        ) : null}

        <div className='min-h-0 min-w-0 flex flex-1 flex-col overflow-hidden'>
          {leadConversation && leadAssistant ? (
            <TeamChatView
              conversation={leadConversation}
              team_id={team.id}
              slot_id={leadAssistant.slot_id}
              assistant_name={leadAssistant.assistant_name}
              assistant_backend={leadAssistant.assistant_backend}
              agent_icon={leadAssistant.icon}
              isLeader
              teamRunView={teamRunView}
              onTeamRunAck={onTeamRunAck}
              onTeamSlotPaused={onTeamSlotPaused}
              onRunStateStale={onRunStateStale}
            />
          ) : leadConversationLoading ? (
            <div className='flex h-full items-center justify-center'>
              <Spin />
            </div>
          ) : (
            <div className='flex flex-col gap-8px items-center justify-center h-full p-12px text-t-secondary'>
              {leadConversationError
                ? t('team.efficiency.chatLoadFailed', { defaultValue: 'Could not load the Lead conversation.' })
                : t('team.efficiency.chatUnavailable', { defaultValue: 'Lead conversation unavailable.' })}
              {leadAssistant ? <Button onClick={onRetryLeadConversation}>{t('common.retry')}</Button> : null}
            </div>
          )}
        </div>
      </aside>

      <TeamTaskDetailDrawer
        team_id={team.id}
        task={selectedTask}
        assistants={assistants}
        taskId={selectedTaskId}
        executionState={selectedTask ? taskDisplay.get(selectedTask.id)?.state : undefined}
        onClose={() => setSelectedTaskId(null)}
        onAskLead={onPrefillLeadChat}
      />

      <WorkerReadOnlyDrawer team_id={team.id} worker={inspectWorker} onClose={() => setInspectWorker(null)} />
    </div>
  );
};

export default TeamEfficiencyBoard;
