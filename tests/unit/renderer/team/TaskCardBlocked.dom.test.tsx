/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ITeamTaskItem } from '@/common/types/team/teamTypes';

// Interpolating i18n stub: fills {{name}}/{{id}} so labels are assertable.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, o?: Record<string, unknown>) => {
      let s = (o?.defaultValue as string) ?? _k;
      if (o) {
        for (const [k, v] of Object.entries(o)) {
          if (k !== 'defaultValue') s = s.replace(new RegExp(`{{${k}}}`, 'g'), String(v));
        }
      }
      return s;
    },
  }),
}));

import TaskCard from '@/renderer/pages/team/activity/TaskCard';
import {
  ActivityTaskIndexProvider,
  type ActivityTaskIndex,
} from '@/renderer/pages/team/activity/ActivityTaskIndexContext';
import type { ActivityIdentityResolver } from '@/renderer/pages/team/activity/MessageCard';

const identity: ActivityIdentityResolver = { nameOf: (s) => s ?? '', colorOf: () => '#123456' };

const task: ITeamTaskItem = {
  id: 'k2',
  team_id: 't1',
  subject: 'Beta',
  status: 'pending',
  owner: undefined,
  blocked_by: ['k1'],
  blocks: [],
  created_at: 1,
  updated_at: 1,
};

const renderWith = (resolve: ActivityTaskIndex['resolve'], subject: ITeamTaskItem = task) =>
  render(
    <ActivityTaskIndexProvider value={{ resolve, highlightTask: () => false }}>
      <TaskCard task={subject} identity={identity} />
    </ActivityTaskIndexProvider>
  );

afterEach(() => cleanup());

describe('TaskCard blocked_by label', () => {
  it('shows resolved subject, not the id prefix', () => {
    renderWith((id) => (id === 'k1' ? { subject: 'Alpha', status: 'in_progress' } : undefined));
    expect(screen.getByText(/Alpha/)).toBeInTheDocument();
    expect(screen.queryByText(/k1/)).not.toBeInTheDocument();
  });

  it('falls back to short id when unresolved', () => {
    renderWith(() => undefined);
    expect(screen.getByText(/k1/)).toBeInTheDocument();
  });

  it('exposes the full label via title so long names are not lost when truncated', () => {
    const long = 'Delete team/poems files (小码) and confirm nothing else changed under the directory';
    renderWith((id) => (id === 'k1' ? { subject: long, status: 'pending' } : undefined));
    const labelEl = screen.getByText(new RegExp('Delete team/poems files'));
    expect(labelEl).toHaveAttribute('title');
    expect(labelEl.className).toContain('truncate');
  });

  it('hides finished prerequisites and counts them next to the open ones', () => {
    const twoDeps = { ...task, blocked_by: ['k1', 'k0'] };
    renderWith(
      (id) => (id === 'k1' ? { subject: 'Alpha', status: 'completed' } : { subject: 'Gamma', status: 'pending' }),
      twoDeps
    );
    expect(screen.queryByText(/Alpha/)).not.toBeInTheDocument();
    expect(screen.getByText(/Gamma/)).toBeInTheDocument();
    expect(screen.getByTestId('activity-task-prereqs-done')).toHaveTextContent('1 of 2 prerequisites done');
  });

  it('shows no dependency row once every prerequisite is finished', () => {
    renderWith(() => ({ subject: 'Alpha', status: 'completed' }));
    expect(screen.queryByText(/blocked by/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('activity-task-prereqs-done')).not.toBeInTheDocument();
  });
});
