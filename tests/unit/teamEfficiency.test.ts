import { describe, expect, it } from 'vitest';
import { createInstance } from 'i18next';
import teamStrings from '@/renderer/services/i18n/locales/en-US/team.json';
import type { ITeamSlotWork, ITeamTaskItem } from '@/common/types/team/teamTypes';
import {
  getAgentTone,
  withWorkerActivity,
  workerActivityStatus,
  getTaskDisplay,
  getTeamMemberStatus,
  isStalledTask,
  memberStatusColor,
  mergeBoardTask,
  needsLeadAttention,
  shortTaskId,
  STALL_AFTER_MS,
  type TaskDisplay,
} from '@/renderer/pages/team/efficiency/teamBoardState';
import {
  formatTeamStatusSummary,
  formatTokenCount,
  parseLeadTeamSlashCommand,
  TEAM_LEAD_SLASH_COMMANDS,
} from '@/renderer/pages/team/efficiency/teamSlashCommands';
import {
  ALL_TASK_KINDS,
  DEFAULT_EFFICIENCY_SETTINGS,
  DEFAULT_ROLE_TEMPLATES,
  normalizeEfficiencySettings,
  suggestLeadFallback,
  suggestMaxWorkers,
  TEAM_PRESETS,
  templateModelKey,
} from '@/renderer/pages/team/efficiency/teamPresets';

describe('teamSlashCommands', () => {
  it('exposes the 5 built-in zero-token Lead slash commands', () => {
    const names = TEAM_LEAD_SLASH_COMMANDS.map((c) => c.name);
    expect(names).toEqual(['lead', 'handoff', 'pause', 'resume', 'status']);
  });

  it('parses /lead, /handoff, /pause, /resume, /status and passes native commands through', () => {
    expect(parseLeadTeamSlashCommand('/pause')).toEqual({ type: 'pause' });
    expect(parseLeadTeamSlashCommand('  /RESUME  ')).toEqual({ type: 'resume' });
    expect(parseLeadTeamSlashCommand('/status')).toEqual({ type: 'status' });
    expect(parseLeadTeamSlashCommand('/handoff')).toEqual({ type: 'handoff', summary: undefined });
    expect(parseLeadTeamSlashCommand('/handoff Finished auth module')).toEqual({
      type: 'handoff',
      summary: 'Finished auth module',
    });
    expect(parseLeadTeamSlashCommand('/lead codex')).toEqual({
      type: 'lead',
      backend: 'codex',
      model: undefined,
    });
    expect(parseLeadTeamSlashCommand('/lead gemini gemini-2.5-pro')).toBeNull();
    expect(TEAM_LEAD_SLASH_COMMANDS.find((command) => command.name === 'lead')?.hint).not.toContain('gemini');

    // Native ACP slash commands & plain text must return null so they pass through untouched.
    expect(parseLeadTeamSlashCommand('/compact')).toBeNull();
    expect(parseLeadTeamSlashCommand('/cost')).toBeNull();
    expect(parseLeadTeamSlashCommand('/lead')).toBeNull();
    expect(parseLeadTeamSlashCommand('/lead unknown-backend')).toBeNull();
    expect(parseLeadTeamSlashCommand('Build the feature')).toBeNull();
  });

  it('switches the Lead to Antigravity with a default or explicitly selected model', () => {
    expect(parseLeadTeamSlashCommand('/lead antigravity')).toMatchObject({ type: 'lead', backend: 'antigravity' });
    expect(parseLeadTeamSlashCommand('/lead antigravity gemini-4-carbon-medium')).toEqual({
      type: 'lead',
      backend: 'antigravity',
      model: 'gemini-4-carbon-medium',
    });
  });

  it('formats token counts and zero-token status summaries cleanly', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'en-US', resources: { 'en-US': { translation: { team: teamStrings } } } });
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(850)).toBe('850');
    expect(formatTokenCount(24_500)).toBe('25k');
    expect(formatTokenCount(1_450_000)).toBe('1.45M');

    expect(formatTokenCount(3_622_320_000)).toBe('3.62B');

    const text = formatTeamStatusSummary({
      t: i18n.t,
      statuses: new Map([
        ['lead', 'active'],
        ['w1', 'idle'],
      ]),
      assistants: [
        {
          slot_id: 'lead',
          conversation_id: 'c1',
          role: 'leader',
          assistant_backend: 'claude',
          assistant_name: 'Lead',
          status: 'idle',
          context_reset: { supported: true, availability: 'ready' },
        },
        {
          slot_id: 'w1',
          conversation_id: 'c2',
          role: 'teammate',
          assistant_backend: 'codex',
          assistant_name: 'Worker-1',
          status: 'active',
          context_reset: { supported: true, availability: 'ready' },
        },
      ],
      tasks: [
        {
          id: 't1',
          team_id: 'team-1',
          subject: 'Done task',
          status: 'completed',
          blocked_by: [],
          blocks: [],
          created_at: 1,
          updated_at: 2,
        },
        {
          id: 't2',
          team_id: 'team-1',
          subject: 'Running task',
          status: 'in_progress',
          blocked_by: [],
          blocks: [],
          created_at: 1,
          updated_at: 2,
        },
      ],
      usage: {
        team_id: 'team-1',
        totals: {
          turns: 6,
          unknown_usage_turns: 0,
          input_tokens: 40_000,
          output_tokens: 5_000,
          cache_read_tokens: 15_000,
          cache_write_tokens: 0,
          thought_tokens: 0,
          wakes_by_source: {},
        },
        by_member: [],
        by_task: [],
        recent_turns: [],
      },
    });

    expect(text).toContain('Auto-dispatch off');
    expect(text).toContain('1 done · 0 running · 1 assigned · 0 pending (2 shown)');
    expect(text).toContain('Workers: 0 running / 1 total');
    expect(text).toContain('60k (6 turns)');
  });
});

describe('teamPresets', () => {
  it('covers all 6 task kinds in default role templates with clamped effort', () => {
    expect(DEFAULT_ROLE_TEMPLATES.map((tpl) => tpl.kind)).toEqual(ALL_TASK_KINDS);
    for (const tpl of DEFAULT_ROLE_TEMPLATES) {
      expect(['low', 'medium', 'high']).toContain(tpl.reasoning_effort);
      expect(tpl.mcp_allowlist).toContain('aionui-team');
    }
  });

  it('suggests conservative max_workers based on CPU count and exposes 3 presets', () => {
    expect(TEAM_PRESETS).toHaveLength(3);
    expect(suggestMaxWorkers(2)).toBe(1);
    expect(suggestMaxWorkers(4)).toBe(2);
    expect(suggestMaxWorkers(8)).toBe(3);
    expect(suggestMaxWorkers(16)).toBe(4);
  });
});

describe('role template models', () => {
  it('builds agent-scoped keys and plain keys for "All agents"', () => {
    expect(templateModelKey('codex', 'complex')).toBe('codex:complex');
    expect(templateModelKey('', 'standard')).toBe('standard');
  });

  it('scopes default template models to Claude so they never route to other agents', () => {
    for (const tpl of DEFAULT_ROLE_TEMPLATES) {
      for (const key of Object.keys(tpl.models_by_class)) {
        expect(key.startsWith('claude:')).toBe(true);
      }
    }
  });
});

describe('normalizeEfficiencySettings', () => {
  it('fills role_templates when the backend omits it (blank Team Settings regression)', () => {
    const { role_templates: _omitted, ...withoutTemplates } = DEFAULT_EFFICIENCY_SETTINGS;
    const normalized = normalizeEfficiencySettings({ ...withoutTemplates, max_workers: 4 });
    expect(normalized.role_templates).toEqual([]);
    expect(normalized.max_workers).toBe(4);
  });

  it('keeps saved role templates and tolerates null or empty payloads', () => {
    const saved = normalizeEfficiencySettings({ role_templates: DEFAULT_ROLE_TEMPLATES });
    expect(saved.role_templates).toBe(DEFAULT_ROLE_TEMPLATES);
    expect(normalizeEfficiencySettings(null)).toEqual(DEFAULT_EFFICIENCY_SETTINGS);
    expect(normalizeEfficiencySettings({ role_templates: null as never }).role_templates).toEqual([]);
  });
});

describe('team board execution states', () => {
  const work: ITeamSlotWork = {
    slot_id: 'worker',
    role: 'teammate',
    state: 'running',
    active_turn_id: 'turn',
    active_task_id: 'task',
    active_turn_started_at_ms: null,
    active_turn_elapsed_ms: null,
    active_turn_slow: null,
    active_turn_slow_threshold_ms: null,
    blocked_reason: null,
    team_run_id: null,
    queued_foreground_count: 0,
    queued_background_count: 0,
  };
  const task: ITeamTaskItem = {
    id: 'task',
    team_id: 'team',
    subject: 'Review release',
    kind: 'review',
    owner: 'worker',
    status: 'in_progress',
    blocked_by: [],
    blocks: [],
    created_at: 0,
    updated_at: 0,
  };

  it('uses an executing turn ahead of stale roster status', () => {
    expect(getTeamMemberStatus(work, 'ready', false, false, 'idle')).toBe('active');
  });

  it('distinguishes blocked workers from an unknown snapshot', () => {
    const blocked = { ...work, state: 'blocked' as const };
    expect(getTeamMemberStatus(blocked, 'ready', false, false)).toBe('blocked');
    expect(getTaskDisplay(task, new Set(), blocked, 'blocked').bucket).toBe('blocked');
    expect(getTeamMemberStatus(undefined, 'ready', false, false)).toBe('unknown');
  });

  it.each([
    ['active', 'green'],
    ['idle', 'gray'],
    ['unknown', 'gray'],
    ['blocked', 'red'],
    ['failed', 'red'],
    ['quota', 'red'],
    ['approval', 'red'],
    ['paused', 'red'],
  ] as const)('shows %s workers in %s', (status, color) => {
    expect(memberStatusColor(status)).toBe(color);
  });

  it('shows a real approval before counting active execution', () => {
    expect(getTeamMemberStatus(work, 'ready', true, false, 'active')).toBe('approval');
    expect(getTaskDisplay(task, new Set(), work, 'approval')).toEqual({ bucket: 'waiting', state: 'approval' });
  });

  it('classifies review tasks by dependencies and executing turn', () => {
    const blockedTask = { ...task, unresolved_dependencies: { prerequisite: 'deleted' as const } };
    const elsewhere = { ...work, active_task_id: 'other' };
    expect(getTaskDisplay(blockedTask, new Set(), elsewhere, 'active').bucket).toBe('blocked');
    expect(getTaskDisplay(task, new Set(), work, 'active').bucket).toBe('running');
    expect(getTaskDisplay(task, new Set(), elsewhere, 'active').bucket).toBe('waiting');
  });

  it('keeps an executing task running and reports the prerequisites still open', () => {
    const withOpen = { ...task, blocked_by: ['done-dep', 'open-dep'] };
    expect(getTaskDisplay(withOpen, new Set(['done-dep']), work, 'active')).toEqual({
      bucket: 'running',
      openPrerequisites: ['open-dep'],
    });
  });

  it('still surfaces an approval on an executing task with open prerequisites', () => {
    const withOpen = { ...task, blocked_by: ['open-dep'] };
    expect(getTaskDisplay(withOpen, new Set(), work, 'approval').state).toBe('approval');
  });

  it('shows open prerequisites as blocked when no turn is executing the task', () => {
    const withOpen = { ...task, blocked_by: ['open-dep'] };
    const idle = { ...work, state: 'idle' as const, active_task_id: null };
    expect(getTaskDisplay(withOpen, new Set(), idle, 'idle')).toEqual({
      bucket: 'blocked',
      openPrerequisites: ['open-dep'],
    });
  });

  it('keeps dated quota waits visible and preserves human approval priority', () => {
    const capped = { ...work, state: 'blocked' as const, quota_retry_at_ms: Date.now() + 60_000 };
    expect(getTeamMemberStatus(capped, 'ready', false, false)).toBe('quota');
    expect(getTeamMemberStatus(capped, 'ready', true, false)).toBe('approval');
    expect(getTaskDisplay(task, new Set(), capped, 'quota').state).toBe('quota');
  });

  it('marks a busy resource as waiting while a running holder stays active', () => {
    expect(getTaskDisplay({ ...task, status: 'pending' }, new Set(), undefined, undefined, undefined, true).state).toBe(
      'resource'
    );
    expect(getTaskDisplay(task, new Set(), work, 'active', undefined, true).bucket).toBe('running');
  });

  it('rejects an older task event and merges a fresh event exactly once', () => {
    const rows = [{ ...task, updated_at: 2 }];
    expect(mergeBoardTask(rows, task)).toBe(rows);
    expect(mergeBoardTask(rows, { ...task, updated_at: 3, status: 'completed' })).toEqual([
      { ...task, updated_at: 3, status: 'completed' },
    ]);
  });

  it('disambiguates short task references when the suffix is shared', () => {
    expect(shortTaskId('a0abcdef0', ['a0abcdef0', 'a1abcdef0'])).toBe('0abcdef0');
  });
});

describe('team board attention rules', () => {
  const task: ITeamTaskItem = {
    id: 'task',
    team_id: 'team',
    subject: 'Build release',
    owner: 'worker',
    status: 'in_progress',
    blocked_by: [],
    blocks: [],
    created_at: 0,
    updated_at: 0,
  };
  const assigned: TaskDisplay = { bucket: 'waiting', state: 'assigned' };

  it.each(['testing', 'checking', 'resource'] as const)(
    'protects a worker with a %s check from stall alerts',
    (state) => {
      const live = { phase: 'checking', queued: 0, checks: [{ state, task_id: task.id }] };
      const display = withWorkerActivity(assigned, task, live, undefined, true, 180000, false);
      expect(workerActivityStatus('idle', live)).toBe(state);
      expect(display).toMatchObject({ state, bucket: state === 'resource' ? 'waiting' : 'running' });
      expect(needsLeadAttention(task, display, 'idle', 180000)).toBe(false);
    }
  );

  it('does not assign a test to another task or obscure approval requests', () => {
    const live = { phase: 'checking', queued: 0, checks: [{ state: 'testing' as const, task_id: 'other' }] };
    expect(workerActivityStatus('approval', live)).toBe('approval');
    const display = withWorkerActivity(assigned, task, live, undefined, false, 180000, false);
    expect(display.state).toBe('assigned');
    expect(isStalledTask(task, display, 'idle', 180000)).toBe(false);
  });

  it('requires confirmed inactivity after the most recent progress or idle transition', () => {
    const live = { phase: 'assigned', queued: 0, last_progress_at: 130000 };
    const work = { idle_since_ms: 150000 } as ITeamSlotWork;
    const stalled = (time: number, locked = false) =>
      isStalledTask(task, withWorkerActivity(assigned, task, live, work, true, time, locked), 'idle', time);
    expect(stalled(200000)).toBe(false);
    expect(stalled(210000, true)).toBe(false);
    expect(stalled(210000)).toBe(true);
  });

  it('distinguishes detached verification from idle work and surfaces exhausted repairs', () => {
    const running = getTaskDisplay({ ...task, verification: 'verifying' }, new Set());
    expect(running).toEqual({ bucket: 'running', state: 'verifying' });
    expect(isStalledTask(task, running, 'idle', STALL_AFTER_MS)).toBe(false);
    const attention = getTaskDisplay({ ...task, status: 'pending', verification: 'escalated' }, new Set());
    expect(needsLeadAttention(task, attention, undefined, 0)).toBe(true);
  });

  it('flags an idle owner still holding an in-progress task after a minute', () => {
    expect(isStalledTask(task, assigned, 'idle', STALL_AFTER_MS)).toBe(true);
    expect(needsLeadAttention(task, assigned, 'idle', STALL_AFTER_MS)).toBe(true);
  });

  it('does not flag a fresh assignment, a busy owner, or an unowned task', () => {
    expect(isStalledTask(task, assigned, 'idle', STALL_AFTER_MS - 1)).toBe(false);
    expect(isStalledTask(task, assigned, 'active', STALL_AFTER_MS)).toBe(false);
    expect(isStalledTask({ ...task, owner: undefined }, assigned, 'idle', STALL_AFTER_MS)).toBe(false);
  });

  it('sends failed turns and model limits to the Lead but leaves approvals to the user', () => {
    expect(needsLeadAttention(task, { bucket: 'waiting', state: 'failed' }, 'failed', 0)).toBe(true);
    expect(needsLeadAttention(task, { bucket: 'waiting', state: 'quota' }, 'quota', 0)).toBe(true);
    expect(needsLeadAttention(task, { bucket: 'waiting', state: 'approval' }, 'approval', 0)).toBe(false);
  });

  it.each([
    ['active', false, 'success'],
    ['approval', false, 'danger'],
    ['failed', false, 'danger'],
    ['quota', false, 'warning'],
    ['paused', false, 'warning'],
    ['idle', true, 'warning'],
    ['starting', false, 'info'],
    ['idle', false, 'neutral'],
    ['dormant', false, 'neutral'],
  ] as const)('gives a %s agent (stalled: %s) the %s tone', (status, stalled, tone) => {
    expect(getAgentTone(status, stalled)).toBe(tone);
  });
});

describe('Lead fallback suggestion', () => {
  it('excludes Gemini CLI from Lead presets and ignores legacy Gemini CLI fallback settings', () => {
    for (const preset of TEAM_PRESETS) {
      const lead = preset.slots.find((slot) => slot.role === 'leader');
      expect(lead?.preferredBackends).toContain('antigravity');
      expect(lead?.preferredBackends).not.toContain('gemini');
    }
    const legacy = { fallback_lead_backend: ' Gemini ', fallback_lead_model: 'gemini-pro' };
    expect(normalizeEfficiencySettings(legacy)).toMatchObject({
      fallback_lead_backend: null,
      fallback_lead_model: null,
    });
    expect(suggestLeadFallback('codex', legacy)).toEqual({ backend: 'claude' });
  });

  it('moves a Claude Lead to Codex and lets the backend pick the model when nothing is configured', () => {
    expect(suggestLeadFallback('claude', {})).toEqual({ backend: 'codex' });
  });

  it('never pairs a fallback model with a provider the user did not choose', () => {
    expect(suggestLeadFallback('claude', { fallback_lead_model: 'opus' })).toEqual({ backend: 'codex' });
  });

  it('uses the configured fallback provider and model together', () => {
    const configured = { fallback_lead_backend: 'antigravity', fallback_lead_model: 'gemini-4-carbon-medium' };
    expect(suggestLeadFallback('codex', configured)).toEqual({
      backend: 'antigravity',
      model: 'gemini-4-carbon-medium',
    });
    expect(suggestLeadFallback('codex', { fallback_lead_backend: ' claude ', fallback_lead_model: ' ' })).toEqual({
      backend: 'claude',
    });
  });
});
