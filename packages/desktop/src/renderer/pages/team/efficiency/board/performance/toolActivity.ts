/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IResponseMessage } from '@/common/adapter/ipcBridge';
import type { ITeamSlotWork, TTeamUsageSummary } from '@/common/types/team/teamTypes';

export const actions = [
  'edit',
  'read',
  'search',
  'compile',
  'minecraft',
  'review',
  'web',
  'message',
  'plan',
  'command',
  'check',
  'thinking',
  'testing',
  'tool',
] as const;
export type Action = (typeof actions)[number];
type Live = NonNullable<TTeamUsageSummary['live_workers']>[string];
type Call = { action: Action; at: number };
export type Signal = { turn?: string; calls: Map<string, Call>; thinking?: number; at: number; last?: Call };
const value = (x: unknown) => (typeof x === 'string' ? x : '');
const object = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
const known = (x?: string) => actions.find((action) => action === x);
const results = /(?:\.log|result\.md|\.trx)['"]?$/i;

const executable = (raw: string) =>
  raw
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.(bat|exe)$/, '') ?? '';

function commandKind(input: string): Action {
  let kind: Action = 'command';
  for (const segment of input
    .slice(0, 8192)
    .toLowerCase()
    .split(/[;&|\r\n]/)) {
    const words = segment
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^['"]|['"]$/g, ''));
    let first = executable(words.shift() ?? '');
    if (['powershell', 'pwsh', 'cmd', 'sh', 'bash'].includes(first)) {
      const pos = words.findIndex((w) => ['-command', '-c', '-lc', '/c'].includes(w));
      if (pos < 0) continue;
      words.splice(0, pos + 1);
      first = executable(words.shift() ?? '');
    }
    const sub = words[0] ?? '';
    if (/^gradlew?$/.test(first)) {
      const tasks = words.filter((w) => !w.startsWith('-')).map((w) => w.split(':').pop() ?? '');
      if (tasks.some((task) => /^run(?:client|server|(?:client|server)?gametest(?:server)?)$/.test(task)))
        return 'minecraft';
      if (tasks.some((task) => /^(?:test|.*gametest|.*unittest|.*integrationtest)$/.test(task))) return 'testing';
      if (tasks.some((task) => /^(?:compile\w*|build|assemble)$/.test(task))) kind = 'compile';
    } else if (
      /^javaw?$/.test(first) &&
      words.some((w) => /^net\.minecraft\.(?:client\.main\.main|server\.main)$/.test(w))
    )
      return 'minecraft';
    else if (
      /^(?:pytest|vitest|jest)$/.test(first) ||
      (/^(?:cargo|npm|pnpm|bun|yarn|go|dotnet|mvn)$/.test(first) &&
        (sub === 'test' || (sub === 'run' && words[1] === 'test')))
    )
      return 'testing';
    else if (
      /^(?:javac|rustc|tsc|make|gcc|g\+\+|clang|msbuild)$/.test(first) ||
      (/^(?:cargo|npm|pnpm|bun|yarn|go|dotnet|mvn)$/.test(first) &&
        (sub === 'build' || sub === 'compile' || (sub === 'run' && words[1] === 'build')))
    )
      kind = 'compile';
    else if (/^(?:set-content|add-content|out-file|apply_patch|new-item|copy-item|move-item|touch)$/.test(first))
      kind = 'edit';
    else if (first === 'git' && /^(?:diff|status|show|log)$/.test(sub)) kind = 'review';
    else if (
      !['compile', 'edit'].includes(kind) &&
      /^(?:get-content|cat|type|tail|head|less|gc|rg|grep|select-string|get-childitem|ls|find|findstr)$/.test(first)
    ) {
      if (words.some((w) => results.test(w))) kind = 'review';
      else if (kind !== 'review' && /^(?:rg|grep|select-string|get-childitem|ls|find|findstr)$/.test(first))
        kind = 'search';
      else if (kind === 'command') kind = 'read';
    }
  }
  return kind;
}

/** Consume only structured tool metadata. No argument, output or reasoning text is stored. */
export function classifyTool(raw: unknown): Action {
  const data = object(raw);
  const args = object(data.args ?? data.rawInput ?? data.input);
  const name = value(data.name ?? data.title)
    .toLowerCase()
    .split(/\s/, 1)[0];
  const tool = value(args.tool) || name.split('__').pop() || '';
  if (/^team_(?:send_message|read_messages|broadcast)$/.test(tool)) return 'message';
  if (tool === 'team_run_check') return 'check';
  if (/^team_(?:task_|members)/.test(tool) || tool === 'update_steps') return 'plan';
  if (
    data.kind === 'edit' ||
    args.type === 'fileChange' ||
    /^(?:filechange|edit|write|multiedit|edit_file|write_file|apply_patch|replace_file_content|multi_replace_file_content)$/.test(
      tool
    )
  )
    return 'edit';
  if (/^(?:grep|glob|grep_search|find_by_name|list_dir|search)$/.test(tool)) return 'search';
  if (
    args.type === 'webSearch' ||
    /^(?:websearch|web_search|search_web|webfetch|web_fetch|read_url_content)$/.test(tool)
  )
    return 'web';
  if (data.kind === 'read' || /^(?:read|read_file|view_file)$/.test(tool))
    return results.test(value(args.file_path ?? args.Path)) ? 'review' : 'read';
  if (
    data.kind === 'execute' ||
    args.type === 'commandExecution' ||
    /^(?:run|run_command|bash|shell|execute_command)$/.test(name)
  )
    return commandKind(value(args.command ?? args.CommandLine));
  return 'tool';
}

export function handleFrame(prev: Signal | undefined, frame: IResponseMessage, now: number): Signal | undefined {
  const turn = frame.turn_id ?? prev?.turn;
  if (
    frame.created_at &&
    now - frame.created_at > 30000 &&
    frame.type !== 'finish' &&
    frame.type !== 'error' &&
    frame.status !== 'finish' &&
    frame.status !== 'error' &&
    object(frame.data).status === 'running'
  )
    return prev;
  const old = prev?.turn && turn !== prev.turn ? undefined : prev;
  if (['finish', 'error', 'start'].includes(frame.type)) {
    if (frame.type !== 'start' && prev?.turn && frame.turn_id && prev.turn !== frame.turn_id) return prev;
    return { turn, calls: new Map(), at: now, last: frame.type === 'start' ? undefined : prev?.last };
  }
  if (frame.type === 'thinking' || frame.type === 'thought') {
    if (frame.status === 'finish' || frame.status === 'error')
      return old?.thinking ? { ...old, thinking: undefined, at: now } : prev;
    if (old?.thinking && now - old.thinking < 3000) return old;
    return { turn, calls: old?.calls ?? new Map(), last: old?.last, at: now, thinking: now };
  }
  if (frame.type === 'text' || frame.type === 'content')
    return old?.thinking ? { ...old, thinking: undefined, at: now } : prev;
  if (frame.type !== 'tool_call' && frame.type !== 'acp_tool_call') return prev;
  const raw = object(frame.data);
  const data = frame.type === 'acp_tool_call' ? object(raw.update) : raw;
  const id = value(data.call_id ?? data.tool_call_id) || frame.msg_id;
  if (!id) return prev;
  const status = value(data.status) || frame.status;
  const closed =
    ['completed', 'error', 'failed', 'canceled', 'cancelled', 'finish'].includes(status ?? '') ||
    frame.status === 'finish' ||
    frame.status === 'error';
  if (!closed && !['work', 'running', 'in_progress', 'inProgress'].includes(status ?? '')) return prev;
  if (closed && prev?.turn && frame.turn_id && prev.turn !== frame.turn_id) return prev;
  const calls = new Map(old?.calls);
  const action = classifyTool(data);
  const prior = calls.get(id);
  const last = { action: action === 'tool' && prior ? prior.action : action, at: now };
  if (closed) calls.delete(id);
  else {
    if (prior?.action === last.action && now - prior.at < 3000) return prev;
    calls.delete(id);
    calls.set(id, last);
    if (calls.size > 32) calls.delete(calls.keys().next().value!);
  }
  return { turn, calls, at: now, last };
}

export function checkAction(check?: NonNullable<Live['checks']>[number]): Action | undefined {
  if (!check || check.state === 'resource') return undefined;
  if (check.activity === 'minecraft') return 'minecraft';
  if (check.state === 'testing') return 'testing';
  return check.activity === 'compile' ? 'compile' : undefined;
}

export function currentAction(
  signal: Signal | undefined,
  live: Live | undefined,
  work: ITeamSlotWork | undefined,
  observed: number,
  now: number
): Action | undefined {
  const check = live?.checks?.[0];
  if (check) return now - observed > 22000 ? undefined : checkAction(check);
  if (work && work.state !== 'running') return undefined;
  const valid =
    signal &&
    (!signal.turn || !work?.active_turn_id || signal.turn === work.active_turn_id) &&
    signal.at >= (work?.active_turn_started_at_ms ?? 0);
  if (valid) {
    const call = Array.from(signal.calls.values()).at(-1);
    if (
      call &&
      now - call.at < 20000 &&
      !(live?.last_progress_at && live.last_progress_at > call.at && live.activity !== 'tool_call')
    )
      return call.action;
    if (signal.thinking && now - signal.thinking < 8000) return 'thinking';
    if (signal.at >= observed) return undefined;
  }
  if (!live || live.phase !== 'running' || now - observed > 22000) return undefined;
  if (work?.active_turn_started_at_ms && work.active_turn_started_at_ms !== live.started_at) return undefined;
  return known(live.current_tool);
}
export function lastAction(signal: Signal | undefined, live: Live | undefined) {
  if (signal?.last && signal.last.at >= (live?.last_progress_at ?? 0)) return signal.last;
  const action = known(live?.last_tool);
  return action && live?.last_progress_at ? { action, at: live.last_progress_at } : undefined;
}
