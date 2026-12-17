/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { ITeamMailboxMessage, ITeamTaskItem } from '@/common/types/team/teamTypes';
import {
  ACTIVITY_FALLBACK_LANE,
  buildActivityItems,
  isSystemMessage,
  mergeActivityTasks,
  orderActivityLanes,
  pinOpenTasks,
  resolveMessageLane,
  resolveTaskLane,
  sortActivityItems,
  type ActivityItem,
  type ActivityLane,
} from '@/renderer/pages/team/activity/activityTypes';

const msg = (over: Partial<ITeamMailboxMessage> = {}): ITeamMailboxMessage => ({
  id: 'm1',
  team_id: 't1',
  from_agent_id: 'lead',
  to_agent_id: 'a1',
  msg_type: 'message',
  content: 'hi',
  files: [],
  read: false,
  created_at: 1000,
  ...over,
});

const task = (over: Partial<ITeamTaskItem> = {}): ITeamTaskItem => ({
  id: 'tk1',
  team_id: 't1',
  subject: 's',
  status: 'pending',
  owner: 'a1',
  blocked_by: [],
  blocks: [],
  created_at: 1000,
  updated_at: 1000,
  ...over,
});

describe('activity task paging', () => {
  it('includes older open work without loading unrelated finished history', () => {
    const open = task();
    const old = task({ id: 'old', status: 'completed' });
    expect(mergeActivityTasks([], [open, old])).toEqual([open]);
  });

  it('keeps one current task as paging and board updates arrive in either order', () => {
    const open = task();
    const done = { ...open, status: 'completed' as const, updated_at: open.updated_at + 1 };
    expect(mergeActivityTasks([done], [open])).toEqual([done]);
    expect(mergeActivityTasks([open], [done])).toEqual([done]);
  });
});

describe('activity lane positioning', () => {
  const known = new Set(['lead', 'a1', 'a2']);

  it('routes a message to its recipient lane', () => {
    expect(resolveMessageLane(msg({ to_agent_id: 'a2' }), known)).toBe('a2');
  });

  it('routes a broadcast message to the sender lane', () => {
    expect(resolveMessageLane(msg({ from_agent_id: 'lead', to_agent_id: '*' }), known)).toBe('lead');
  });

  it('routes a task to its owner lane', () => {
    expect(resolveTaskLane(task({ owner: 'a2' }), known)).toBe('a2');
  });

  it('falls back for user recipient, missing owner, and removed member', () => {
    expect(resolveMessageLane(msg({ to_agent_id: 'user' }), known)).toBe(ACTIVITY_FALLBACK_LANE);
    expect(resolveTaskLane(task({ owner: undefined }), known)).toBe(ACTIVITY_FALLBACK_LANE);
    expect(resolveTaskLane(task({ owner: 'removed-slot' }), known)).toBe(ACTIVITY_FALLBACK_LANE);
    expect(resolveMessageLane(msg({ to_agent_id: 'removed-slot' }), known)).toBe(ACTIVITY_FALLBACK_LANE);
  });
});

describe('activity sorting', () => {
  const items: ActivityItem[] = [
    { kind: 'message', id: 'b', laneSlotId: 'a1', createdAt: 100, message: msg({ id: 'b', created_at: 100 }) },
    { kind: 'message', id: 'a', laneSlotId: 'a1', createdAt: 100, message: msg({ id: 'a', created_at: 100 }) },
    { kind: 'task', id: 'c', laneSlotId: 'a1', createdAt: 200, task: task({ id: 'c', created_at: 200 }) },
  ];

  it('sorts desc by createdAt with id as a stable tiebreak', () => {
    const sorted = sortActivityItems(items, 'desc');
    expect(sorted.map((i) => i.id)).toEqual(['c', 'b', 'a']);
  });

  it('sorts asc by createdAt with id as a stable tiebreak', () => {
    const sorted = sortActivityItems(items, 'asc');
    expect(sorted.map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('buildActivityItems merges messages and tasks with positioning', () => {
    const built = buildActivityItems(
      [msg({ id: 'm1', to_agent_id: 'a1', created_at: 10 })],
      [task({ id: 'tk1', owner: 'a2', created_at: 20 })],
      new Set(['a1', 'a2']),
      'desc'
    );
    expect(built.map((i) => i.id)).toEqual(['tk1', 'm1']);
    expect(built.find((i) => i.id === 'm1')?.laneSlotId).toBe('a1');
    expect(built.find((i) => i.id === 'tk1')?.laneSlotId).toBe('a2');
  });
});

describe('activity system messages', () => {
  it('treats automated notices from the system sender as system messages', () => {
    expect(isSystemMessage(msg({ from_agent_id: 'system', content: 'Check 1 passed' }))).toBe(true);
    expect(isSystemMessage(msg({ msg_type: 'idle_notification' }))).toBe(true);
  });

  it('keeps messages between members visible', () => {
    expect(isSystemMessage(msg({ from_agent_id: 'lead' }))).toBe(false);
  });
});

describe('activity open-task pinning', () => {
  const item = (id: string, status: ITeamTaskItem['status']): ActivityItem => ({
    kind: 'task',
    id,
    laneSlotId: 'a1',
    createdAt: 1,
    task: task({ id, status }),
  });
  const note: ActivityItem = { kind: 'message', id: 'm', laneSlotId: 'a1', createdAt: 2, message: msg() };

  it('pins open tasks on top with in-progress work first', () => {
    const { pinned, rest } = pinOpenTasks([
      note,
      item('p', 'pending'),
      item('done', 'completed'),
      item('run', 'in_progress'),
    ]);
    expect(pinned.map((i) => i.id)).toEqual(['run', 'p']);
    expect(rest.map((i) => i.id)).toEqual(['m', 'done']);
  });

  it('pins nothing when a lane has no open tasks', () => {
    expect(pinOpenTasks([note, item('done', 'completed')]).pinned).toEqual([]);
  });
});

const lane = (slotId: string, over: Partial<ActivityLane> = {}): ActivityLane => ({
  slotId,
  name: slotId,
  color: '#111',
  isFallback: false,
  ...over,
});

describe('activity lane order', () => {
  const lanes = [
    lane('quiet'),
    lane('busy'),
    lane(ACTIVITY_FALLBACK_LANE, { isFallback: true }),
    lane('lead', { isLeader: true }),
  ];
  const counts = new Map([
    ['quiet', 1],
    ['busy', 9],
    [ACTIVITY_FALLBACK_LANE, 50],
    ['lead', 0],
  ]);

  it('puts the Lead first, then the busiest lanes, and the fallback lane last', () => {
    expect(orderActivityLanes(lanes, counts).map((l) => l.slotId)).toEqual([
      'lead',
      'busy',
      'quiet',
      ACTIVITY_FALLBACK_LANE,
    ]);
  });

  it('keeps a locked order when activity shifts, adding new lanes after it', () => {
    const shifted = new Map([...counts, ['quiet', 99]]);
    const order = orderActivityLanes([...lanes, lane('new')], shifted, ['lead', 'busy', 'quiet']);
    expect(order.map((l) => l.slotId)).toEqual(['lead', 'busy', 'quiet', 'new', ACTIVITY_FALLBACK_LANE]);
  });
});
