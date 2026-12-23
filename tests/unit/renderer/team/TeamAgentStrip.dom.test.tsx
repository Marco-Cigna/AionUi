/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ITeamSlotWork, TeamAssistant, ITeamTaskItem } from '@/common/types/team/teamTypes';
import TeamAgentStrip from '@/renderer/pages/team/efficiency/board/TeamAgentStrip';

vi.mock('@/renderer/pages/team/hooks/TeamTabsContext', () => ({ useTeamTabs: () => ({ addAssistant: vi.fn() }) }));
vi.mock('@/renderer/pages/team/components/memberPicker/TeamAddMemberPopover', () => ({
  default: ({ children }: { children: React.ReactElement }) => children,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { time?: string; defaultValue?: string }) =>
      options?.time ? 'Retry ' + options.time : (options?.defaultValue ?? key),
  }),
}));

const worker: TeamAssistant = {
  slot_id: 'w',
  conversation_id: 'c',
  assistant_name: 'Research-Claude',
  assistant_backend: 'claude',
  role: 'teammate',
  model: 'sonnet',
  status: 'idle',
  context_reset: { supported: true, availability: 'ready' },
};
const now = new Date(2026, 0, 2, 9).getTime();
const props = {
  workers: [worker],
  now,
  memberStatuses: new Map(),
  slotWorkBySlot: {},
  openTasksById: new Map(),
  assignmentsByOwner: new Map(),
  stalledSlots: new Set<string>(),
  locks: [],
  usageBySlot: new Map(),
  busyAction: null,
  memberOpsDisabled: false,
  onInspectWorker: vi.fn(),
  onSelectTask: vi.fn(),
  onSleepWorker: vi.fn(),
};

describe('TeamAgentStrip', () => {
  it('keeps every worker accessible and shows model details when no task is available', () => {
    const workers = Array.from({ length: 18 }, (_, i) => ({
      ...worker,
      slot_id: String(i),
      assistant_name: 'Worker ' + i,
    }));
    render(<TeamAgentStrip {...props} workers={workers} />);
    expect(screen.getAllByText('claude · sonnet')).toHaveLength(18);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Worker 17' }), { key: 'Enter' });
    expect(props.onInspectWorker).toHaveBeenCalledWith(workers[17]);
  });

  it('retains an actionable task and the full retry description when a worker reaches quota', () => {
    const task = {
      id: 't',
      team_id: 'team',
      subject: 'Verify the route',
      status: 'in_progress',
      blocked_by: [],
      blocks: [],
      created_at: now,
      updated_at: now,
    };
    const work = { quota_retry_at_ms: now + 60000 } as ITeamSlotWork;
    render(
      <TeamAgentStrip
        {...props}
        memberStatuses={new Map([['w', 'quota']])}
        slotWorkBySlot={{ w: work }}
        assignmentsByOwner={new Map([['w', [task]]])}
      />
    );
    const retry = screen.getByTitle(/^Retry /);
    expect(retry.title).toBe('Retry ' + retry.textContent);
    fireEvent.click(screen.getByRole('button', { name: task.subject }));
    expect(props.onSelectTask).toHaveBeenCalledWith(task);
  });

  it('keeps the add action available with an empty roster', () => {
    render(<TeamAgentStrip {...props} workers={[]} />);
    expect(screen.getByTestId('team-board-add-member')).toHaveTextContent('Add member');
  });
});

it('expands the selected agent without opening another session or stealing task clicks', () => {
  const toggle = vi.fn();
  const select = vi.fn();
  const task = { id: 't', subject: 'Verify results' };
  render(
    <TeamAgentStrip
      {...props}
      onSelectTask={select}
      assignmentsByOwner={new Map([['w', [task as ITeamTaskItem]]])}
      onToggleDetails={toggle}
      expandedSlot='w'
    />
  );
  const name = screen.getByRole('button', { name: worker.assistant_name });
  expect(name.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(name);
  expect(toggle).toHaveBeenCalledWith('w');
  fireEvent.click(screen.getByText('Verify results'));
  expect(select).toHaveBeenCalledWith(task);
  expect(toggle).toHaveBeenCalledTimes(1);
});

it('labels active tools and keeps stalled work distinct', () => {
  const tools = new Map([['w', { current: 'edit' as const }]]);
  const { rerender } = render(
    <TeamAgentStrip {...props} workerTools={tools} memberStatuses={new Map([['w', 'active']])} />
  );
  expect(screen.getByText('team.tools.edit')).toBeTruthy();
  rerender(<TeamAgentStrip {...props} workerTools={tools} stalledSlots={new Set(['w'])} />);
  expect(screen.getByText('Stalled')).toBeTruthy();
});
