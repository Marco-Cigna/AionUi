import { describe, expect, it } from 'vitest';
import { createInstance } from 'i18next';
import teamStrings from '@/renderer/services/i18n/locales/en-US/team.json';
import type { ITeamSlotWork, ITeamTaskItem } from '@/common/types/team/teamTypes';
import {
  getTaskDisplay,
  getTeamMemberStatus,
  memberStatusColor,
  mergeBoardTask,
  shortTaskId,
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
    expect(parseLeadTeamSlashCommand('/lead gemini gemini-2.5-pro')).toEqual({
      type: 'lead',
      backend: 'gemini',
      model: 'gemini-2.5-pro',
    });

    // Native ACP slash commands & plain text must return null so they pass through untouched.
    expect(parseLeadTeamSlashCommand('/compact')).toBeNull();
    expect(parseLeadTeamSlashCommand('/cost')).toBeNull();
    expect(parseLeadTeamSlashCommand('/lead')).toBeNull();
    expect(parseLeadTeamSlashCommand('/lead unknown-backend')).toBeNull();
    expect(parseLeadTeamSlashCommand('Build the feature')).toBeNull();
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
    expect(getTaskDisplay(blockedTask, new Set(), work, 'active').bucket).toBe('blocked');
    expect(getTaskDisplay(task, new Set(), work, 'active').bucket).toBe('running');
    expect(getTaskDisplay(task, new Set(), { ...work, active_task_id: 'other' }, 'active').bucket).toBe('waiting');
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
