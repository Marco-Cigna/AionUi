/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import type { IResponseMessage } from '@/common/adapter/ipcBridge';
import { useToolActivity } from '@/renderer/pages/team/efficiency/board/performance/useToolActivity';
const stream = vi.hoisted(() => ({ listen: vi.fn(), stop: vi.fn() }));
const getPerformance = vi.hoisted(() => vi.fn());
vi.mock('@/common', () => ({
  ipcBridge: {
    team: { getPerformance: { invoke: getPerformance } },
    conversation: { responseStream: { on: stream.listen } },
  },
}));
import PerformanceView from '@/renderer/pages/team/efficiency/board/performance/PerformanceView';
import TeamActivityView from '@/renderer/pages/team/activity/TeamActivityView';
import type { TTeam } from '@/common/types/team/teamTypes';
vi.mock('@/renderer/pages/team/hooks/TeamTabsContext', () => ({
  useTeamTabs: () => ({ assistants: [{ slot_id: 'w', assistant_name: 'Ada' }], colorOf: () => '' }),
}));
vi.mock('@/renderer/pages/team/activity/useTeamActivityFeed', () => ({
  useTeamActivityFeed: () => ({
    messages: [
      {
        id: '1',
        from_agent_id: 'w',
        to_agent_id: 'lead',
        summary: 'Handoff',
        content: 'The test passed',
        created_at: 1000,
        read: true,
      },
      { id: '2', from_agent_id: 'system', to_agent_id: 'lead', content: 'Automation', created_at: 2000, read: true },
      { id: '3', from_agent_id: 'lead', to_agent_id: 'w', content: 'Ready to ship', created_at: 4000, read: true },
    ],
    tasks: [],
    hasMore: false,
  }),
}));
import { fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamLiveView as Cards, useWorkerActivity } from '@/renderer/pages/team/efficiency/TeamLiveView';
import type { TeamAssistant, ITeamTaskItem, TTeamUsageSummary } from '@/common/types/team/teamTypes';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function TeamLiveView({
  load,
  ...props
}: Omit<React.ComponentProps<typeof Cards>, 'activity' | 'stalledSlots'> & { load: () => Promise<TTeamUsageSummary> }) {
  const activity = useWorkerActivity('team', load);
  return <Cards {...props} activity={activity} stalledSlots={new Set()} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Live worker status', () => {
  const worker = {
    slot_id: 'w',
    role: 'teammate',
    assistant_name: 'Worker A',
    assistant_backend: 'claude',
  } as TeamAssistant;
  const task = { id: '1', subject: 'Test assignment', status: 'in_progress', owner: 'w' } as ITeamTaskItem;
  it('shows progress, supports inspection and refreshes only while visible', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const inspect = vi.fn();
    const select = vi.fn();
    const load = vi.fn(
      async () =>
        ({
          live_workers: { w: { phase: 'checking', check_since: 10000, queued: 2, last_progress_at: 12000 } },
        }) as TTeamUsageSummary
    );
    const { unmount } = render(
      <TeamLiveView
        assistants={[worker]}
        statuses={new Map()}
        slots={{}}
        tasks={[task]}
        inspect={inspect}
        select={select}
        load={load}
      />
    );
    expect(load).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText(/team.operations.check/);
    expect(screen.getByText(/team.efficiency.memberState.queued/).textContent).toContain('2');
    fireEvent.click(screen.getByText('Worker A'));
    fireEvent.click(screen.getByText('Test assignment'));
    expect(inspect).toHaveBeenCalledWith(worker);
    expect(select).toHaveBeenCalledWith(task);
    unmount();
    fireEvent(document, new Event('visibilitychange'));
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('keeps pending approvals visible even on a refresh failure', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    render(
      <TeamLiveView
        assistants={[worker]}
        statuses={new Map([['w', 'approval']])}
        slots={{}}
        tasks={[]}
        inspect={vi.fn()}
        select={vi.fn()}
        load={async () => {
          throw new Error('offline');
        }}
      />
    );
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('team.operations.error'));
    expect(screen.getByText('team.efficiency.memberState.approval')).toBeTruthy();
  });
});

it('renders backend utilisation on first view without a foreground sampling period', async () => {
  const usage = {
    worker_time: {
      active_ms: 1200000,
      observed_ms: 1800000,
      by_slot: { w: { work: 894000, checks: 186000, ready: 120000 }, other: { quota: 1200000 } },
    },
    recent_turns: [],
  } as unknown as TTeamUsageSummary;
  const timing = { count: 2, median: 10000, p95: 12000, mean: 10000 };
  getPerformance.mockImplementation(async ({ hours }) => ({
    hours,
    as_of: 10000,
    recording_since: 10000,
    completed: hours === 1 ? 501 : 999,
    estimated: 3,
    incidents: 1,
    capacity_windows: 2,
    cycle: timing,
    active: timing,
    pickup: timing,
    response: timing,
    dispatch: timing,
    assignments: 2,
    unobserved: 1000,
    phases: {},
    worker_time: usage.worker_time,
    resources: [],
    harnesses: [
      { lead: true, backend: 'codex', model: 'fixture', kind: 'test', time: timing, cancelled: 1, failed: 0 },
    ],
  }));
  render(
    <PerformanceView
      members={
        [
          { slot_id: 'w', role: 'teammate', assistant_name: 'Ada' },
          { slot_id: 'other', role: 'teammate', assistant_name: 'Sam' },
        ] as TeamAssistant[]
      }
      teamId='team'
      tasks={[]}
      activity={{ failed: false, snapshot: { teamId: 'team', usage, data: undefined, time: 10000 } }}
      display={new Map()}
      describe={() => ({ tone: 'stalled', shortId: 't', label: 'Stalled' })}
      locks={[]}
      stalled={new Set()}
      statuses={new Map()}
      select={vi.fn()}
      inspect={vi.fn()}
      draft={vi.fn()}
    />
  );
  await screen.findByText('501 team.efficiency.col.done');
  expect(screen.getByText(/team.performance.efficiency/).textContent).toContain('90%');
  expect(screen.getByText('90%')).toBeTruthy();
  expect(screen.getAllByText(/team.performance.work/).at(-1)?.textContent).toContain('74.5%');
  expect(screen.getByText(/team.performance.activeTime/).textContent).toContain('20');
  expect(screen.getAllByText(/team.performance.inactiveTime/).at(-1)?.textContent).toContain('10');
  expect(screen.getAllByText(/team.performance.unobserved/).at(-1)?.textContent).toContain('30');
  expect(screen.getByText(/team.efficiency.memberState.quota.*100%/).textContent).toContain('100%');
  expect(screen.queryByText('team.performance.sampling')).toBeNull();
  expect(screen.getByText(/team.efficiency.leadLabel/).textContent).toContain('codex');
  expect(screen.getByText('fixture')).toBeTruthy();
  const options = screen.getAllByRole('radio');
  expect(options).toHaveLength(4);
  fireEvent.click(options[3]);
  await screen.findByText('999 team.efficiency.col.done');
  expect(getPerformance).toHaveBeenLastCalledWith({ team_id: 'team', hours: 168 });
  expect(screen.queryByText('501 team.efficiency.col.done')).toBeNull();
});

it('groups resource waiters and drafts a recovery request without sending it', () => {
  const draft = vi.fn();
  const task = { id: 't', subject: 'Ship build', owner: 'w', status: 'in_progress' } as ITeamTaskItem;
  const usage = {
    live_workers: {
      w: { phase: 'checking', checks: [{ state: 'resource', resource: 'gradle', since: 1000 }], queued: 0 },
    },
    recent_turns: [],
  } as unknown as TTeamUsageSummary;
  render(
    <PerformanceView
      members={
        [
          { slot_id: 'lead', role: 'leader', conversation_id: 'x', assistant_name: 'Lead' },
          { slot_id: 'w', role: 'teammate', assistant_name: 'Ada' },
        ] as TeamAssistant[]
      }
      teamId='team'
      tasks={[task]}
      activity={{
        failed: false,
        snapshot: { teamId: 'team', usage, data: usage.live_workers, time: 11000 },
      }}
      display={new Map()}
      describe={() => ({ tone: 'stalled', shortId: 't', label: 'Stalled' })}
      locks={[{ resource: 'Gradle', holder_slot_id: 'lead', acquired_at: 500 }]}
      stalled={new Set(['t'])}
      statuses={new Map()}
      select={vi.fn()}
      inspect={vi.fn()}
      draft={draft}
    />
  );
  expect(screen.getByText('Gradle').parentElement?.querySelector('[data-team-tone=waiting]')?.textContent).toContain(
    'Ada'
  );
  expect(screen.getByText('team.efficiency.heldBy')).toBeTruthy();
  fireEvent.click(screen.getByText('team.performance.recover'));
  expect(draft).toHaveBeenCalledWith('team.performance.recoverPrompt');
});
it('shows handoffs in time order and searches full text while keeping automated messages out of the default feed', () => {
  render(<TeamActivityView team={{ id: 't' } as TTeam} />);
  expect(screen.queryByText('Automation')).toBeNull();
  expect(screen.getAllByTestId('activity-message-card')[0].getAttribute('data-message-id')).toEqual('3');
  fireEvent.change(screen.getByPlaceholderText('team.performance.search'), { target: { value: 'test passed' } });
  expect(screen.queryByText('Ready to ship')).toBeNull();
  fireEvent.click(screen.getByTestId('activity-message-expand'));
  expect(screen.getByText('The test passed')).toBeTruthy();
});

it('routes live tools by conversation, protects approval, and clears finished turns', () => {
  vi.useFakeTimers();
  try {
    let send: (frame: IResponseMessage) => void = () => {};
    stream.listen.mockImplementation((listener: typeof send) => {
      send = listener;
      return stream.stop;
    });
    const members = [
      { slot_id: 'alpha', conversation_id: 'a' },
      { slot_id: 'beta', conversation_id: 'b' },
    ] as TeamAssistant[];
    const slots = {};
    const { result, unmount } = renderHook(() =>
      useToolActivity({
        members,
        slots,
        statuses: new Map([
          ['alpha', 'active'],
          ['beta', 'approval'],
        ]),
      })
    );
    const frame: IResponseMessage = {
      type: 'tool_call',
      conversation_id: 'a',
      msg_id: 'm',
      data: { name: 'edit_file', call_id: '1', status: 'running' },
    };
    act(() => {
      send(frame);
      send({ ...frame, conversation_id: 'b' });
      send({ ...frame, conversation_id: 'unrelated' });
      vi.advanceTimersByTime(130);
    });
    expect(result.current.get('alpha')?.current).toBe('edit');
    expect(result.current.get('beta')?.current).toBeUndefined();
    expect(result.current.size).toBe(2);
    act(() => {
      send({ ...frame, type: 'finish' });
      vi.advanceTimersByTime(130);
    });
    expect(result.current.get('alpha')?.current).toBeUndefined();
    expect(result.current.get('alpha')?.last?.action).toBe('edit');
    unmount();
    expect(stream.stop).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
