/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button } from '@arco-design/web-react';
import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ITeamTaskItem } from '@/common/types/team/teamTypes';
import type { TaskBucket, TaskSummary, TaskTone } from '../teamBoardState';
import {
  buildTaskGraph,
  graphColumns,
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
  toneLabels: Record<TaskBucket, string>;
  onSelect: (task: ITeamTaskItem) => void;
};

const LEGEND_ORDER: TaskTone[] = ['running', 'testing', 'waiting', 'stalled', 'blocked', 'review', 'ready', 'done'];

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
  [summary.label, summary.owner, summary.toolLabel, summary.ownerActivity, task.kind].filter(Boolean).join(' · ');

const TaskNode: React.FC<{ node: GraphTaskNode; summary: TaskSummary; onSelect: () => void }> = ({
  node,
  summary,
  onSelect,
}) => (
  <div
    role='button'
    tabIndex={0}
    className={styles.node}
    data-team-tone={summary.tone}
    data-testid='task-graph-node'
    style={{ left: node.x, top: node.y, width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT }}
    title={`#${summary.shortId} · ${node.task.subject} · ${metaLine(summary, node.task)}`}
    aria-label={`${node.task.subject} · ${summary.toolLabel ?? summary.ownerActivity ?? summary.label}`}
    onClick={onSelect}
    onKeyDown={(event) => activateOnKey(event, onSelect)}
  >
    <span className={styles.title}>{node.task.subject}</span>
    <span className={styles.meta} title={`#${summary.shortId} · ${metaLine(summary, node.task)}`}>
      <span className={styles.state}>
        <span aria-hidden data-team-dot='' className={styles.rowDot} />
        {summary.toolLabel ?? summary.ownerActivity ?? summary.label}
      </span>
      <span className={styles.byline}>{summary.owner ?? '#' + summary.shortId}</span>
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
      data-team-tone='done'
      data-testid='task-graph-fold'
      style={{ left: node.x, top: node.y, width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT }}
      aria-label={label}
      onClick={onExpand}
      onKeyDown={(event) => activateOnKey(event, onExpand)}
    >
      <span className={styles.title}>
        <span aria-hidden className={styles.rowDot} data-team-dot='' />
        {label}
      </span>
      <span className={styles.meta}>{t('team.efficiency.graph.expandFold', { defaultValue: 'Show them' })}</span>
    </div>
  );
};

/**
 * Task dependency graph. Draws HTML nodes over an SVG edge layer, laid out by the pure
 * `buildTaskGraph`. Standalone tasks share the same interactive cards as linked tasks.
 */
const TaskGraphView: React.FC<Props> = ({ tasks, describe, toneLabels, onSelect }) => {
  const { t } = useTranslation();
  const labels = {
    ...toneLabels,
    testing: t('team.efficiency.memberState.testing'),
    stalled: t('team.efficiency.memberState.stalled'),
  };
  const markerId = useId().replace(/:/g, '');
  const [showFinished, setShowFinished] = useState(false);
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => new Set());

  const scroller = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  useLayoutEffect(() => {
    const panel = scroller.current;
    if (!panel) return;
    const measure = () => setColumns(graphColumns(panel.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(
    () => buildTaskGraph(tasks, { showFinished, expandedFolds, columns }),
    [tasks, showFinished, expandedFolds, columns]
  );
  const summaries = useMemo(() => {
    const map = new Map<string, TaskSummary>();
    for (const node of layout.nodes) if (node.kind === 'task') map.set(node.id, describe(node.task));
    return map;
  }, [layout, describe]);

  const hasDrawing = layout.nodes.length > 0;
  return (
    <div className={styles.root} data-testid='task-graph'>
      <div className={styles.toolbar}>
        <ul className={styles.legend} aria-label={t('team.efficiency.graph.legend', { defaultValue: 'Legend' })}>
          {LEGEND_ORDER.map((tone) => (
            <li key={tone} className={styles.legendItem} data-team-tone={tone}>
              <span className={styles.legendDot} />
              {labels[tone]}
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

      <div className={styles.scroller} ref={scroller}>
        {hasDrawing ? (
          <div className={styles.canvas} style={{ width: layout.width, height: layout.height }}>
            <svg className={styles.edges} width={layout.width} height={layout.height} aria-hidden='true'>
              <defs>
                {LEGEND_ORDER.map((tone) => (
                  <marker
                    key={tone}
                    id={`${markerId}-${tone}`}
                    data-team-tone={tone}
                    viewBox='0 0 8 8'
                    refX='7'
                    refY='4'
                    markerWidth='6'
                    markerHeight='6'
                    orient='auto'
                  >
                    <path d='M0,0 L8,4 L0,8 z' className={styles.arrow} />
                  </marker>
                ))}
              </defs>
              {layout.edges.map((edge) => {
                // The dependency determines the arrow colour. Folded nodes contain finished tasks only.
                const source = summaries.get(edge.from)?.tone;
                const tone = !edge.open ? 'done' : source === 'testing' ? 'running' : (source ?? 'waiting');
                return (
                  <path
                    key={edge.id}
                    d={edgePath(edge)}
                    className={styles.edge}
                    data-team-tone={tone}
                    markerEnd={`url(#${markerId}-${tone})`}
                    data-open={edge.open}
                  />
                );
              })}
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
          <div className={styles.empty}>{t('team.efficiency.graph.empty', { defaultValue: 'No open tasks.' })}</div>
        )}
      </div>
    </div>
  );
};

export default TaskGraphView;
