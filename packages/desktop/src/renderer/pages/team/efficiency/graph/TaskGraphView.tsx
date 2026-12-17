/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button } from '@arco-design/web-react';
import React, { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ITeamTaskItem } from '@/common/types/team/teamTypes';
import type { TaskSummary, TaskTone } from '../teamBoardState';
import {
  buildTaskGraph,
  GRAPH_NODE_HEIGHT,
  GRAPH_NODE_WIDTH,
  type GraphEdge,
  type GraphFoldNode,
  type GraphTaskNode,
} from './taskGraphLayout';
import styles from './TaskGraphView.module.css';

type Props = {
  tasks: ITeamTaskItem[];
  describe: (task: ITeamTaskItem) => TaskSummary;
  toneLabels: Record<TaskTone, string>;
  onSelect: (task: ITeamTaskItem) => void;
};

const LEGEND_ORDER: TaskTone[] = ['running', 'waiting', 'blocked', 'review', 'ready', 'done'];

const edgePath = (edge: GraphEdge): string => {
  const forward = edge.x2 > edge.x1;
  const bend = forward ? Math.max(24, (edge.x2 - edge.x1) / 2) : 48;
  return `M ${edge.x1} ${edge.y1} C ${edge.x1 + bend} ${edge.y1}, ${edge.x2 - bend} ${edge.y2}, ${edge.x2} ${edge.y2}`;
};

const activateOnKey = (event: React.KeyboardEvent, action: () => void) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  action();
};

const metaLine = (summary: TaskSummary, task: ITeamTaskItem) =>
  [summary.label, summary.owner, task.kind].filter(Boolean).join(' · ');

const TaskNode: React.FC<{ node: GraphTaskNode; summary: TaskSummary; onSelect: () => void }> = ({
  node,
  summary,
  onSelect,
}) => (
  <div
    role='button'
    tabIndex={0}
    className={styles.node}
    data-tone={summary.tone}
    data-testid='task-graph-node'
    style={{ left: node.x, top: node.y, width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT }}
    title={node.task.subject}
    aria-label={`${node.task.subject} · ${summary.label}`}
    onClick={onSelect}
    onKeyDown={(event) => activateOnKey(event, onSelect)}
  >
    <span className={styles.title}>{node.task.subject}</span>
    <span className={styles.meta}>
      <span className={styles.id}>#{summary.shortId}</span> · {metaLine(summary, node.task)}
    </span>
  </div>
);

const FoldNode: React.FC<{ node: GraphFoldNode; onExpand: () => void }> = ({ node, onExpand }) => {
  const { t } = useTranslation();
  const label = t('team.efficiency.graph.folded', {
    count: node.taskIds.length,
    defaultValue: '{{count}} finished prerequisites',
  });
  return (
    <div
      role='button'
      tabIndex={0}
      className={`${styles.node} ${styles.fold}`}
      data-tone='done'
      data-testid='task-graph-fold'
      style={{ left: node.x, top: node.y, width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT }}
      aria-label={label}
      onClick={onExpand}
      onKeyDown={(event) => activateOnKey(event, onExpand)}
    >
      <span className={styles.title}>{label}</span>
      <span className={styles.meta}>{t('team.efficiency.graph.expandFold', { defaultValue: 'Show them' })}</span>
    </div>
  );
};

/**
 * Task dependency graph. Draws HTML nodes over an SVG edge layer, laid out by the pure
 * `buildTaskGraph`. Open work only by default; unlinked tasks are listed below the drawing.
 */
const TaskGraphView: React.FC<Props> = ({ tasks, describe, toneLabels, onSelect }) => {
  const { t } = useTranslation();
  const markerId = useId().replace(/:/g, '');
  const [showFinished, setShowFinished] = useState(false);
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => new Set());

  const layout = useMemo(
    () => buildTaskGraph(tasks, { showFinished, expandedFolds }),
    [tasks, showFinished, expandedFolds]
  );
  const summaries = useMemo(() => {
    const map = new Map<string, TaskSummary>();
    for (const node of layout.nodes) if (node.kind === 'task') map.set(node.id, describe(node.task));
    for (const task of layout.isolated) map.set(task.id, describe(task));
    return map;
  }, [layout, describe]);

  const hasDrawing = layout.nodes.length > 0;
  const shownCount = layout.nodes.filter((node) => node.kind === 'task').length + layout.isolated.length;

  return (
    <div className={styles.root} data-testid='task-graph'>
      <div className={styles.toolbar}>
        <ul className={styles.legend} aria-label={t('team.efficiency.graph.legend', { defaultValue: 'Legend' })}>
          {LEGEND_ORDER.map((tone) => (
            <li key={tone} className={styles.legendItem} data-tone={tone}>
              <span className={styles.legendDot} />
              {toneLabels[tone]}
            </li>
          ))}
          <li className={styles.legendItem}>
            <span className={styles.legendEdge} />
            {t('team.efficiency.graph.openEdge', { defaultValue: 'Prerequisite still open' })}
          </li>
        </ul>
        {layout.hiddenFinished > 0 || showFinished ? (
          <span className={styles.hiddenNote}>
            {showFinished
              ? null
              : t('team.efficiency.graph.hiddenFinished', {
                  count: layout.hiddenFinished,
                  defaultValue: '{{count}} finished hidden',
                })}
            <Button type='text' size='mini' onClick={() => setShowFinished((value) => !value)}>
              {showFinished
                ? t('team.efficiency.graph.hideFinished', { defaultValue: 'Hide finished' })
                : t('team.efficiency.graph.showAll', { defaultValue: 'Show all' })}
            </Button>
          </span>
        ) : null}
      </div>

      <div className={styles.scroller}>
        {hasDrawing ? (
          <div className={styles.canvas} style={{ width: layout.width, height: layout.height }}>
            <svg className={styles.edges} width={layout.width} height={layout.height} aria-hidden='true'>
              <defs>
                <marker
                  id={`${markerId}-done`}
                  viewBox='0 0 8 8'
                  refX='7'
                  refY='4'
                  markerWidth='7'
                  markerHeight='7'
                  orient='auto'
                >
                  <path d='M0,0 L8,4 L0,8 z' className={styles.arrow} />
                </marker>
                <marker
                  id={`${markerId}-open`}
                  viewBox='0 0 8 8'
                  refX='7'
                  refY='4'
                  markerWidth='7'
                  markerHeight='7'
                  orient='auto'
                >
                  <path d='M0,0 L8,4 L0,8 z' className={styles.arrowOpen} />
                </marker>
              </defs>
              {layout.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edgePath(edge)}
                  className={edge.open ? `${styles.edge} ${styles.edgeOpen}` : styles.edge}
                  markerEnd={`url(#${markerId}-${edge.open ? 'open' : 'done'})`}
                  data-open={edge.open ? 'true' : 'false'}
                />
              ))}
            </svg>
            {layout.nodes.map((node) =>
              node.kind === 'task' ? (
                <TaskNode
                  key={node.id}
                  node={node}
                  summary={summaries.get(node.id)!}
                  onSelect={() => onSelect(node.task)}
                />
              ) : (
                <FoldNode
                  key={node.id}
                  node={node}
                  onExpand={() => setExpandedFolds((current) => new Set([...current, node.id]))}
                />
              )
            )}
          </div>
        ) : (
          <div className={styles.empty}>
            {shownCount === 0
              ? t('team.efficiency.graph.empty', { defaultValue: 'No open tasks.' })
              : t('team.efficiency.graph.noLinks', { defaultValue: 'None of these tasks depend on each other.' })}
          </div>
        )}

        {layout.isolated.length > 0 ? (
          <section className={styles.independent} data-testid='task-graph-independent'>
            <div className={styles.sectionTitle}>
              {t('team.efficiency.graph.independent', { defaultValue: 'Independent tasks' })} · {layout.isolated.length}
            </div>
            <ul className={styles.independentList}>
              {layout.isolated.map((task) => {
                const summary = summaries.get(task.id)!;
                return (
                  <li key={task.id}>
                    <div
                      role='button'
                      tabIndex={0}
                      className={styles.independentRow}
                      data-tone={summary.tone}
                      title={task.subject}
                      onClick={() => onSelect(task)}
                      onKeyDown={(event) => activateOnKey(event, () => onSelect(task))}
                    >
                      <span className={styles.rowDot} />
                      <span className={styles.rowTitle}>
                        <span className={styles.id}>#{summary.shortId}</span> {task.subject}
                      </span>
                      <span className={styles.rowMeta}>{metaLine(summary, task)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
};

export default TaskGraphView;
