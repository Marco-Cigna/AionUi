import type {
  ITeamSlotWork,
  ITeamTaskItem,
  TeamAgentRuntimeStatus,
  TeamAssistant,
  TeammateStatus,
  TTeamTurnUsageRecord,
} from '@/common/types/team/teamTypes';

export type TeamMemberDisplayStatus =
  | TeammateStatus
  | 'quota'
  | 'starting'
  | 'queued'
  | 'paused'
  | 'approval'
  | 'blocked'
  | 'stopped'
  | 'unknown';

export function getTeamMemberStatus(
  work: ITeamSlotWork | undefined,
  runtime: TeamAgentRuntimeStatus | undefined,
  hasApproval: boolean,
  sessionStopped: boolean,
  lastStatus?: TeammateStatus
): TeamMemberDisplayStatus {
  if (sessionStopped || work?.blocked_reason === 'session_stopped') return 'stopped';
  if (hasApproval) return 'approval';
  if (work?.quota_retry_at_ms && work.quota_retry_at_ms > Date.now()) return 'quota';
  if (work?.state === 'running') return 'active';
  if (work?.state === 'paused') return 'paused';
  if (runtime === 'failed' || work?.blocked_reason === 'runtime_failed') return 'failed';
  if (runtime === 'dormant') return 'dormant';
  if (work?.state === 'starting' || runtime === 'pending' || work?.blocked_reason === 'runtime_starting')
    return 'starting';
  if (work?.state === 'queued') return 'queued';
  if (work?.state === 'idle') return lastStatus === 'failed' ? 'failed' : 'idle';
  if (work?.blocked_reason === 'removing') return 'unknown';
  if (work?.state === 'blocked') return 'blocked';
  return 'unknown';
}

export function memberStatusColor(status: TeamMemberDisplayStatus): 'green' | 'red' | 'gray' {
  switch (status) {
    case 'active':
      return 'green';
    case 'blocked':
    case 'failed':
    case 'quota':
    case 'approval':
    case 'paused':
      return 'red';
    default:
      return 'gray';
  }
}

export function countRunningWorkers(
  assistants: TeamAssistant[],
  statuses: ReadonlyMap<string, TeamMemberDisplayStatus>
): { active: number; total: number; unknown: number } {
  const workers = assistants.filter((assistant) => assistant.role !== 'leader');
  return {
    active: workers.filter((worker) => statuses.get(worker.slot_id) === 'active').length,
    total: workers.length,
    unknown: workers.filter((worker) => statuses.get(worker.slot_id) === 'unknown').length,
  };
}

export type TaskBucket = 'blocked' | 'ready' | 'running' | 'waiting' | 'review' | 'done';

export function getTaskDisplay(
  task: ITeamTaskItem,
  completedIds: ReadonlySet<string>,
  work?: ITeamSlotWork,
  memberStatus?: TeamMemberDisplayStatus,
  latestTurn?: TTeamTurnUsageRecord,
  resourceHeld = false
): {
  bucket: TaskBucket;
  state?: 'quota' | 'resource' | 'approval' | 'paused' | 'assigned' | 'queued' | 'starting' | 'failed';
} {
  if (task.status === 'completed') return { bucket: 'done' };
  const blocked = task.unresolved_dependencies
    ? Object.keys(task.unresolved_dependencies).length > 0
    : task.blocked_by.some((id) => !completedIds.has(id));
  if (blocked) return { bucket: 'blocked' };
  if (task.status === 'in_progress') {
    if (memberStatus === 'blocked') return { bucket: 'blocked' };
    if (memberStatus === 'quota') return { bucket: 'waiting', state: 'quota' };
    if (work?.active_task_id === task.id) {
      if (memberStatus === 'approval') return { bucket: 'waiting', state: 'approval' };
      if (memberStatus === 'active') return { bucket: 'running' };
    }
    if (memberStatus === 'failed') return { bucket: 'waiting', state: 'failed' };
    if (memberStatus === 'paused')
      return { bucket: 'waiting', state: latestTurn?.status === 'failed' ? 'failed' : 'paused' };
    if (memberStatus === 'queued' || memberStatus === 'starting') return { bucket: 'waiting', state: memberStatus };
    if (latestTurn?.status === 'failed' && work?.state !== 'running') return { bucket: 'waiting', state: 'failed' };
    return { bucket: 'waiting', state: 'assigned' };
  }
  if (resourceHeld) return { bucket: 'waiting', state: 'resource' };
  if (task.owner) return { bucket: 'waiting', state: 'assigned' };
  return { bucket: task.kind === 'review' ? 'review' : 'ready' };
}

/** Apply a full websocket row to the bounded, newest-first task page. */
export function mergeBoardTask(rows: ITeamTaskItem[], task: ITeamTaskItem): ITeamTaskItem[] {
  const prior = rows.find((row) => row.id === task.id);
  if (prior && prior.updated_at > task.updated_at) return rows;
  return [task, ...rows.filter((row) => row.id !== task.id)]
    .sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id))
    .slice(0, 500);
}

export function shortTaskId(id: string, knownIds: Iterable<string>): string {
  const compact = id.replaceAll('-', '');
  let length = Math.min(7, compact.length);
  for (const knownId of knownIds) {
    if (knownId === id) continue;
    const other = knownId.replaceAll('-', '');
    while (length < compact.length && other.endsWith(compact.slice(-length))) length++;
  }
  return compact.slice(-length);
}
