import { describe, expect, it } from 'vitest';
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

  it('formats token counts and zero-token status summaries cleanly', () => {
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(850)).toBe('850');
    expect(formatTokenCount(24_500)).toBe('25k');
    expect(formatTokenCount(1_450_000)).toBe('1.45M');

    const text = formatTeamStatusSummary({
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

    expect(text).toContain('Status: Running');
    expect(text).toContain('1 done · 1 running · 0 pending (2 total)');
    expect(text).toContain('1 active / 2 total');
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
