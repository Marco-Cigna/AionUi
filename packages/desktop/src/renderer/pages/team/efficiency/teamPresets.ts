/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TeamTaskKind, TTeamEfficiencySettings, TTeamRoleTemplate } from '@/common/types/team/teamTypes';

export type TeamPresetId = 'solo-reviewer' | 'standard-dev' | 'full-squad';

export type TeamPresetSlot = {
  role: 'leader' | 'teammate';
  label: string;
  preferredBackends: string[];
};

export type TeamPresetDefinition = {
  id: TeamPresetId;
  nameKey: string;
  defaultName: string;
  descKey: string;
  defaultDesc: string;
  defaultMaxWorkers: number;
  leadOnlyChat: boolean;
  slots: TeamPresetSlot[];
};

export const TEAM_PRESETS: TeamPresetDefinition[] = [
  {
    id: 'solo-reviewer',
    nameKey: 'team.efficiency.presets.soloReviewer.name',
    defaultName: 'Lead + Reviewer',
    descKey: 'team.efficiency.presets.soloReviewer.desc',
    defaultDesc: 'Lightweight 2-agent team: one Lead/builder plus an independent reviewer.',
    defaultMaxWorkers: 1,
    leadOnlyChat: true,
    slots: [
      { role: 'leader', label: 'Lead', preferredBackends: ['claude', 'codex', 'antigravity'] },
      { role: 'teammate', label: 'Reviewer', preferredBackends: ['codex', 'claude', 'gemini'] },
    ],
  },
  {
    id: 'standard-dev',
    nameKey: 'team.efficiency.presets.standardDev.name',
    defaultName: 'Lead + 2 Workers + Reviewer',
    descKey: 'team.efficiency.presets.standardDev.desc',
    defaultDesc: 'Balanced default for feature work: parallel implementation with independent review.',
    defaultMaxWorkers: 2,
    leadOnlyChat: true,
    slots: [
      { role: 'leader', label: 'Lead', preferredBackends: ['claude', 'codex', 'antigravity'] },
      { role: 'teammate', label: 'Worker-1', preferredBackends: ['claude', 'codex', 'gemini'] },
      { role: 'teammate', label: 'Worker-2', preferredBackends: ['claude', 'codex', 'gemini'] },
      { role: 'teammate', label: 'Reviewer', preferredBackends: ['codex', 'claude', 'gemini'] },
    ],
  },
  {
    id: 'full-squad',
    nameKey: 'team.efficiency.presets.fullSquad.name',
    defaultName: 'Lead + 4 Workers + Reviewer + Researcher',
    descKey: 'team.efficiency.presets.fullSquad.desc',
    defaultDesc: 'High-throughput squad for larger multi-module projects and parallel testing.',
    defaultMaxWorkers: 4,
    leadOnlyChat: true,
    slots: [
      { role: 'leader', label: 'Lead', preferredBackends: ['claude', 'codex', 'antigravity'] },
      { role: 'teammate', label: 'Worker-1', preferredBackends: ['claude', 'codex'] },
      { role: 'teammate', label: 'Worker-2', preferredBackends: ['claude', 'codex'] },
      { role: 'teammate', label: 'Worker-3', preferredBackends: ['claude', 'codex'] },
      { role: 'teammate', label: 'Worker-4', preferredBackends: ['claude', 'codex'] },
      { role: 'teammate', label: 'Reviewer', preferredBackends: ['codex', 'claude'] },
      { role: 'teammate', label: 'Research', preferredBackends: ['gemini', 'claude', 'codex'] },
    ],
  },
];

/** Suggests a safe concurrent worker cap from CPU count (clamped to 1..6). */
export function suggestMaxWorkers(hardwareConcurrency?: number): number {
  const cores = hardwareConcurrency ?? (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 4);
  if (!Number.isFinite(cores) || cores <= 2) return 1;
  if (cores <= 6) return 2;
  if (cores <= 12) return 3;
  return 4;
}

export const ALL_TASK_KINDS: TeamTaskKind[] = ['implement', 'test', 'fix', 'research', 'review', 'release'];

/** Agents whose template models can be set separately (`<backend>:<class>` keys). */
export const TEMPLATE_MODEL_PROVIDERS = [
  { value: '', label: 'All agents' },
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'antigravity', label: 'Antigravity' },
] as const;

export type TemplateModelProvider = (typeof TEMPLATE_MODEL_PROVIDERS)[number]['value'];

/**
 * Key in `models_by_class` for a task class. Agent-specific keys win at dispatch;
 * an "All agents" entry is applied only to workers whose agent offers that model.
 */
export function templateModelKey(provider: TemplateModelProvider, taskClass: string): string {
  return provider ? `${provider}:${taskClass}` : taskClass;
}

export const DEFAULT_ROLE_TEMPLATES: TTeamRoleTemplate[] = [
  {
    kind: 'implement',
    name: 'Implementer',
    prompt:
      'Implement the assigned task strictly inside owned_paths. Run required checks via team_run_check and write result.md.',
    rules: 'Stay within owned_paths; never edit files listed in do_not_touch.',
    skills: [],
    mcp_allowlist: ['aionui-team'],
    models_by_class: { 'claude:mechanical': 'haiku', 'claude:standard': 'sonnet', 'claude:complex': 'sonnet' },
    reasoning_effort: 'medium',
  },
  {
    kind: 'test',
    name: 'Tester',
    prompt:
      'Run verification suites via team_run_check, save screenshots as files under artifacts/, and write concise results to result.md.',
    rules: 'Do not modify production source files unless explicitly listed in owned_paths.',
    skills: [],
    mcp_allowlist: ['aionui-team'],
    models_by_class: { 'claude:mechanical': 'haiku', 'claude:standard': 'sonnet', 'claude:complex': 'sonnet' },
    reasoning_effort: 'low',
  },
  {
    kind: 'fix',
    name: 'Bug Fixer',
    prompt:
      'Reproduce the failure from evidence, apply the minimal targeted fix, verify with team_run_check, and write result.md.',
    rules: 'Keep diffs minimal and add a regression test when feasible.',
    skills: [],
    mcp_allowlist: ['aionui-team'],
    models_by_class: { 'claude:mechanical': 'haiku', 'claude:standard': 'sonnet', 'claude:complex': 'sonnet' },
    reasoning_effort: 'medium',
  },
  {
    kind: 'research',
    name: 'Researcher',
    prompt:
      'Investigate the question, compare options concisely, cite file paths/sources, and write findings to result.md.',
    rules: 'Read-only investigation; never modify workspace code.',
    skills: [],
    mcp_allowlist: ['aionui-team'],
    models_by_class: { 'claude:mechanical': 'haiku', 'claude:standard': 'sonnet', 'claude:complex': 'sonnet' },
    reasoning_effort: 'medium',
  },
  {
    kind: 'review',
    name: 'Reviewer',
    prompt:
      'Review the completed task diff and result.md independently. Report defects, edge cases, and approval/revisions in result.md.',
    rules: 'Never review your own changes; focus on correctness, regressions, and contract compliance.',
    skills: [],
    mcp_allowlist: ['aionui-team'],
    models_by_class: { 'claude:mechanical': 'sonnet', 'claude:standard': 'sonnet', 'claude:complex': 'sonnet' },
    reasoning_effort: 'high',
  },
  {
    kind: 'release',
    name: 'Release Builder',
    prompt:
      'Run release packaging checks via team_run_check, draft release notes in result.md, and wait for user approval before publishing.',
    rules: 'Never push tags or publish externally without explicit user confirmation.',
    skills: [],
    mcp_allowlist: ['aionui-team'],
    models_by_class: { 'claude:mechanical': 'sonnet', 'claude:standard': 'sonnet', 'claude:complex': 'sonnet' },
    reasoning_effort: 'medium',
  },
];

export const DEFAULT_EFFICIENCY_SETTINGS: TTeamEfficiencySettings = {
  idle_notify: 'passive',
  team_settled_wake: true,
  background_batch_window_ms: 4000,
  wake_diff_enabled: true,
  delivery_retry_backoff_ms: 1500,
  task_scoped_sessions: true,
  context_budget_percent: 60,
  context_budget_max_tokens: 120000,
  auto_rotate_on_budget: true,
  auto_dispatch: true,
  max_workers: 2,
  worker_idle_timeout_secs: 600,
  lead_only_chat: false,
  paused: false,
  auto_pause_at_limit_percent: null,
  fallback_lead_backend: null,
  fallback_lead_model: null,
  role_templates: [],
};

/**
 * The backend may omit optional fields (older AionCore builds drop an empty
 * `role_templates`). Fill them from defaults so consumers can rely on the type.
 */
export function normalizeEfficiencySettings(
  raw: Partial<TTeamEfficiencySettings> | null | undefined
): TTeamEfficiencySettings {
  const merged: TTeamEfficiencySettings = { ...DEFAULT_EFFICIENCY_SETTINGS, ...raw };
  // Older teams may still have a Gemini CLI fallback and a CLI-specific model.
  if (merged.fallback_lead_backend?.trim().toLowerCase() === 'gemini') {
    merged.fallback_lead_backend = null;
    merged.fallback_lead_model = null;
  }
  return {
    ...merged,
    role_templates: Array.isArray(merged.role_templates) ? merged.role_templates : [],
  };
}

/**
 * Where to move the Lead when its provider nears its plan limit. A configured fallback model
 * belongs to the configured fallback provider only: without one, the model is left out so the
 * backend picks the new provider's default instead of pairing, say, a Claude model with Codex.
 */
export function suggestLeadFallback(
  currentProvider: 'claude' | 'codex',
  settings: Pick<TTeamEfficiencySettings, 'fallback_lead_backend' | 'fallback_lead_model'>
): { backend: string; model?: string } {
  const configuredBackend = settings.fallback_lead_backend?.trim();
  if (!configuredBackend || configuredBackend.toLowerCase() === 'gemini') {
    return { backend: currentProvider === 'claude' ? 'codex' : 'claude' };
  }
  const model = settings.fallback_lead_model?.trim();
  return model ? { backend: configuredBackend, model } : { backend: configuredBackend };
}
