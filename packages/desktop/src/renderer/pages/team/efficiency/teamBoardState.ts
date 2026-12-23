import type {
  ITeamSlotWork,
  ITeamTaskItem,
  TeamAgentRuntimeStatus,
  TeamAssistant,
  TeammateStatus,
  TTeamTurnUsageRecord,
  TTeamUsageSummary,
} from '@/common/types/team/teamTypes';

export type TeamMemberDisplayStatus =
  | 'testing'
  | 'checking'
  | 'resource'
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

export function countRunningWorkers(
  assistants: TeamAssistant[],
  statuses: ReadonlyMap<string, TeamMemberDisplayStatus>
): { active: number; total: number; unknown: number } {
  const workers = assistants.filter((assistant) => assistant.role !== 'leader');
  return {
    active: workers.filter((worker) => ['active', 'checking', 'testing'].includes(statuses.get(worker.slot_id) ?? ''))
      .length,
    total: workers.length,
    unknown: workers.filter((worker) => statuses.get(worker.slot_id) === 'unknown').length,
  };
}

export type TaskBucket = 'blocked' | 'ready' | 'running' | 'waiting' | 'review' | 'done';

export type TaskExecutionState =
  | 'verifying'
  | 'repair'
  | 'escalated'
  | 'verified'
  | 'checking'
  | 'testing'
  | 'quota'
  | 'resource'
  | 'approval'
  | 'paused'
  | 'assigned'
  | 'queued'
  | 'starting'
  | 'failed';

export type TaskDisplay = {
  stallAfter?: number;
  bucket: TaskBucket;
  state?: TaskExecutionState;
  /** Prerequisites that are not finished yet. Absent when there are none. */
  openPrerequisites?: string[];
};

/** Prerequisite ids that still hold this task back (backend view first, then the loaded board). */
export function getOpenPrerequisites(task: ITeamTaskItem, completedIds: ReadonlySet<string>): string[] {
  if (task.unresolved_dependencies) return Object.keys(task.unresolved_dependencies);
  return task.blocked_by.filter((id) => !completedIds.has(id));
}

export function getTaskDisplay(
  task: ITeamTaskItem,
  completedIds: ReadonlySet<string>,
  work?: ITeamSlotWork,
  memberStatus?: TeamMemberDisplayStatus,
  latestTurn?: TTeamTurnUsageRecord,
  resourceHeld = false
): TaskDisplay {
  if (task.status === 'completed')
    return task.verification === 'verified' ? { bucket: 'done', state: 'verified' } : { bucket: 'done' };
  if (task.status === 'in_progress' && task.verification === 'verifying')
    return { bucket: 'running', state: 'verifying' };
  if (task.status === 'pending' && task.verification === 'escalated') return { bucket: 'waiting', state: 'escalated' };
  const open = getOpenPrerequisites(task, completedIds);
  const openPart = open.length > 0 ? { openPrerequisites: open } : {};
  // A turn that is executing this task right now is live work. Show it as such even when the
  // dependency bookkeeping still lists open prerequisites, so running work never looks blocked
  // and a pending approval still reaches the user.
  if (task.status === 'in_progress' && work?.active_task_id === task.id) {
    if (memberStatus === 'active') return { bucket: 'running', ...openPart };
    if (memberStatus === 'approval') return { bucket: 'waiting', state: 'approval', ...openPart };
  }
  if (open.length > 0) return { bucket: 'blocked', openPrerequisites: open };
  if (task.status === 'in_progress') {
    if (memberStatus === 'blocked') return { bucket: 'blocked' };
    if (memberStatus === 'quota') return { bucket: 'waiting', state: 'quota' };
    if (memberStatus === 'failed') return { bucket: 'waiting', state: 'failed' };
    if (memberStatus === 'paused')
      return { bucket: 'waiting', state: latestTurn?.status === 'failed' ? 'failed' : 'paused' };
    if (memberStatus === 'queued' || memberStatus === 'starting') return { bucket: 'waiting', state: memberStatus };
    if (latestTurn?.status === 'failed' && work?.state !== 'running') return { bucket: 'waiting', state: 'failed' };
    return { bucket: 'waiting', state: 'assigned' };
  }
  if (resourceHeld) return { bucket: 'waiting', state: 'resource' };
  if (task.owner) return { bucket: 'waiting', state: 'assigned' };
  if (task.verification === 'repair') return { bucket: 'ready', state: 'repair' };
  return { bucket: task.kind === 'review' ? 'review' : 'ready' };
}

// A task keeps its board column even when its execution state needs a distinct colour.
export type TaskTone = TaskBucket | 'testing' | 'stalled';

export function getTaskTone(display: TaskDisplay | undefined, stalled = false): TaskTone {
  if (!display) return 'ready';
  if (display.bucket === 'done') return 'done';
  if (display.state === 'escalated' || display.state === 'failed' || display.state === 'approval') return 'blocked';
  if (display.state === 'testing' || display.state === 'checking' || display.state === 'verifying') return 'testing';
  return stalled ? 'stalled' : display.bucket;
}

/** What the board shows for a task, resolved once so every view labels it the same way. */
export type TaskSummary = {
  toolLabel?: string;
  ownerActivity?: string;
  tone: TaskTone;
  label: string;
  owner?: string;
  shortId: string;
};

/** How long an idle owner may sit on an in-progress task before the board calls it stalled. */
export const STALL_AFTER_MS = 60_000;

type Activity = NonNullable<TTeamUsageSummary['live_workers']>[string];

export function workerActivityStatus(status: TeamMemberDisplayStatus, live?: Activity): TeamMemberDisplayStatus {
  if (status === 'approval' || live?.phase === 'approval') return 'approval';
  if (['stopped', 'paused', 'quota', 'failed'].includes(status)) return status;
  if (live?.retry_at && live.retry_at > Date.now()) return 'quota';
  if (live?.phase === 'failed') return 'failed';
  if (status === 'unknown' && live?.phase === 'running' && live.current_tool && live.started_at) return 'active';
  return live?.checks?.[0]?.state ?? (live?.check_since || live?.phase === 'checking' ? 'checking' : status);
}

/** Associate a check only with its own task, or the worker's sole assignment if no task ID was recorded. */
export function withWorkerActivity(
  display: TaskDisplay,
  task: ITeamTaskItem,
  live: Activity | undefined,
  work: ITeamSlotWork | undefined,
  soleAssignment: boolean,
  observedAt: number,
  locked: boolean
): TaskDisplay {
  if (task.status !== 'in_progress' || !task.owner || display.state === 'approval') return display;
  const check = live?.checks?.find((c) => (c.task_id ? c.task_id === task.id : soleAssignment));
  if (check && !['quota', 'paused', 'failed'].includes(display.state ?? '')) {
    return { ...display, bucket: check.state === 'resource' ? 'waiting' : 'running', state: check.state };
  }
  if (display.state !== 'assigned') return display;
  // An exact match from the usage poll can arrive before a run snapshot. Do not override a newer idle or different turn.
  if (
    live?.phase === 'running' &&
    live.active_task === task.id &&
    live.started_at &&
    live.started_at <= observedAt &&
    (!work ||
      (work.state === 'running' &&
        (!work.active_task_id || work.active_task_id === task.id) &&
        (!work.active_turn_started_at_ms || work.active_turn_started_at_ms === live.started_at)))
  )
    return { bucket: 'running' };
  // A missing snapshot, outstanding lock, or active background job cannot prove inactivity.
  if (
    !live ||
    locked ||
    live.locks?.length ||
    live.queued ||
    live.check_since ||
    live.checks?.length ||
    !['idle', 'assigned'].includes(live.phase)
  )
    return { ...display, stallAfter: Infinity };
  const since = Math.max(task.updated_at, work?.idle_since_ms ?? 0, live.last_progress_at ?? 0);
  return { ...display, stallAfter: observedAt >= since + STALL_AFTER_MS ? since + STALL_AFTER_MS : Infinity };
}

/** The owner went idle while still holding an in-progress task. */
export function isStalledTask(
  task: ITeamTaskItem,
  display: TaskDisplay | undefined,
  ownerStatus: TeamMemberDisplayStatus | undefined,
  now: number
): boolean {
  return (
    display?.state === 'assigned' &&
    task.status === 'in_progress' &&
    Boolean(task.owner) &&
    ownerStatus === 'idle' &&
    now >= (display.stallAfter ?? task.updated_at + STALL_AFTER_MS)
  );
}

/** Tasks the Lead has to act on: failed turns, model limits, and stalled assignments. */
export function needsLeadAttention(
  task: ITeamTaskItem,
  display: TaskDisplay | undefined,
  ownerStatus: TeamMemberDisplayStatus | undefined,
  now: number
): boolean {
  return (
    display?.state === 'escalated' ||
    display?.state === 'failed' ||
    display?.state === 'quota' ||
    isStalledTask(task, display, ownerStatus, now)
  );
}

/** Visual tone for an agent: what the status dot and label colour should signal. */
export type AgentTone = TaskTone | 'neutral';

export function getAgentTone(status: TeamMemberDisplayStatus | 'stalled', stalled = false): AgentTone {
  if (stalled || status === 'stalled') return 'stalled';
  switch (status) {
    case 'testing':
    case 'checking':
      return 'testing';
    case 'active':
      return 'running';
    case 'completed':
      return 'done';
    case 'approval':
    case 'blocked':
    case 'failed':
      return 'blocked';
    case 'resource':
    case 'quota':
    case 'paused':
    case 'starting':
    case 'queued':
    case 'pending':
      return 'waiting';
    default:
      return 'neutral';
  }
}

/** Apply a full websocket row to the bounded, newest-first task page. */
export function mergeBoardTask(rows: ITeamTaskItem[], task: ITeamTaskItem): ITeamTaskItem[] {
  const prior = rows.find((row) => row.id === task.id);
  if (prior && prior.updated_at > task.updated_at) return rows;
  return [task, ...rows.filter((row) => row.id !== task.id)]
    .toSorted((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id))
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
