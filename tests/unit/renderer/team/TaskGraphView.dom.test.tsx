/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ITeamTaskItem } from '@/common/types/team/teamTypes';
import type { TaskTone } from '@/renderer/pages/team/efficiency/teamBoardState';
import TaskGraphView from '@/renderer/pages/team/efficiency/graph/TaskGraphView';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const labels = {
  blocked: 'Blocked',
  ready: 'Ready',
  running: 'Running',
  waiting: 'Waiting',
  review: 'Review',
  done: 'Done',
};
const task = (id: string, blocked_by: string[] = []): ITeamTaskItem => ({
  id,
  team_id: 'team',
  subject: id,
  blocked_by,
  blocks: [],
  status: id === 'done' ? 'completed' : 'in_progress',
  created_at: 1,
  updated_at: 1,
});

describe('dependency colours', () => {
  it.each([
    ['done', 'done', 'false'],
    ['stalled', 'stalled', 'true'],
    ['testing', 'running', 'true'],
    ['running', 'running', 'true'],
    ['blocked', 'blocked', 'true'],
  ] as const)('uses the %s prerequisite for both line and arrow, independent of its target', (source, tone, open) => {
    const { container } = render(
      <TaskGraphView
        tasks={[task(source), task('review', [source])]}
        toneLabels={labels}
        describe={({ id }) => ({ tone: id as TaskTone, label: id, shortId: id })}
        onSelect={vi.fn()}
      />
    );
    const edge = container.querySelector('path[data-open]');
    expect(edge).toHaveAttribute('data-team-tone', tone);
    expect(edge).toHaveAttribute('data-open', open);
    expect(edge?.getAttribute('marker-end')).toBe(
      'url(#' + container.querySelector(`marker[data-team-tone="${tone}"]`)?.id + ')'
    );
  });
});

const describeTask = ({ id }: ITeamTaskItem) => ({
  tone: 'running' as const,
  label: 'Running',
  shortId: id,
  owner: 'Codex 3',
});

describe('standalone graph cards', () => {
  it('opens a standalone card with the same pointer and keyboard controls as connected work', () => {
    const select = vi.fn();
    const solo = task('Review');
    const { container, getByRole } = render(
      <TaskGraphView
        tasks={[task('a'), task('b', ['a']), solo]}
        toneLabels={labels}
        describe={describeTask}
        onSelect={select}
      />
    );
    const card = getByRole('button', { name: 'Review · Running' });
    expect(card).toHaveAttribute('data-testid', 'task-graph-node');
    expect(container.querySelectorAll('path[data-open]')).toHaveLength(1);
    fireEvent.click(card);
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(select.mock.calls).toEqual([[solo], [solo]]);
  });

  it('draws a graph with no links and keeps completed cards hidden until requested', () => {
    const { container, getByText, getAllByTestId } = render(
      <TaskGraphView
        tasks={[task('Review'), task('done')]}
        toneLabels={labels}
        describe={describeTask}
        onSelect={vi.fn()}
      />
    );
    expect(getAllByTestId('task-graph-node')).toHaveLength(1);
    fireEvent.click(getByText('team.efficiency.graph.showAll'));
    expect(getAllByTestId('task-graph-node')).toHaveLength(2);
    expect(container.querySelector('path[data-open]')).toBeNull();
  });
});
