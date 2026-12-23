/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Message, Modal, Radio } from '@arco-design/web-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ITeamRunAck, ITeamTaskItem, TeamAssistant, TTeam } from '@/common/types/team/teamTypes';
import type { TChatConversation } from '@/common/config/storage';
import { useToolActivity } from './board/performance/useToolActivity';
import { checkAction } from './board/performance/toolActivity';
import PerformanceView from './board/performance/PerformanceView';
import TeamActivityView from '../activity/TeamActivityView';
import { TeamLiveView, useWorkerActivity } from './TeamLiveView';
import type { TeamRunReconcileResult, TeamRunViewState } from '../hooks/useTeamRunView';
import LeadChatPanel from './board/LeadChatPanel';
import TaskBoardColumns, { type CardState } from './board/TaskBoardColumns';
import TeamAgentStrip from './board/TeamAgentStrip';
import TeamStatusBar from './board/TeamStatusBar';
import WorkerReadOnlyDrawer from './board/WorkerReadOnlyDrawer';
import TaskGraphView from './graph/TaskGraphView';
import TeamTaskDetailDrawer from './TeamTaskDetailDrawer';
import { formatTeamStatusSummary } from './teamSlashCommands';
import {
  countRunningWorkers,
  workerActivityStatus,
  withWorkerActivity,
  getTaskDisplay,
  getTaskTone,
  isStalledTask,
  needsLeadAttention,
  shortTaskId,
  type TaskBucket,
  type TaskSummary,
  type TeamMemberDisplayStatus,
} from './teamBoardState';
import '@renderer/styles/team-status.css';
import styles from './TeamEfficiencyBoard.module.css';
import type { useTeamEfficiency } from './useTeamEfficiency';

type BoardSubView = 'board' | 'graph' | 'performance' | 'activity';

const SUB_VIEWS: BoardSubView[] = ['board', 'graph', 'performance', 'activity'];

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
  /** Team warm-up is running: adding members is disabled until it settles. */
  warmingUp?: boolean;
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
  memberStatuses: runtimeStatuses,
  teamRunView,
  onTeamRunAck,
  onTeamSlotPaused,
  onRunStateStale,
  onOpenSettings,
  onLeadSwitched,
  onPrefillLeadChat,
  warmingUp = false,
}) => {
  const { t } = useTranslation();
  const [subView, setSubView] = useState<BoardSubView>('board');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const selectTask = useCallback((task: ITeamTaskItem) => setSelectedTaskId(task.id), []);
  const setUsageVisible = efficiency.setUsageVisible;
  useEffect(() => () => setUsageVisible(false), [setUsageVisible]);
  const [inspectWorker, setInspectWorker] = useState<TeamAssistant | null>(null);
  const [detailSlot, setDetailSlot] = useState<string>();
  const detailMember = assistants.find((member) => member.slot_id === detailSlot);
  const activity = useWorkerActivity(team.id, efficiency.loadUsage);
  const snapshot = activity.failed ? undefined : activity.snapshot;
  const memberStatuses = useMemo(
    () =>
      new Map(
        assistants.map(({ slot_id }) => [
          slot_id,
          workerActivityStatus(runtimeStatuses.get(slot_id) ?? 'unknown', snapshot?.data?.[slot_id]),
        ])
      ),
    [assistants, runtimeStatuses, snapshot]
  );

  const workerTools = useToolActivity({
    members: assistants,
    slots: teamRunView.slotWorkBySlot,
    statuses: memberStatuses,
    snapshot,
  });
  const visibleTasks = useMemo(() => efficiency.tasks.filter((task) => task.status !== 'deleted'), [efficiency.tasks]);
  const taskIds = useMemo(() => visibleTasks.map((task) => task.id), [visibleTasks]);
  const shortIds = useMemo(() => new Map(taskIds.map((id) => [id, shortTaskId(id, taskIds)])), [taskIds]);
  const shortId = useCallback((id: string) => shortIds.get(id) ?? shortTaskId(id, taskIds), [shortIds, taskIds]);
  const openTasks = useMemo(() => {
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
          withWorkerActivity(
            getTaskDisplay(
              task,
              completedIds,
              owner ? teamRunView.slotWorkBySlot[owner] : undefined,
              owner ? runtimeStatuses.get(owner) : undefined,
              latestTurn,
              Boolean(task.exclusive_resource && resourceOwners.has(task.exclusive_resource.trim().toLowerCase()))
            ),
            task,
            owner ? snapshot?.data?.[owner] : undefined,
            owner ? teamRunView.slotWorkBySlot[owner] : undefined,
            !!owner && openTasks.byOwner.get(owner)?.length === 1,
            snapshot?.time ?? 0,
            efficiency.locks.some((lock) => lock.holder_slot_id === owner)
          ),
        ] as const;
      })
    );
  }, [
    resourceOwners,
    completedIds,
    efficiency.usage,
    visibleTasks,
    runtimeStatuses,
    teamRunView.slotWorkBySlot,
    snapshot,
    openTasks,
    efficiency.locks,
  ]);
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

  const usageBySlot = useMemo(
    () => new Map((efficiency.usage?.by_member ?? []).map((member) => [member.slot_id, member] as const)),
    [efficiency.usage]
  );

  const ownerStatus = useCallback(
    (task: ITeamTaskItem) => (task.owner ? memberStatuses.get(task.owner) : undefined),
    [memberStatuses]
  );
  const stalledTaskIds = useMemo(
    () =>
      new Set(
        visibleTasks
          .filter((task) => isStalledTask(task, taskDisplay.get(task.id), ownerStatus(task), now))
          .map((task) => task.id)
      ),
    [visibleTasks, taskDisplay, ownerStatus, now]
  );
  const stalledSlots = useMemo(
    () =>
      new Set(
        visibleTasks.filter((task) => stalledTaskIds.has(task.id) && task.owner).map((task) => task.owner as string)
      ),
    [visibleTasks, stalledTaskIds]
  );
  const leadQueue = useMemo(
    () => visibleTasks.filter((task) => needsLeadAttention(task, taskDisplay.get(task.id), ownerStatus(task), now)),
    [visibleTasks, taskDisplay, ownerStatus, now]
  );
  const userQueue = useMemo(
    () => visibleTasks.filter((task) => taskDisplay.get(task.id)?.state === 'approval'),
    [visibleTasks, taskDisplay]
  );

  const nameOf = useCallback(
    (slotId: string | undefined) =>
      slotId ? (assistants.find((assistant) => assistant.slot_id === slotId)?.assistant_name ?? slotId) : undefined,
    [assistants]
  );
  const bucketLabels = useMemo<Record<TaskBucket, string>>(
    () => ({
      blocked: t('team.efficiency.col.blocked', { defaultValue: 'Blocked' }),
      ready: t('team.efficiency.col.ready', { defaultValue: 'Ready' }),
      running: t('team.efficiency.col.running', { defaultValue: 'Running' }),
      waiting: t('team.efficiency.col.waiting', { defaultValue: 'Waiting' }),
      review: t('team.efficiency.col.review', { defaultValue: 'Review' }),
      done: t('team.efficiency.col.done', { defaultValue: 'Done' }),
    }),
    [t]
  );
  const cardStateOf = useCallback(
    (task: ITeamTaskItem): CardState | undefined =>
      stalledTaskIds.has(task.id) ? 'stalled' : taskDisplay.get(task.id)?.state,
    [stalledTaskIds, taskDisplay]
  );
  const describe = useCallback(
    (task: ITeamTaskItem): TaskSummary => {
      const display = taskDisplay.get(task.id);
      const state = cardStateOf(task);
      const status = task.owner ? memberStatuses.get(task.owner) : undefined;
      const reported = task.owner ? snapshot?.data?.[task.owner] : undefined;
      const work = task.owner ? teamRunView.slotWorkBySlot[task.owner] : undefined;
      const exact = task.owner && (work?.active_task_id ?? reported?.active_task) === task.id;
      const check = reported?.checks?.find((c) => c.task_id === task.id);
      const action =
        display?.bucket === 'running' &&
        task.owner &&
        !['approval', 'quota', 'paused', 'failed', 'stopped'].includes(status ?? '')
          ? check
            ? checkAction(check)
            : exact && !reported?.checks?.length
              ? workerTools.get(task.owner)?.current
              : undefined
          : undefined;
      const busy =
        state === 'assigned' &&
        (['active', 'checking', 'testing'].includes(status ?? '') || reported?.phase === 'running');
      return {
        tone: action === 'testing' || action === 'minecraft' ? 'testing' : getTaskTone(display, state === 'stalled'),
        toolLabel: action ? t('team.tools.' + action) : undefined,
        label: state ? t(`team.efficiency.taskState.${state}`) : bucketLabels[display?.bucket ?? 'ready'],
        ownerActivity: busy ? t('team.performance.busy') : undefined,
        owner: nameOf(task.owner),
        shortId: shortId(task.id),
      };
    },
    [
      taskDisplay,
      cardStateOf,
      t,
      bucketLabels,
      nameOf,
      shortId,
      memberStatuses,
      snapshot,
      teamRunView.slotWorkBySlot,
      workerTools,
    ]
  );
  const resourceHolderOf = useCallback(
    (task: ITeamTaskItem) =>
      task.exclusive_resource ? nameOf(resourceOwners.get(task.exclusive_resource.trim().toLowerCase())) : undefined,
    [nameOf, resourceOwners]
  );

  const doneCount = columns.done.length;
  const workerCount = countRunningWorkers(assistants, memberStatuses);
  const workers = assistants.filter((member) => member.role !== 'leader');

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

  const handleShowStatus = async () => {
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
  };

  return (
    <div className={styles.layout}>
      <div className={styles.main}>
        <TeamStatusBar
          doneCount={doneCount}
          totalCount={visibleTasks.length}
          settings={efficiency.settings}
          settingsAvailable={efficiency.settingsAvailable}
          busyAction={efficiency.busyAction}
          leadSlotId={leadAssistant?.slot_id}
          leadQueue={leadQueue}
          userQueue={userQueue}
          describe={describe}
          usage={efficiency.usage}
          workerCount={workerCount}
          onSelectTask={selectTask}
          onTogglePause={() => void handleTogglePause()}
          onResetLead={handleResetLead}
          onOpenSettings={onOpenSettings}
          onUsageVisibleChange={setUsageVisible}
        />

        <TeamAgentStrip
          lead={leadAssistant}
          workers={workers}
          memberStatuses={memberStatuses}
          slotWorkBySlot={teamRunView.slotWorkBySlot}
          openTasksById={openTasks.byId}
          assignmentsByOwner={openTasks.byOwner}
          stalledSlots={stalledSlots}
          locks={efficiency.locks}
          usageBySlot={usageBySlot}
          now={now}
          busyAction={efficiency.busyAction}
          memberOpsDisabled={warmingUp}
          onSelectTask={selectTask}
          workerTools={workerTools}
          expandedSlot={detailSlot}
          onToggleDetails={(slot) => setDetailSlot((prev) => (prev === slot ? undefined : slot))}
          onInspectWorker={setInspectWorker}
          onSleepWorker={(worker) => void handleSleepWorker(worker)}
        />

        {detailMember && (
          <div className={styles.detail} id='team-agent-details'>
            <TeamLiveView
              key={team.id}
              workerTools={workerTools}
              assistants={[detailMember]}
              slots={teamRunView.slotWorkBySlot}
              statuses={memberStatuses}
              tasks={visibleTasks}
              activity={activity}
              stalledSlots={stalledSlots}
              inspect={setInspectWorker}
              select={selectTask}
            />
          </div>
        )}
        <section className={styles.content}>
          <div className={styles.viewBar}>
            <Radio.Group
              type='button'
              size='small'
              value={subView}
              onChange={(value: BoardSubView) => setSubView(value)}
              aria-label={t('team.efficiency.subview.label', { defaultValue: 'View' })}
              data-testid='team-board-view-switch'
            >
              {SUB_VIEWS.map((view) => (
                <Radio key={view} value={view}>
                  {t(`team.efficiency.subview.${view}`)}
                </Radio>
              ))}
            </Radio.Group>
          </div>
          <div className={styles.viewBody}>
            {subView === 'performance' ? (
              <PerformanceView
                key={team.id}
                teamId={team.id}
                members={assistants}
                tasks={visibleTasks}
                display={taskDisplay}
                describe={describe}
                activity={activity}
                locks={efficiency.locks}
                stalled={stalledTaskIds}
                statuses={memberStatuses}
                select={selectTask}
                inspect={setDetailSlot}
                draft={onPrefillLeadChat}
              />
            ) : subView === 'activity' ? (
              <TeamActivityView key={team.id} team={team} />
            ) : subView === 'graph' ? (
              <TaskGraphView tasks={visibleTasks} describe={describe} toneLabels={bucketLabels} onSelect={selectTask} />
            ) : (
              <TaskBoardColumns
                columns={columns}
                labels={bucketLabels}
                describe={describe}
                displayOf={(task) => taskDisplay.get(task.id)}
                cardStateOf={cardStateOf}
                shortId={shortId}
                resourceHolderOf={resourceHolderOf}
                onSelect={selectTask}
              />
            )}
          </div>
        </section>
      </div>

      <LeadChatPanel
        team_id={team.id}
        leadAssistant={leadAssistant}
        leadStatus={leadAssistant ? (memberStatuses.get(leadAssistant.slot_id) ?? 'unknown') : 'unknown'}
        leadConversation={leadConversation}
        leadConversationLoading={leadConversationLoading}
        leadConversationError={leadConversationError}
        onRetryLeadConversation={onRetryLeadConversation}
        switching={efficiency.busyAction === 'switch-lead'}
        planLimitWarning={efficiency.planLimitWarning}
        onDismissPlanLimitWarning={efficiency.dismissPlanLimitWarning}
        onSwitchLead={(backend, model, reason) => void handleSwitchLead(backend, model, reason)}
        onShowStatus={() => void handleShowStatus()}
        teamRunView={teamRunView}
        onTeamRunAck={onTeamRunAck}
        onTeamSlotPaused={onTeamSlotPaused}
        onRunStateStale={onRunStateStale}
      />

      <TeamTaskDetailDrawer
        team_id={team.id}
        task={selectedTask}
        assistants={assistants}
        taskId={selectedTaskId}
        summary={selectedTask ? describe(selectedTask) : undefined}
        executionState={selectedTask ? taskDisplay.get(selectedTask.id)?.state : undefined}
        onClose={() => setSelectedTaskId(null)}
        onAskLead={onPrefillLeadChat}
      />

      <WorkerReadOnlyDrawer team_id={team.id} worker={inspectWorker} onClose={() => setInspectWorker(null)} />
    </div>
  );
};

export default TeamEfficiencyBoard;
