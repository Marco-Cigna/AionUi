/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SlashCommandItem } from '@/common/chat/slash/types';
import type {
  ITeamTaskItem,
  TeamAssistant,
  TTeamEfficiencySettings,
  TTeamUsageSummary,
} from '@/common/types/team/teamTypes';

export type ParsedTeamLeadSlashCommand =
  | { type: 'lead'; backend: string; model?: string }
  | { type: 'handoff'; summary?: string }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'status' };

export const TEAM_LEAD_SLASH_COMMANDS: SlashCommandItem[] = [
  {
    name: 'lead',
    description: 'Switch the Lead provider/model with automatic state.md handoff (e.g. /lead codex)',
    kind: 'builtin',
    source: 'builtin',
    hint: '<claude|codex|gemini> [model]',
    selectionBehavior: 'insert',
  },
  {
    name: 'handoff',
    description: 'Rotate the Lead session cleanly via state.md handoff (optional summary)',
    kind: 'builtin',
    source: 'builtin',
    hint: '[summary]',
    selectionBehavior: 'execute',
  },
  {
    name: 'pause',
    description: 'Pause automatic task dispatch immediately (0 tokens)',
    kind: 'builtin',
    source: 'builtin',
    selectionBehavior: 'execute',
  },
  {
    name: 'resume',
    description: 'Resume automatic task dispatch for ready tasks (0 tokens)',
    kind: 'builtin',
    source: 'builtin',
    selectionBehavior: 'execute',
  },
  {
    name: 'status',
    description: 'Show live task counts, active workers, and today’s token usage (0 tokens)',
    kind: 'builtin',
    source: 'builtin',
    selectionBehavior: 'execute',
  },
];

const SUPPORTED_LEAD_BACKENDS = new Set(['claude', 'codex', 'gemini', 'aionrs', 'opencode']);

/**
 * Parses a zero-token Lead team slash command from user input.
 * Returns `null` when the input is ordinary text or a backend-native slash command
 * (so native ACP commands like `/compact`, `/cost`, `/model` pass through untouched).
 */
export function parseLeadTeamSlashCommand(raw: string): ParsedTeamLeadSlashCommand | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return null;

  const firstSpace = trimmed.search(/\s/);
  const name = (firstSpace === -1 ? trimmed.slice(1) : trimmed.slice(1, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

  switch (name) {
    case 'pause':
      return { type: 'pause' };
    case 'resume':
      return { type: 'resume' };
    case 'status':
      return { type: 'status' };
    case 'handoff':
      return { type: 'handoff', summary: rest || undefined };
    case 'lead': {
      if (!rest) return null;
      const parts = rest.split(/\s+/).filter(Boolean);
      const backend = parts[0]?.toLowerCase() ?? '';
      if (!SUPPORTED_LEAD_BACKENDS.has(backend)) return null;
      const model = parts.slice(1).join(' ').trim() || undefined;
      return { type: 'lead', backend, model };
    }
    default:
      return null;
  }
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(Math.round(tokens));
}

export function formatTeamStatusSummary(params: {
  assistants: TeamAssistant[];
  tasks: ITeamTaskItem[];
  usage?: TTeamUsageSummary;
  settings?: TTeamEfficiencySettings;
}): string {
  const { assistants, tasks, usage, settings } = params;
  const completed = tasks.filter((item) => item.status === 'completed').length;
  const running = tasks.filter((item) => item.status === 'in_progress').length;
  const pending = tasks.filter((item) => item.status === 'pending').length;
  const activeWorkers = assistants.filter((a) => a.status === 'active').length;
  const totalTokens = usage
    ? usage.totals.input_tokens + usage.totals.output_tokens + usage.totals.cache_read_tokens
    : 0;
  const stateLabel = settings?.paused ? 'Paused' : 'Running';

  return [
    `Status: ${stateLabel}`,
    `Tasks: ${completed} done · ${running} running · ${pending} pending (${tasks.length} total)`,
    `Agents: ${activeWorkers} active / ${assistants.length} total`,
    `Tokens: ${formatTokenCount(totalTokens)} (${usage?.totals.turns ?? 0} turns)`,
  ].join('\n');
}
