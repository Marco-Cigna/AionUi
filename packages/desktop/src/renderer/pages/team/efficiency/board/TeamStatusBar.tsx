/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Popover, Progress, Spin, Tag, Tooltip } from '@arco-design/web-react';
import { Attention, ChartHistogram, PauseOne, Play, Refresh } from '@icon-park/react';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ITeamTaskItem, TTeamEfficiencySettings, TTeamUsageSummary } from '@/common/types/team/teamTypes';
import type { TaskSummary } from '../teamBoardState';
import { formatTeamTokens, formatTokenCount } from '../teamSlashCommands';
import styles from './TeamStatusBar.module.css';

type WorkerCount = { active: number; total: number; unknown: number };

type Props = {
  doneCount: number;
  totalCount: number;
  settings: TTeamEfficiencySettings;
  settingsAvailable: boolean;
  busyAction: string | null;
  leadSlotId?: string;
  /** Failed turns, model limits and stalled assignments the Lead has to sort out. */
  leadQueue: ITeamTaskItem[];
  /** Approvals waiting on the user. */
  userQueue: ITeamTaskItem[];
  describe: (task: ITeamTaskItem) => TaskSummary;
  usage?: TTeamUsageSummary;
  workerCount: WorkerCount;
  onSelectTask: (task: ITeamTaskItem) => void;
  onTogglePause: () => void;
  onResetLead: () => void;
  onOpenSettings: () => void;
  onUsageVisibleChange: (visible: boolean) => void;
};

const QueueButton: React.FC<{
  tasks: ITeamTaskItem[];
  label: string;
  status: 'warning' | 'danger';
  testId: string;
  describe: (task: ITeamTaskItem) => TaskSummary;
  onSelectTask: (task: ITeamTaskItem) => void;
}> = ({ tasks, label, status, testId, describe, onSelectTask }) => {
  const [open, setOpen] = useState(false);
  const pick = (task: ITeamTaskItem) => {
    setOpen(false);
    onSelectTask(task);
  };
  return (
    <Popover
      trigger='click'
      position='bl'
      popupVisible={open}
      onVisibleChange={setOpen}
      title={label}
      content={
        <ul className={styles.queueList}>
          {tasks.map((task) => {
            const summary = describe(task);
            return (
              <li key={task.id}>
                <div
                  role='button'
                  tabIndex={0}
                  className={styles.queueRow}
                  onClick={() => pick(task)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    pick(task);
                  }}
                >
                  <span className={styles.queueTitle}>{task.subject}</span>
                  <span className={styles.queueMeta}>{[summary.label, summary.owner].filter(Boolean).join(' · ')}</span>
                </div>
              </li>
            );
          })}
        </ul>
      }
    >
      <Button
        className={styles.control}
        size='small'
        status={status}
        data-testid={testId}
        icon={<Attention theme='outline' size='16' fill='currentColor' />}
      >
        {label} · {tasks.length}
      </Button>
    </Popover>
  );
};

const UsagePanel: React.FC<{
  usage?: TTeamUsageSummary;
  doneCount: number;
  leadSlotId?: string;
  workerCount: WorkerCount;
}> = ({ usage, doneCount, leadSlotId, workerCount }) => {
  const { t } = useTranslation();
  if (!usage) {
    return (
      <div className='flex h-80px w-200px items-center justify-center'>
        <Spin />
      </div>
    );
  }
  const tokens = formatTeamTokens(usage.totals, t);
  const leadUsage = usage.by_member.find((member) => member.slot_id === leadSlotId);
  const wakes = Object.entries(leadUsage?.totals.wakes_by_source ?? {}).toSorted((a, b) => b[1] - a[1]);
  const totalWakes = wakes.reduce((sum, [, count]) => sum + count, 0);
  const wakeLabel = (source: string) =>
    t(`team.efficiency.wakeSource.${source}`, { defaultValue: source.replaceAll('_', ' ') });
  const scheduling = usage.scheduling;

  return (
    <div className={styles.usage}>
      <div>
        <div className={styles.usageValue}>{tokens.value}</div>
        <div className={styles.usageLabel}>{t('team.efficiency.kpi.reportedTokens')}</div>
        {tokens.missing ? <div className={styles.usageLabel}>{tokens.missing}</div> : null}
      </div>
      {doneCount > 0 && tokens.averageBase !== undefined ? (
        <div>
          <div className={styles.usageValue}>{formatTokenCount(Math.round(tokens.averageBase / doneCount))}</div>
          <div className={styles.usageLabel}>
            {t('team.efficiency.kpi.teamAverage', { defaultValue: 'team average per completed task shown' })}
          </div>
        </div>
      ) : null}
      <div>
        <div className={styles.usageValue}>{totalWakes}</div>
        <div className={styles.usageLabel}>{t('team.efficiency.kpi.leadWakes', { defaultValue: 'Lead wake-ups' })}</div>
        {wakes.length > 0 ? (
          <div className='mt-4px flex flex-wrap gap-4px'>
            {wakes.slice(0, 3).map(([source, count]) => (
              <Tag key={source} size='small'>
                {wakeLabel(source)} · {count}
              </Tag>
            ))}
            {wakes.length > 3 ? (
              <Tooltip
                content={wakes.map(([source, count]) => (
                  <div key={source}>
                    {wakeLabel(source)} · {count}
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
      {workerCount.total > 0 && workerCount.unknown < workerCount.total ? (
        <div>
          <div className={styles.usageValue}>
            {workerCount.active}/{workerCount.total}
          </div>
          <div className={styles.usageLabel}>
            {t('team.efficiency.kpi.workersRunning', { defaultValue: 'workers running' })}
            {workerCount.unknown > 0
              ? ` · ${t('team.efficiency.unknownWorkers', { count: workerCount.unknown, defaultValue: '{{count}} unknown' })}`
              : null}
          </div>
        </div>
      ) : null}
      {scheduling ? (
        <div className={styles.usageFootnote}>
          {t('team.efficiency.dispatchMetrics', {
            started: scheduling.started,
            total: scheduling.assignments,
            seconds: scheduling.started ? Math.round(scheduling.total_start_delay_ms / scheduling.started / 1000) : '-',
            limits: scheduling.quota_incidents,
          })}
        </div>
      ) : null}
    </div>
  );
};

/** Team status: progress, dispatch state, what needs attention, and the team actions. */
const TeamStatusBar: React.FC<Props> = ({
  doneCount,
  totalCount,
  settings,
  settingsAvailable,
  busyAction,
  leadSlotId,
  leadQueue,
  userQueue,
  describe,
  usage,
  workerCount,
  onSelectTask,
  onTogglePause,
  onResetLead,
  onOpenSettings,
  onUsageVisibleChange,
}) => {
  const { t } = useTranslation();
  const progress = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
  const dispatchText = !settingsAvailable
    ? t('team.efficiency.unknownDispatch')
    : settings.paused
      ? t('team.efficiency.status.paused', { defaultValue: 'Dispatch paused' })
      : settings.auto_dispatch
        ? t('team.efficiency.runningHint', { maxWorkers: settings.max_workers })
        : t('team.efficiency.dispatchOff', { defaultValue: 'Auto-dispatch off' });

  return (
    <div className={styles.bar} data-testid='team-status-bar'>
      <div className={styles.progress}>
        <div className={styles.progressTrack}>
          <Progress percent={progress} size='small' showText={false} />
        </div>
        <span>
          <span className={styles.progressCount}>
            {doneCount}/{totalCount}
          </span>{' '}
          {t('team.efficiency.tasksDone', { defaultValue: 'tasks done' })}
        </span>
      </div>
      {/* No Paused tag here: the page header already shows one, and the dispatch text says so. */}
      {settings.lead_only_chat ? (
        <Tag color='arcoblue' size='small'>
          {t('team.efficiency.leadOnlyBadge', { defaultValue: 'Lead-only chat' })}
        </Tag>
      ) : null}
      <span className={styles.divider} />
      <Tooltip content={t('team.efficiency.settingsBtn', { defaultValue: 'Settings' })}>
        <Button type='text' size='mini' onClick={onOpenSettings}>
          {dispatchText}
        </Button>
      </Tooltip>
      {userQueue.length > 0 ? (
        <QueueButton
          tasks={userQueue}
          label={t('team.efficiency.needsYou', { defaultValue: 'Needs you' })}
          status='danger'
          testId='team-status-needs-you'
          describe={describe}
          onSelectTask={onSelectTask}
        />
      ) : null}
      {leadQueue.length > 0 ? (
        <QueueButton
          tasks={leadQueue}
          label={t('team.efficiency.needsLead', { defaultValue: 'Needs the Lead' })}
          status='warning'
          testId='team-status-needs-lead'
          describe={describe}
          onSelectTask={onSelectTask}
        />
      ) : null}
      <div className={styles.actions}>
        <Button
          className={styles.control}
          size='small'
          type={settings.paused ? 'primary' : 'secondary'}
          status={settings.paused ? 'success' : 'warning'}
          loading={busyAction === 'pause'}
          disabled={!settingsAvailable}
          icon={
            settings.paused ? (
              <Play theme='outline' size='16' fill='currentColor' />
            ) : (
              <PauseOne theme='outline' size='16' fill='currentColor' />
            )
          }
          onClick={onTogglePause}
        >
          {settings.paused
            ? t('team.efficiency.resumeTeam', { defaultValue: 'Resume team' })
            : t('team.efficiency.pauseTeam', { defaultValue: 'Pause team' })}
        </Button>
        {leadSlotId ? (
          <Tooltip content={t('team.efficiency.resetLeadTooltip', { defaultValue: 'Reset Lead via state.md' })}>
            <Button
              className={styles.control}
              size='small'
              icon={<Refresh theme='outline' size='16' fill='currentColor' />}
              loading={busyAction === `handoff:${leadSlotId}`}
              onClick={onResetLead}
            >
              {t('team.efficiency.resetLead', { defaultValue: 'Reset Lead' })}
            </Button>
          </Tooltip>
        ) : null}
        <Popover
          trigger='click'
          position='br'
          title={t('team.efficiency.metrics')}
          onVisibleChange={onUsageVisibleChange}
          content={<UsagePanel usage={usage} doneCount={doneCount} leadSlotId={leadSlotId} workerCount={workerCount} />}
        >
          <Button
            className={styles.control}
            size='small'
            data-testid='team-status-usage'
            icon={<ChartHistogram theme='outline' size='16' fill='currentColor' />}
          >
            {t('team.efficiency.usageBtn', { defaultValue: 'Usage' })}
          </Button>
        </Popover>
      </div>
    </div>
  );
};

export default TeamStatusBar;
