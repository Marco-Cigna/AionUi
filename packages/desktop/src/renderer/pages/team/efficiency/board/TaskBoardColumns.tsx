/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Tag } from '@arco-design/web-react';
import { Check, Lock } from '@icon-park/react';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ITeamTaskItem } from '@/common/types/team/teamTypes';
import type { TaskBucket, TaskDisplay, TaskExecutionState, TaskSummary } from '../teamBoardState';
import styles from './TaskBoardColumns.module.css';

/** Execution state shown on a card; `stalled` is an assignment whose owner went idle. */
export type CardState = TaskExecutionState | 'stalled';

type Props = {
  columns: Record<TaskBucket, ITeamTaskItem[]>;
  labels: Record<TaskBucket, string>;
  describe: (task: ITeamTaskItem) => TaskSummary;
  displayOf: (task: ITeamTaskItem) => TaskDisplay | undefined;
  cardStateOf: (task: ITeamTaskItem) => CardState | undefined;
  shortId: (id: string) => string;
  /** Who holds the exclusive resource a waiting task needs. */
  resourceHolderOf: (task: ITeamTaskItem) => string | undefined;
  onSelect: (task: ITeamTaskItem) => void;
};

const COLUMN_ORDER: TaskBucket[] = ['blocked', 'ready', 'running', 'waiting', 'review', 'done'];
const DONE_PREVIEW = 10;
const PREREQ_PREVIEW = 2;

/** Tag colour by how urgently a state needs someone. */
const STATE_COLOR: Record<CardState, string> = {
  verifying: 'arcoblue',
  verified: 'green',
  repair: 'orange',
  escalated: 'red',
  testing: 'green',
  checking: 'green',
  failed: 'red',
  approval: 'red',
  quota: 'orange',
  paused: 'orange',
  stalled: 'orange',
  resource: 'gold',
  queued: 'arcoblue',
  starting: 'arcoblue',
  assigned: 'gray',
};

const activateOnKey = (event: React.KeyboardEvent, action: () => void) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  action();
};

const TaskCardItem: React.FC<{
  task: ITeamTaskItem;
  summary: TaskSummary;
  display?: TaskDisplay;
  cardState?: CardState;
  shortId: (id: string) => string;
  resourceHolder?: string;
  onSelect: () => void;
}> = ({ task, summary, display, cardState, shortId, resourceHolder, onSelect }) => {
  const { t } = useTranslation();
  const open = display?.openPrerequisites ?? [];
  const totalPrerequisites = Math.max(task.blocked_by.length, open.length);
  const waitingOn =
    display?.bucket === 'blocked' && open.length > 0
      ? t('team.efficiency.waitingOn', {
          ids: open
            .slice(0, PREREQ_PREVIEW)
            .map((id) => `#${shortId(id)}`)
            .join(', '),
          defaultValue: 'Waiting on {{ids}}',
        }) + (open.length > PREREQ_PREVIEW ? ` +${open.length - PREREQ_PREVIEW}` : '')
      : null;
  const stillOpen =
    display?.bucket !== 'blocked' && open.length > 0
      ? t('team.efficiency.openPrerequisites', {
          open: open.length,
          total: totalPrerequisites,
          defaultValue: '{{open}} of {{total}} prerequisites still open',
        })
      : null;
  const meta = [summary.owner, task.kind, task.task_class].filter(Boolean).join(' · ');

  return (
    <div
      role='button'
      tabIndex={0}
      className={styles.card}
      data-tone={summary.tone}
      data-testid='team-board-card'
      onClick={onSelect}
      onKeyDown={(event) => activateOnKey(event, onSelect)}
      title={task.subject}
    >
      <span className={styles.title}>
        <span className={styles.id}>#{summary.shortId}</span>
        {task.subject}
      </span>
      {cardState || task.exclusive_resource ? (
        <span className={styles.tags}>
          {cardState ? (
            <Tag size='small' color={STATE_COLOR[cardState]}>
              {summary.label}
            </Tag>
          ) : null}
          {task.exclusive_resource ? (
            <Tag size='small' icon={<Lock theme='outline' size='11' fill='currentColor' />}>
              {task.exclusive_resource}
            </Tag>
          ) : null}
        </span>
      ) : null}
      {waitingOn ? <span className={`${styles.note} ${styles.noteUrgent}`}>{waitingOn}</span> : null}
      {stillOpen ? <span className={styles.note}>{stillOpen}</span> : null}
      {cardState === 'resource' && resourceHolder ? (
        <span className={styles.note}>{t('team.efficiency.heldBy', { owner: resourceHolder })}</span>
      ) : null}
      {meta ? <span className={styles.meta}>{meta}</span> : null}
    </div>
  );
};

/** Kanban view: one row of columns, empty columns kept slim, finished work as a compact list. */
const TaskBoardColumns: React.FC<Props> = ({
  columns,
  labels,
  describe,
  displayOf,
  cardStateOf,
  shortId,
  resourceHolderOf,
  onSelect,
}) => {
  const { t } = useTranslation();
  const [showAllDone, setShowAllDone] = useState(false);
  const done = columns.done.toSorted((a, b) => b.updated_at - a.updated_at);
  const doneShown = showAllDone ? done : done.slice(0, DONE_PREVIEW);

  return (
    <div className={styles.board} data-testid='team-board-columns'>
      {COLUMN_ORDER.map((key) => {
        const items = columns[key];
        return (
          <div
            key={key}
            className={styles.column}
            data-kind={key}
            data-empty={items.length === 0 ? 'true' : 'false'}
            data-testid={`team-board-column-${key}`}
          >
            <div className={styles.header} data-tone={key}>
              <span className={styles.headerLabel}>
                <span className={styles.headerDot} />
                {labels[key]}
              </span>
              <span>{items.length}</span>
            </div>
            {items.length > 0 ? (
              <div className={styles.list}>
                {key === 'done' ? (
                  <>
                    {doneShown.map((task) => (
                      <div
                        key={task.id}
                        role='button'
                        tabIndex={0}
                        className={styles.doneRow}
                        title={task.subject}
                        onClick={() => onSelect(task)}
                        onKeyDown={(event) => activateOnKey(event, () => onSelect(task))}
                      >
                        <span className={styles.doneIcon}>
                          <Check theme='outline' size='12' fill='currentColor' />
                        </span>
                        <span className={styles.doneTitle}>
                          <span className={styles.id}>#{shortId(task.id)}</span>
                          {task.subject}
                        </span>
                      </div>
                    ))}
                    {done.length > DONE_PREVIEW ? (
                      <Button
                        type='text'
                        size='mini'
                        className={styles.showAll}
                        aria-expanded={showAllDone}
                        onClick={() => setShowAllDone((value) => !value)}
                      >
                        {showAllDone
                          ? t('team.efficiency.showLatestDone', { defaultValue: 'Show latest only' })
                          : t('team.efficiency.showAllDone', {
                              count: done.length,
                              defaultValue: 'Show all ({{count}})',
                            })}
                      </Button>
                    ) : null}
                  </>
                ) : (
                  items.map((task) => (
                    <TaskCardItem
                      key={task.id}
                      task={task}
                      summary={describe(task)}
                      display={displayOf(task)}
                      cardState={cardStateOf(task)}
                      shortId={shortId}
                      resourceHolder={resourceHolderOf(task)}
                      onSelect={() => onSelect(task)}
                    />
                  ))
                )}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export default TaskBoardColumns;
