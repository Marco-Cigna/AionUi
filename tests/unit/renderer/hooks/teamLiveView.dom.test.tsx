/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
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
