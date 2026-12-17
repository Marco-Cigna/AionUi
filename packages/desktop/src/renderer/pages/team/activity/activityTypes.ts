/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ITeamMailboxMessage, ITeamTaskItem } from '@/common/types/team/teamTypes';

/** Lane bucket for items that have no resolvable member (owner/recipient is
 * null, the special "user"/"*" identity, or a removed member). */
export const ACTIVITY_FALLBACK_LANE = '__activity_fallback__';

/** The synthetic "user/external" identity used by mailbox rows. */
export const ACTIVITY_USER_IDENTITY = 'user';

/** Broadcast recipient marker used by team_send_message(to="*"). */
export const ACTIVITY_BROADCAST_TARGET = '*';

/** Sender id the backend uses for automated notices such as check results. */
export const ACTIVITY_SYSTEM_SENDER = 'system';

export type ActivitySortDirection = 'desc' | 'asc';

/** A rendered lane/column: a team member or the shared fallback bucket. */
export type ActivityLane = {
  slotId: string;
  name: string;
  color: string;
  isFallback: boolean;
  /** Assistant backend for the column-header icon (absent on the fallback lane). */
  backend?: string;
  /** Optional custom assistant icon override. */
  icon?: string;
  /** Conversation id, enabling preset-aware avatars in the header. */
  conversationId?: string;
  /** The team Lead's lane, which always comes first. */
  isLeader?: boolean;
};

/** A unified, lane-positioned activity entry (message or task). */
export type ActivityItem =
  | { kind: 'message'; id: string; laneSlotId: string; createdAt: number; message: ITeamMailboxMessage }
  | { kind: 'task'; id: string; laneSlotId: string; createdAt: number; task: ITeamTaskItem };

/** True when a message is a broadcast to the whole team (to="*"). */
export const isBroadcastMessage = (message: ITeamMailboxMessage): boolean =>
  message.to_agent_id === ACTIVITY_BROADCAST_TARGET;

/**
 * Resolves the swimlane/column a message belongs to.
 *
 * Messages sit in their recipient's lane. Broadcasts (to="*") have no single
 * recipient, so they sit in the sender's lane. Anything targeting "user", a
 * missing slot, or a removed member falls back to the shared "unassigned /
 * external" lane so no item is ever dropped.
 */
export const resolveMessageLane = (message: ITeamMailboxMessage, knownSlots: ReadonlySet<string>): string => {
  const target = isBroadcastMessage(message) ? message.from_agent_id : message.to_agent_id;
  if (target && target !== ACTIVITY_USER_IDENTITY && knownSlots.has(target)) {
    return target;
  }
  return ACTIVITY_FALLBACK_LANE;
};

/**
 * Resolves the swimlane/column a task belongs to (its owner's lane), falling
 * back for unassigned tasks and tasks owned by a removed member.
 */
export const resolveTaskLane = (task: ITeamTaskItem, knownSlots: ReadonlySet<string>): string => {
  const owner = task.owner;
  if (owner && owner !== ACTIVITY_USER_IDENTITY && knownSlots.has(owner)) {
    return owner;
  }
  return ACTIVITY_FALLBACK_LANE;
};

export const messageToActivityItem = (message: ITeamMailboxMessage, knownSlots: ReadonlySet<string>): ActivityItem => ({
  kind: 'message',
  id: message.id,
  laneSlotId: resolveMessageLane(message, knownSlots),
  createdAt: message.created_at,
  message,
});

export const taskToActivityItem = (task: ITeamTaskItem, knownSlots: ReadonlySet<string>): ActivityItem => ({
  kind: 'task',
  id: task.id,
  laneSlotId: resolveTaskLane(task, knownSlots),
  createdAt: task.created_at,
  task,
});

/**
 * Builds the unified item list from message/task maps, positioned into lanes
 * and sorted by `created_at` with `id` as a stable secondary key so ordering
 * is deterministic regardless of WS arrival order.
 */
export const buildActivityItems = (
  messages: ReadonlyArray<ITeamMailboxMessage>,
  tasks: ReadonlyArray<ITeamTaskItem>,
  knownSlots: ReadonlySet<string>,
  direction: ActivitySortDirection
): ActivityItem[] => {
  const items: ActivityItem[] = [
    ...messages.map((message) => messageToActivityItem(message, knownSlots)),
    ...tasks.map((task) => taskToActivityItem(task, knownSlots)),
  ];
  return sortActivityItems(items, direction);
};

/** Stable sort by `createdAt` (respecting direction) then `id` as tiebreak. */
export const sortActivityItems = (
  items: ReadonlyArray<ActivityItem>,
  direction: ActivitySortDirection
): ActivityItem[] => {
  const factor = direction === 'asc' ? 1 : -1;
  return [...items].toSorted((a, b) => {
    if (a.createdAt !== b.createdAt) return (a.createdAt - b.createdAt) * factor;
    return a.id < b.id ? -factor : a.id > b.id ? factor : 0;
  });
};

/** Terminal task statuses hidden by default in the activity view. */
export const isTerminalTaskStatus = (status: string): boolean => status === 'completed' || status === 'deleted';

/** Include open work outside the loaded history page while keeping finished history paginated. */
export const mergeActivityTasks = (page: ITeamTaskItem[], board: ITeamTaskItem[]): ITeamTaskItem[] => {
  const merged = new Map(page.map((task) => [task.id, task]));
  for (const task of board) {
    const loaded = merged.get(task.id);
    if (loaded ? task.updated_at > loaded.updated_at : !isTerminalTaskStatus(task.status)) {
      merged.set(task.id, task);
    }
  }
  return [...merged.values()];
};

/** System message types hidden by default in the activity view. */
export const isSystemMessageType = (msgType: string): boolean =>
  msgType === 'idle_notification' || msgType === 'shutdown_request';

/** Automated messages hidden by default: idle and shutdown notices, and anything sent by "system". */
export const isSystemMessage = (message: ITeamMailboxMessage): boolean =>
  isSystemMessageType(message.msg_type) || message.from_agent_id === ACTIVITY_SYSTEM_SENDER;

const OPEN_TASK_ORDER: Record<string, number> = { in_progress: 0, pending: 1 };

/**
 * Splits a lane's items so open tasks can be pinned on top: in-progress before pending, each
 * group in feed order. Everything else keeps the feed order below them.
 */
export const pinOpenTasks = (items: ReadonlyArray<ActivityItem>): { pinned: ActivityItem[]; rest: ActivityItem[] } => {
  const pinned: ActivityItem[] = [];
  const rest: ActivityItem[] = [];
  for (const item of items) {
    if (item.kind === 'task' && !isTerminalTaskStatus(item.task.status)) pinned.push(item);
    else rest.push(item);
  }
  const rank = (item: ActivityItem) => (item.kind === 'task' ? (OPEN_TASK_ORDER[item.task.status] ?? 2) : 2);
  return { pinned: pinned.toSorted((a, b) => rank(a) - rank(b)), rest };
};

/** Lane groups in display order: the Lead, the other members, then the fallback lane. */
const laneGroup = (lane: ActivityLane): number => (lane.isFallback ? 2 : lane.isLeader ? 0 : 1);

/**
 * Lane order: the Lead first, then the busiest lanes, the fallback lane last. Once `locked`
 * holds an order it wins, so lanes do not jump around as activity arrives; lanes it does not
 * know yet go after the known ones, busiest first.
 */
export const orderActivityLanes = (
  lanes: ReadonlyArray<ActivityLane>,
  counts: ReadonlyMap<string, number>,
  locked?: ReadonlyArray<string> | null
): ActivityLane[] => {
  const lockedIndex = new Map((locked ?? []).map((slotId, index) => [slotId, index] as const));
  return lanes
    .map((lane, index) => ({ lane, index }))
    .toSorted((a, b) => {
      const byGroup = laneGroup(a.lane) - laneGroup(b.lane);
      if (byGroup !== 0) return byGroup;
      const lockedA = lockedIndex.get(a.lane.slotId);
      const lockedB = lockedIndex.get(b.lane.slotId);
      if (lockedA !== undefined || lockedB !== undefined) {
        if (lockedA === undefined) return 1;
        if (lockedB === undefined) return -1;
        return lockedA - lockedB;
      }
      return (counts.get(b.lane.slotId) ?? 0) - (counts.get(a.lane.slotId) ?? 0) || a.index - b.index;
    })
    .map(({ lane }) => lane);
};

/** Number of items per lane. */
export const countItemsByLane = (items: ReadonlyArray<ActivityItem>): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.laneSlotId, (counts.get(item.laneSlotId) ?? 0) + 1);
  return counts;
};
