/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  Alert,
  Button,
  Drawer,
  Message,
  Modal,
  Progress,
  Radio,
  Select,
  Spin,
  Tag,
  Tooltip,
} from '@arco-design/web-react';
import { Lock, PauseOne, Play, Refresh, SettingTwo, Sleep } from '@icon-park/react';
import React, { useMemo, useState } from 'react';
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
import type { useTeamEfficiency } from './useTeamEfficiency';

type BoardSubView = 'board' | 'graph' | 'activity';

type Props = {
  team: TTeam;
  assistants: TeamAssistant[];
  colorOf: (slotId: string) => string;
  efficiency: ReturnType<typeof useTeamEfficiency>;
  leadAssistant?: TeamAssistant;
  leadConversation?: TChatConversation | null;
  teamRunView: TeamRunViewState;
  onTeamRunAck: (ack: ITeamRunAck) => void;
  onTeamSlotPaused: (slot_id: string) => void;
  onRunStateStale: () => Promise<TeamRunReconcileResult>;
  onOpenSettings: () => void;
  onLeadSwitched: () => Promise<void>;
  onPrefillLeadChat: (text: string) => void;
};

type TaskBucket = 'blocked' | 'ready' | 'running' | 'review' | 'done';

function classifyTaskBucket(task: ITeamTaskItem, completedIds: Set<string>): TaskBucket {
  if (task.status === 'completed') return 'done';
  if (task.kind === 'review' && task.status !== 'deleted') return 'review';
  if (task.status === 'in_progress') return 'running';
  const hasOpenBlocker = task.blocked_by.some((dep) => !completedIds.has(dep));
  if (hasOpenBlocker) return 'blocked';
  return 'ready';
}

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
        <div className='h-[calc(100vh-110px)]'>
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
}> = ({ tasks, onSelect }) => {
  const activeTasks = useMemo(() => tasks.filter((item) => item.status !== 'deleted'), [tasks]);
  const completedIds = useMemo(
    () => new Set(activeTasks.filter((item) => item.status === 'completed').map((item) => item.id)),
    [activeTasks]
  );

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
          const bucket = classifyTaskBucket(task, completedIds);
          const stroke =
            bucket === 'done'
              ? 'rgb(var(--success-6))'
              : bucket === 'running'
                ? 'rgb(var(--primary-6))'
                : bucket === 'review'
                  ? 'rgb(var(--warning-6))'
                  : 'var(--color-border-3)';
          return (
            <g
              key={task.id}
              transform={`translate(${pt.x}, ${pt.y})`}
              className='cursor-pointer'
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
  colorOf,
  efficiency,
  leadAssistant,
  leadConversation,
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
  const [selectedTask, setSelectedTask] = useState<ITeamTaskItem | null>(null);
  const [inspectWorker, setInspectWorker] = useState<TeamAssistant | null>(null);

  const visibleTasks = useMemo(() => efficiency.tasks.filter((task) => task.status !== 'deleted'), [efficiency.tasks]);
  const completedIds = useMemo(
    () => new Set(visibleTasks.filter((task) => task.status === 'completed').map((task) => task.id)),
    [visibleTasks]
  );

  const columns = useMemo(() => {
    const grouped: Record<TaskBucket, ITeamTaskItem[]> = {
      blocked: [],
      ready: [],
      running: [],
      review: [],
      done: [],
    };
    for (const task of visibleTasks) {
      grouped[classifyTaskBucket(task, completedIds)].push(task);
    }
    return grouped;
  }, [completedIds, visibleTasks]);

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
  const activeAgentCount = assistants.filter((a) => a.status === 'active').length;

  const leadUsage = leadAssistant ? usageBySlot.get(leadAssistant.slot_id) : undefined;
  const leadWakesEntries = Object.entries(leadUsage?.totals.wakes_by_source ?? {});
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
      Message.success(res.divider_message);
    } catch (error) {
      Message.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleSleepWorker = async (worker: TeamAssistant) => {
    try {
      await efficiency.sleepAgent(worker.slot_id);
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
    { key: 'review', label: t('team.efficiency.col.review', { defaultValue: 'Review' }) },
    { key: 'done', label: t('team.efficiency.col.done', { defaultValue: 'Done' }) },
  ];

  return (
    <div className='grid h-full w-full grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-12px p-12px overflow-hidden bg-bg-2'>
      <div className='flex min-w-0 flex-col gap-10px overflow-y-auto pr-4px'>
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
                  icon={<Refresh theme='outline' size='13' fill='currentColor' />}
                  loading={efficiency.busyAction === `handoff:${leadAssistant?.slot_id ?? ''}`}
                  onClick={handleResetLead}
                >
                  {t('team.efficiency.resetLead', { defaultValue: 'Reset Lead' })}
                </Button>
              </Tooltip>
              <Button
                size='mini'
                icon={<SettingTwo theme='outline' size='13' fill='currentColor' />}
                onClick={onOpenSettings}
              >
                {t('team.efficiency.settingsBtn', { defaultValue: 'Settings' })}
              </Button>
            </div>
          </div>

          <div className='mt-10px flex flex-wrap items-start gap-20px pt-8px border-t border-solid border-border-2'>
            <div>
              <div className='font-600 text-15px text-t-primary'>{formatTokenCount(totalTokens)}</div>
              <div className='text-11px text-t-tertiary'>
                {t('team.efficiency.kpi.tokensToday', { defaultValue: 'tokens used' })}
              </div>
            </div>
            <div>
              <div className='font-600 text-15px text-t-primary'>
                {doneCount > 0 ? formatTokenCount(tokensPerTask) : '—'}
              </div>
              <div className='text-11px text-t-tertiary'>
                {t('team.efficiency.kpi.perTask', { defaultValue: 'per finished task' })}
              </div>
            </div>
            <div>
              <div className='font-600 text-15px text-t-primary'>{totalLeadWakes}</div>
              <div className='text-11px text-t-tertiary'>
                {t('team.efficiency.kpi.leadWakes', { defaultValue: 'Lead wake-ups' })}
              </div>
              {leadWakesEntries.length > 0 ? (
                <div className='mt-2px flex flex-wrap gap-4px'>
                  {leadWakesEntries.slice(0, 4).map(([src, cnt]) => (
                    <Tag key={src} size='small'>
                      {src}: {cnt}
                    </Tag>
                  ))}
                </div>
              ) : null}
            </div>
            <div>
              <div className='font-600 text-15px text-t-primary'>
                {activeAgentCount}/{assistants.length}
              </div>
              <div className='text-11px text-t-tertiary'>
                {t('team.efficiency.kpi.agentsRunning', { defaultValue: 'agents running' })}
              </div>
            </div>
          </div>
        </div>

        {/* Live Slots Bar */}
        <div className='grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-8px'>
          {assistants.map((assistant) => {
            const isLead = assistant.role === 'leader';
            const slotUsage = usageBySlot.get(assistant.slot_id);
            const ctxSize = slotUsage?.latest_context_size ?? 0;
            const ctxWin = slotUsage?.context_window ?? 200_000;
            const ctxPct = ctxWin > 0 ? Math.min(100, Math.round((ctxSize / ctxWin) * 100)) : 0;
            const activeTask = visibleTasks.find(
              (item) => item.status === 'in_progress' && item.owner === assistant.slot_id
            );
            const isDormant = assistant.status === 'dormant';
            return (
              <div
                key={assistant.slot_id}
                onClick={() => {
                  if (!isLead) setInspectWorker(assistant);
                }}
                className={`rounded-8px border border-solid border-border-2 bg-bg-1 p-8px ${
                  !isLead ? 'cursor-pointer hover:border-[color:rgb(var(--primary-6))]' : ''
                } ${isDormant ? 'opacity-65' : ''}`}
                style={{ borderLeftWidth: 4, borderLeftColor: colorOf(assistant.slot_id) }}
              >
                <div className='flex items-center justify-between gap-4px'>
                  <span className='font-600 text-13px text-t-primary truncate'>{assistant.assistant_name}</span>
                  <div className='flex items-center gap-4px'>
                    <Tag size='small' color={assistant.status === 'active' ? 'green' : 'gray'}>
                      {assistant.status}
                    </Tag>
                    {!isLead && assistant.status !== 'active' && !isDormant ? (
                      <Tooltip content={t('team.efficiency.sleepWorker', { defaultValue: 'Sleep idle worker' })}>
                        <Button
                          type='text'
                          size='mini'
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
                <div className='mt-2px text-11px text-t-secondary truncate'>
                  {assistant.assistant_backend}
                  {assistant.model ? ` · ${assistant.model}` : ''}
                </div>
                <div className='mt-2px text-11px text-t-tertiary truncate'>
                  {activeTask ? activeTask.subject : isLead ? 'Coordinating' : isDormant ? 'Asleep' : 'Idle'}
                </div>
                <div className='mt-6px flex items-center gap-6px'>
                  <Progress percent={ctxPct} size='mini' showText={false} className='flex-1' />
                  <span className='text-10px text-t-tertiary whitespace-nowrap'>
                    {ctxSize > 0 ? `${formatTokenCount(ctxSize)} ctx` : '0 ctx'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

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
            {efficiency.settings.paused
              ? t('team.efficiency.pauseHint', { defaultValue: 'No new tasks will start until resumed.' })
              : t('team.efficiency.runningHint', {
                  defaultValue: `Auto-dispatch active · max ${efficiency.settings.max_workers} worker(s)`,
                  maxWorkers: efficiency.settings.max_workers,
                })}
          </span>
          <div className='flex-1' />
          <Radio.Group type='button' size='small' value={subView} onChange={(val: BoardSubView) => setSubView(val)}>
            <Radio value='board'>{t('team.efficiency.subview.board', { defaultValue: 'Board' })}</Radio>
            <Radio value='graph'>{t('team.efficiency.subview.graph', { defaultValue: 'Graph' })}</Radio>
            <Radio value='activity'>{t('team.efficiency.subview.activity', { defaultValue: 'Activity' })}</Radio>
          </Radio.Group>
        </div>

        {/* Main Content: Board / Graph / Activity */}
        {subView === 'activity' ? (
          <div className='min-h-420px flex-1 rounded-10px border border-solid border-border-2 bg-bg-1 overflow-hidden'>
            <TeamActivityView team={team} />
          </div>
        ) : subView === 'graph' ? (
          <DagGraphView tasks={visibleTasks} onSelect={setSelectedTask} />
        ) : (
          <div className='grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-8px items-start'>
            {columnDefs.map((col) => {
              const items = columns[col.key];
              return (
                <div key={col.key} className='rounded-10px bg-fill-2 p-8px min-h-180px'>
                  <div className='mb-8px flex items-center justify-between px-4px text-11px font-600 uppercase tracking-wider text-t-tertiary'>
                    <span>{col.label}</span>
                    <span>{items.length}</span>
                  </div>
                  <div className='flex flex-col gap-6px'>
                    {items.map((task) => {
                      const ownerName = task.owner
                        ? (assistants.find((a) => a.slot_id === task.owner)?.assistant_name ?? task.owner)
                        : undefined;
                      return (
                        <div
                          key={task.id}
                          onClick={() => setSelectedTask(task)}
                          className='cursor-pointer rounded-8px border border-solid border-border-2 bg-bg-1 p-8px shadow-sm transition-colors hover:border-[color:rgb(var(--primary-6))]'
                          style={{
                            borderLeftWidth: 4,
                            borderLeftColor: task.owner ? colorOf(task.owner) : 'var(--color-border-3)',
                          }}
                        >
                          <div className='font-600 text-12px text-t-primary leading-snug'>
                            <span className='text-t-tertiary font-400 mr-4px'>#{task.id.slice(0, 6)}</span>
                            {task.subject}
                          </div>
                          <div className='mt-4px flex flex-wrap gap-4px'>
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
                          </div>
                          {ownerName ? (
                            <div className='mt-4px text-11px text-t-secondary truncate'>{ownerName}</div>
                          ) : null}
                        </div>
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
      <aside className='flex h-full min-h-360px flex-col rounded-10px border border-solid border-border-2 bg-bg-1 overflow-hidden'>
        <div className='flex flex-col gap-4px border-b border-solid border-border-2 px-12px py-8px'>
          <div className='flex items-center justify-between gap-8px'>
            <span className='font-600 text-13px text-t-primary'>
              {leadAssistant?.assistant_name ?? t('team.efficiency.leadLabel', { defaultValue: 'Lead' })}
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
              onClick={() =>
                Modal.info({
                  title: t('team.efficiency.statusTitle', { defaultValue: 'Team Status (0 tokens)' }),
                  content: (
                    <pre className='m-0 whitespace-pre-wrap text-12px font-mono'>
                      {formatTeamStatusSummary({
                        assistants,
                        tasks: visibleTasks,
                        usage: efficiency.usage,
                        settings: efficiency.settings,
                      })}
                    </pre>
                  ),
                })
              }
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

        <div className='min-h-0 flex-1 overflow-hidden'>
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
          ) : (
            <div className='flex h-full items-center justify-center'>
              <Spin />
            </div>
          )}
        </div>
      </aside>

      <TeamTaskDetailDrawer
        team_id={team.id}
        task={selectedTask}
        assistants={assistants}
        onClose={() => setSelectedTask(null)}
        onAskLead={onPrefillLeadChat}
      />

      <WorkerReadOnlyDrawer team_id={team.id} worker={inspectWorker} onClose={() => setInspectWorker(null)} />
    </div>
  );
};

export default TeamEfficiencyBoard;
