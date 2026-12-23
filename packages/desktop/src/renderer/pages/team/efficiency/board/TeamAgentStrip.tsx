/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Progress, Tag, Tooltip } from '@arco-design/web-react';
import { Crown, Lock, Plus, Sleep } from '@icon-park/react';
import type { TFunction } from 'i18next';
import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  ITeamSlotWork,
  ITeamTaskItem,
  TeamAssistant,
  TTeamMemberUsageSummary,
  TTeamResourceLock,
} from '@/common/types/team/teamTypes';
import TeamAddMemberPopover from '../../components/memberPicker/TeamAddMemberPopover';
import { useTeamTabs } from '../../hooks/TeamTabsContext';
import { getAgentTone, type TeamMemberDisplayStatus } from '../teamBoardState';
import type { WorkerTools } from './performance/useToolActivity';
import { formatTokenCount } from '../teamSlashCommands';
import styles from './TeamAgentStrip.module.css';

type Props = {
  lead?: TeamAssistant;
  workers: TeamAssistant[];
  memberStatuses: ReadonlyMap<string, TeamMemberDisplayStatus>;
  slotWorkBySlot: Readonly<Record<string, ITeamSlotWork | undefined>>;
  /** Tasks that are not finished, by id. */
  openTasksById: ReadonlyMap<string, ITeamTaskItem>;
  /** In-progress tasks by owner slot. */
  assignmentsByOwner: ReadonlyMap<string, ITeamTaskItem[]>;
  /** Slots that went idle while still holding an in-progress task. */
  stalledSlots: ReadonlySet<string>;
  locks: TTeamResourceLock[];
  usageBySlot: ReadonlyMap<string, TTeamMemberUsageSummary>;
  now: number;
  busyAction: string | null;
  memberOpsDisabled: boolean;
  onSelectTask: (task: ITeamTaskItem) => void;
  workerTools?: WorkerTools;
  expandedSlot?: string;
  onToggleDetails?: (slot: string) => void;
  onInspectWorker: (worker: TeamAssistant) => void;
  onSleepWorker: (worker: TeamAssistant) => void;
};

const MINUTE = 60_000;

function formatElapsed(t: TFunction, ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE));
  if (minutes < 60) return t('team.efficiency.elapsedMinutes', { minutes, defaultValue: '{{minutes}} min' });
  if (minutes < 24 * 60) {
    return t('team.efficiency.elapsedHours', {
      hours: Math.floor(minutes / 60),
      minutes: minutes % 60,
      defaultValue: '{{hours}} h {{minutes}} min',
    });
  }
  return t('team.efficiency.elapsedDays', { days: Math.floor(minutes / (24 * 60)), defaultValue: '{{days}} d' });
}

const formatRetryTime = (at: number, now: number): string => {
  const date = new Date(at);
  return new Date(now).toDateString() === date.toDateString()
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const activateOnKey = (event: React.KeyboardEvent, action: () => void) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  action();
};

type ChipProps = Omit<Props, 'lead' | 'workers' | 'memberOpsDisabled'> & {
  assistant: TeamAssistant;
  isLead: boolean;
};

const AgentChip: React.FC<ChipProps> = ({
  assistant,
  isLead,
  memberStatuses,
  slotWorkBySlot,
  openTasksById,
  assignmentsByOwner,
  stalledSlots,
  locks,
  usageBySlot,
  now,
  busyAction,
  onSelectTask,
  onInspectWorker,
  workerTools,
  expandedSlot,
  onToggleDetails,
  onSleepWorker,
}) => {
  const { t } = useTranslation();
  const slot = assistant.slot_id;
  const status = memberStatuses.get(slot) ?? 'unknown';
  const work = slotWorkBySlot[slot];
  const activeTaskId = work?.active_task_id ?? undefined;
  const current = activeTaskId ? openTasksById.get(activeTaskId) : undefined;
  const assignments = assignmentsByOwner.get(slot) ?? [];
  const tasks = current ? [current, ...assignments.filter((task) => task.id !== current.id)] : assignments;
  const stalled = stalledSlots.has(slot);
  const action = workerTools?.get(slot)?.current;
  const tone = getAgentTone(action === 'testing' || action === 'minecraft' ? 'testing' : status, stalled);
  const statusLabel = stalled
    ? t('team.efficiency.memberState.stalled', { defaultValue: 'Stalled' })
    : action
      ? t('team.tools.' + action)
      : t(`team.efficiency.memberState.${status}`, { defaultValue: status });
  const since = status === 'idle' ? work?.idle_since_ms : status === 'active' ? work?.active_turn_started_at_ms : null;
  const retry = status === 'quota' && work?.quota_retry_at_ms ? formatRetryTime(work.quota_retry_at_ms, now) : null;
  const detail = retry
    ? t('team.efficiency.nextRetry', { time: retry })
    : since
      ? formatElapsed(t, now - since)
      : status === 'queued' && tasks.length > 0 && !activeTaskId
        ? t('team.efficiency.waitingStart')
        : null;
  const canSleep = !isLead && status === 'idle' && !activeTaskId && tasks.length === 0;
  const modelLabel = [assistant.assistant_backend, assistant.model].filter(Boolean).join(' · ');
  const heldLocks = locks.filter((lock) => lock.holder_slot_id === slot);
  const holdsWhileIdle = heldLocks.length > 0 && (status === 'idle' || status === 'dormant');
  const usage = usageBySlot.get(slot);
  const contextPercent =
    usage?.context_window && usage.latest_context_size != null
      ? Math.min(100, Math.round((usage.latest_context_size / usage.context_window) * 100))
      : null;
  const [firstTask, ...otherTasks] = tasks;

  return (
    <div
      className={styles.chip}
      data-expanded={expandedSlot === slot}
      onClick={
        onToggleDetails
          ? (event) => {
              if (!(event.target as HTMLElement).closest('button,[role="button"]')) onToggleDetails(slot);
            }
          : undefined
      }
      data-team-tone={tone}
      data-dormant={status === 'dormant' ? 'true' : 'false'}
      data-status={status}
      data-testid={`team-agent-chip-${slot}`}
    >
      <div className={styles.head}>
        {isLead ? (
          <Tooltip content={t('team.create.teamLeader')}>
            <span className={styles.crown} aria-label={t('team.create.teamLeader')}>
              <Crown theme='filled' size='13' fill='currentColor' />
            </span>
          </Tooltip>
        ) : null}
        <Tooltip
          content={
            <div>
              <strong>{assistant.assistant_name}</strong>
              {modelLabel ? <div>{modelLabel}</div> : null}
              {isLead || onToggleDetails ? null : (
                <div>{t('team.efficiency.viewWorkerSession', { defaultValue: 'Click to view the session' })}</div>
              )}
            </div>
          }
        >
          {isLead && !onToggleDetails ? (
            <span className={styles.name}>{assistant.assistant_name}</span>
          ) : (
            <span
              role='button'
              tabIndex={0}
              className={`${styles.name} ${styles.nameButton}`}
              aria-expanded={onToggleDetails ? expandedSlot === slot : undefined}
              aria-controls={expandedSlot === slot ? 'team-agent-details' : undefined}
              onClick={() => (onToggleDetails ? onToggleDetails(slot) : onInspectWorker(assistant))}
              onKeyDown={(event) =>
                activateOnKey(event, () => (onToggleDetails ? onToggleDetails(slot) : onInspectWorker(assistant)))
              }
            >
              {assistant.assistant_name}
            </span>
          )}
        </Tooltip>
        <span className={styles.headEnd}>
          {heldLocks.length > 0 ? (
            <Tooltip
              content={t(holdsWhileIdle ? 'team.efficiency.lockIdleTooltip' : 'team.efficiency.lockTooltip', {
                resource: heldLocks.map((lock) => lock.resource).join(', '),
                defaultValue: holdsWhileIdle ? 'Holds the {{resource}} lock while idle' : 'Holds the {{resource}} lock',
              })}
            >
              <span className={styles.lock} data-idle={holdsWhileIdle ? 'true' : 'false'} data-testid='agent-lock'>
                <Lock theme='outline' size='12' fill='currentColor' />
              </span>
            </Tooltip>
          ) : null}
          {canSleep ? (
            <Tooltip content={t('team.efficiency.sleepWorker', { defaultValue: 'Sleep idle worker' })}>
              <Button
                type='text'
                size='mini'
                aria-label={t('team.efficiency.sleepWorker', { defaultValue: 'Sleep idle worker' })}
                disabled={Boolean(busyAction)}
                loading={busyAction === `sleep:${slot}`}
                icon={<Sleep theme='outline' size='12' fill='currentColor' />}
                onClick={() => onSleepWorker(assistant)}
              />
            </Tooltip>
          ) : null}
        </span>
      </div>
      <div className={styles.status} title={statusLabel}>
        <span className={styles.dot} data-team-dot='' aria-hidden />
        <span className={styles.statusLabel}>{statusLabel}</span>
      </div>
      <div className={styles.taskLine}>
        {firstTask ? (
          <>
            <span
              role='button'
              tabIndex={0}
              className={styles.task}
              title={firstTask.subject}
              onClick={() => onSelectTask(firstTask)}
              onKeyDown={(event) => activateOnKey(event, () => onSelectTask(firstTask))}
            >
              {firstTask.subject}
            </span>
            {otherTasks.length > 0 ? (
              <Tooltip
                content={otherTasks.map((task) => (
                  <div key={task.id}>{task.subject}</div>
                ))}
              >
                <span className={styles.more}>+{otherTasks.length}</span>
              </Tooltip>
            ) : null}
          </>
        ) : !retry && modelLabel ? (
          <span className={styles.model} title={modelLabel}>
            {modelLabel}
          </span>
        ) : null}
        {detail ? (
          <span className={styles.detail} title={detail} data-retry={Boolean(retry)}>
            {firstTask && retry ? retry : detail}
          </span>
        ) : null}
      </div>
      {contextPercent !== null && usage?.latest_context_size != null && usage.context_window ? (
        <Tooltip
          content={t('team.efficiency.contextUsage', {
            used: formatTokenCount(usage.latest_context_size),
            total: formatTokenCount(usage.context_window),
            defaultValue: '{{used}} of {{total}} context used',
          })}
        >
          <div className={styles.context}>
            <Progress
              percent={contextPercent}
              size='small'
              strokeWidth={3}
              showText={false}
              status={contextPercent >= 80 ? 'warning' : 'normal'}
            />
          </div>
        </Tooltip>
      ) : null}
    </div>
  );
};

/** One card per agent, Lead first: state, current task, lock and context at a glance. */
const TeamAgentStrip: React.FC<Props> = ({ lead, workers, memberOpsDisabled, ...rest }) => {
  const { t } = useTranslation();
  const { addAssistant } = useTeamTabs();
  const members = lead ? [lead, ...workers] : workers;
  const memberSlots = new Set(members.map((member) => member.slot_id));
  const foreignLocks = rest.locks.filter((lock) => !memberSlots.has(lock.holder_slot_id));

  return (
    <section className={styles.strip} aria-label={t('team.create.step.subAgents')} data-testid='team-agent-strip'>
      {members.map((member) => (
        <AgentChip key={member.slot_id} assistant={member} isLead={member === lead} {...rest} />
      ))}
      {foreignLocks.length > 0 ? (
        <div className={styles.foreignLocks}>
          {foreignLocks.map((lock) => (
            <Tag
              key={lock.resource}
              size='small'
              color='orange'
              icon={<Lock theme='outline' size='11' fill='currentColor' />}
            >
              {lock.resource} · {lock.holder_label ?? lock.holder_slot_id}
            </Tag>
          ))}
        </div>
      ) : null}
      {addAssistant ? (
        <div className={styles.add}>
          {/* The picker is an Arco Trigger, so the button carries a plain title instead of a nested Tooltip. */}
          <TeamAddMemberPopover disabled={memberOpsDisabled}>
            <Button
              type='dashed'
              size='small'
              disabled={memberOpsDisabled}
              data-testid='team-board-add-member'
              title={t('team.addMember.title', { defaultValue: 'Add member' })}
              aria-label={t('team.addMember.title', { defaultValue: 'Add member' })}
              icon={<Plus theme='outline' size='14' fill='currentColor' />}
            >
              {t('team.addMember.title', { defaultValue: 'Add member' })}
            </Button>
          </TeamAddMemberPopover>
        </div>
      ) : null}
    </section>
  );
};

export default TeamAgentStrip;
