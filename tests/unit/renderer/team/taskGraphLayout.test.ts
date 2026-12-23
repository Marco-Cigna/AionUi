/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import type { ITeamTaskItem } from '@/common/types/team/teamTypes';
import {
  buildTaskGraph,
  countCrossings,
  foldIdFor,
  GRAPH_FOLD_FAN_IN,
  GRAPH_NODE_HEIGHT,
  GRAPH_NODE_WIDTH,
  graphColumns,
  type GraphTaskNode,
} from '@/renderer/pages/team/efficiency/graph/taskGraphLayout';

let clock = 0;
const task = (id: string, over: Partial<ITeamTaskItem> = {}): ITeamTaskItem => {
  clock += 1;
  return {
    id,
    team_id: 'team',
    subject: id,
    status: 'pending',
    blocked_by: [],
    blocks: [],
    created_at: clock,
    updated_at: clock,
    ...over,
  };
};

const node = (layout: ReturnType<typeof buildTaskGraph>, id: string) =>
  layout.nodes.find((item): item is GraphTaskNode => item.kind === 'task' && item.id === id);

describe('task graph: what is drawn', () => {
  it('hides unrelated finished tasks by default and counts them', () => {
    const tasks = [task('done', { status: 'completed' }), task('a'), task('b', { blocked_by: ['a'] })];
    const layout = buildTaskGraph(tasks, { showFinished: false });
    expect(layout.nodes.map((item) => item.id)).toEqual(['a', 'b']);
    expect(layout.hiddenFinished).toBe(1);
  });

  it('includes finished tasks when asked to show everything', () => {
    const tasks = [task('done', { status: 'completed' }), task('b', { blocked_by: ['done'] })];
    const layout = buildTaskGraph(tasks, { showFinished: true });
    expect(layout.nodes.map((item) => item.id).toSorted()).toEqual(['b', 'done']);
    expect(layout.hiddenFinished).toBe(0);
  });

  it('keeps the direct finished prerequisites of open work in the default view', () => {
    const history = task('history', { status: 'completed' });
    const required = task('required', { status: 'completed', blocked_by: [history.id] });
    const active = task('active', { blocked_by: [required.id] });
    const layout = buildTaskGraph([history, required, active], { showFinished: false });
    expect(layout.nodes.map((item) => item.id)).toEqual(['required', 'active']);
    expect(layout.edges).toMatchObject([{ from: 'required', to: 'active', open: false }]);
    expect(layout.hiddenFinished).toBe(1);
  });

  it('places standalone cards below the dependency paths, running work first', () => {
    const tasks = [
      task('lonely'),
      task('busy', { status: 'in_progress' }),
      task('a'),
      task('b', { blocked_by: ['a'] }),
    ];
    const layout = buildTaskGraph(tasks, { showFinished: false });
    expect(layout.nodes.map((item) => item.id)).toEqual(['a', 'b', 'busy', 'lonely']);
    expect(node(layout, 'busy')!.y).toBeGreaterThan(node(layout, 'a')!.y + GRAPH_NODE_HEIGHT);
    expect(layout.edges.map((edge) => edge.id)).toEqual(['a->b']);
  });

  it('ignores deleted tasks and links to tasks that are not loaded', () => {
    const tasks = [task('gone', { status: 'deleted' }), task('a', { blocked_by: ['gone', 'never-loaded'] })];
    const layout = buildTaskGraph(tasks, { showFinished: true });
    expect(layout.nodes.map((item) => item.id)).toEqual(['a']);
    expect(layout.edges).toEqual([]);
  });

  it('fits independent cards to the panel and wraps without clipping the final row', () => {
    const tasks = [task('a'), task('b'), task('c')];
    const layout = buildTaskGraph(tasks, { showFinished: false, columns: graphColumns(550) });
    const [first, second, third] = layout.nodes;
    expect(second.x).toBeGreaterThan(first.x + GRAPH_NODE_WIDTH);
    expect(third.y).toBeGreaterThan(first.y + GRAPH_NODE_HEIGHT);
    expect(layout.height).toBeGreaterThan(third.y + GRAPH_NODE_HEIGHT);
  });

  it('keeps a narrow graph with only standalone tasks in one column', () => {
    const layout = buildTaskGraph([task('a'), task('b')], { showFinished: false, columns: graphColumns(170) });
    expect(layout.nodes[0].x).toBe(layout.nodes[1].x);
    expect(layout.nodes[0].y).toBeLessThan(layout.nodes[1].y);
    expect(layout.width).toBeGreaterThan(GRAPH_NODE_WIDTH);
  });
});

describe('task graph: layout', () => {
  it('places prerequisites to the left of the tasks that depend on them', () => {
    const tasks = [task('a'), task('b', { blocked_by: ['a'] }), task('c', { blocked_by: ['b'] })];
    const layout = buildTaskGraph(tasks, { showFinished: false });
    expect(node(layout, 'a')!.x).toBeLessThan(node(layout, 'b')!.x);
    expect(node(layout, 'b')!.x).toBeLessThan(node(layout, 'c')!.x);
  });

  it('marks links from unfinished prerequisites as open and finished ones as closed', () => {
    const tasks = [task('done', { status: 'completed' }), task('open'), task('c', { blocked_by: ['done', 'open'] })];
    const layout = buildTaskGraph(tasks, { showFinished: true });
    const openness = Object.fromEntries(layout.edges.map((edge) => [edge.from, edge.open]));
    expect(openness).toEqual({ done: false, open: true });
  });

  it('spreads several links leaving one task across its side', () => {
    const tasks = [task('a'), task('b', { blocked_by: ['a'] }), task('c', { blocked_by: ['a'] })];
    const layout = buildTaskGraph(tasks, { showFinished: false });
    const offsets = layout.edges.map((edge) => edge.y1 - node(layout, 'a')!.y);
    expect(new Set(offsets).size).toBe(2);
    expect(offsets.every((offset) => offset > 0 && offset < GRAPH_NODE_HEIGHT)).toBe(true);
  });

  it('orders rows so that crossing links are untangled', () => {
    // Created so that naive creation order crosses: a1 feeds b2 and a2 feeds b1.
    const tasks = [task('a1'), task('a2'), task('b1', { blocked_by: ['a2'] }), task('b2', { blocked_by: ['a1'] })];
    const layout = buildTaskGraph(tasks, { showFinished: false });
    expect(countCrossings(layout)).toBe(0);
  });

  it('survives a dependency cycle without hanging or dropping tasks', () => {
    const tasks = [task('x', { blocked_by: ['y'] }), task('y', { blocked_by: ['x'] })];
    const layout = buildTaskGraph(tasks, { showFinished: false });
    expect(layout.nodes.map((item) => item.id).toSorted()).toEqual(['x', 'y']);
  });
});

describe('task graph: folding finished prerequisites', () => {
  const fanIn = (count: number) => {
    const leaves = Array.from({ length: count }, (_, index) => task(`leaf${index}`, { status: 'completed' }));
    const target = task('target', { status: 'in_progress', blocked_by: leaves.map((leaf) => leaf.id) });
    return [...leaves, target];
  };

  it('folds the finished leaf prerequisites of a task with a large fan-in', () => {
    const layout = buildTaskGraph(fanIn(GRAPH_FOLD_FAN_IN + 2), { showFinished: true });
    const fold = layout.nodes.find((item) => item.kind === 'fold');
    expect(fold?.kind === 'fold' && fold.taskIds.length).toBe(GRAPH_FOLD_FAN_IN + 2);
    expect(layout.nodes.filter((item) => item.kind === 'task').map((item) => item.id)).toEqual(['target']);
  });

  it('keeps every prerequisite visible at or below the fan-in limit', () => {
    const layout = buildTaskGraph(fanIn(GRAPH_FOLD_FAN_IN), { showFinished: true });
    expect(layout.nodes.some((item) => item.kind === 'fold')).toBe(false);
    expect(layout.nodes).toHaveLength(GRAPH_FOLD_FAN_IN + 1);
  });

  it('unfolds when the user expands the fold', () => {
    const layout = buildTaskGraph(fanIn(GRAPH_FOLD_FAN_IN + 2), {
      showFinished: true,
      expandedFolds: new Set([foldIdFor('target')]),
    });
    expect(layout.nodes.some((item) => item.kind === 'fold')).toBe(false);
    expect(layout.nodes).toHaveLength(GRAPH_FOLD_FAN_IN + 3);
  });

  it('does not fold a finished prerequisite that other tasks also depend on', () => {
    const tasks = fanIn(GRAPH_FOLD_FAN_IN + 2);
    tasks.push(task('other', { blocked_by: ['leaf0'] }));
    const layout = buildTaskGraph(tasks, { showFinished: true });
    expect(layout.nodes.some((item) => item.id === 'leaf0')).toBe(true);
  });
});
