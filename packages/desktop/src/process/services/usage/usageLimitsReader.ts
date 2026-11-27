/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type {
  AgentUsageSnapshot,
  ClaudeSessionSnapshot,
  UsageLimitsResponse,
} from '@/common/types/provider/usageLimits';
import {
  findLastCodexRateLimits,
  parseClaudeRateLimits,
  parseClaudeSessionFile,
  parseCodexRateLimits,
  parseCompactionLog,
} from './usageLimitsParse';

/** Bytes read from the end of a rollout log — token_count events are frequent, so the tail suffices. */
const TAIL_BYTES = 512 * 1024;
/** Newest Codex rollout files inspected for a rate_limits event. */
const MAX_CODEX_FILES = 6;
/** Claude session snapshots older than this are ignored. */
const CLAUDE_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CLAUDE_SESSIONS = 50;

export type UsageLimitsPaths = {
  codexSessionsDir: string;
  claudeUsageDir: string;
};

export function defaultUsageLimitsPaths(): UsageLimitsPaths {
  const home = os.homedir();
  return {
    codexSessionsDir: path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'sessions'),
    claudeUsageDir: process.env.AIONUI_USAGE_DIR || path.join(home, '.aionui-usage', 'claude'),
  };
}

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT';

async function readTail(file: string, bytes: number): Promise<string> {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

async function listDirsDesc(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
}

/** Newest rollout files from sessions/YYYY/MM/DD/, newest day first. */
async function newestCodexRollouts(sessionsDir: string, limit: number): Promise<string[]> {
  const files: Array<{ file: string; mtimeMs: number }> = [];
  for (const year of await listDirsDesc(sessionsDir)) {
    for (const month of await listDirsDesc(path.join(sessionsDir, year))) {
      for (const day of await listDirsDesc(path.join(sessionsDir, year, month))) {
        const dayDir = path.join(sessionsDir, year, month, day);
        for (const name of await fs.readdir(dayDir)) {
          if (!name.endsWith('.jsonl')) continue;
          const file = path.join(dayDir, name);
          const stat = await fs.stat(file);
          files.push({ file, mtimeMs: stat.mtimeMs });
        }
        if (files.length >= limit) {
          return files
            .sort((a, b) => b.mtimeMs - a.mtimeMs)
            .slice(0, limit)
            .map((entry) => entry.file);
        }
      }
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).map((entry) => entry.file);
}

export async function readCodexUsage(sessionsDir: string, nowMs: number): Promise<AgentUsageSnapshot | undefined> {
  let rollouts: string[];
  try {
    rollouts = await newestCodexRollouts(sessionsDir, MAX_CODEX_FILES);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  for (const file of rollouts) {
    const found = findLastCodexRateLimits(await readTail(file, TAIL_BYTES));
    if (!found) continue;
    const updatedAt = found.timestamp_ms ?? (await fs.stat(file)).mtimeMs;
    return parseCodexRateLimits(found.rate_limits, updatedAt, nowMs);
  }
  return undefined;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
}

export async function readClaudeUsage(usageDir: string, nowMs: number): Promise<AgentUsageSnapshot | undefined> {
  let rateLimitsFile: { updated_at_ms?: number; rate_limits?: unknown } | undefined;
  try {
    rateLimitsFile = (await readJson(path.join(usageDir, 'rate-limits.json'))) as typeof rateLimitsFile;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }

  let compactionsRaw = '';
  try {
    compactionsRaw = await readTail(path.join(usageDir, 'compactions.jsonl'), 64 * 1024);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const compactions = parseCompactionLog(compactionsRaw);

  const sessions: ClaudeSessionSnapshot[] = [];
  try {
    const sessionsDir = path.join(usageDir, 'sessions');
    const names = (await fs.readdir(sessionsDir)).filter((name) => name.endsWith('.json'));
    const stats = await Promise.all(
      names.map(async (name) => {
        const file = path.join(sessionsDir, name);
        return { file, mtimeMs: (await fs.stat(file)).mtimeMs };
      })
    );
    const recent = stats
      .filter((entry) => nowMs - entry.mtimeMs <= CLAUDE_SESSION_MAX_AGE_MS)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_CLAUDE_SESSIONS);
    for (const entry of recent) {
      try {
        const session = parseClaudeSessionFile(await readJson(entry.file), nowMs, compactions);
        if (session) sessions.push(session);
      } catch {
        // A file mid-rename or malformed — skip it.
      }
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }

  if (!rateLimitsFile && sessions.length === 0) return undefined;
  return {
    source: 'claude',
    updated_at_ms: Math.max(rateLimitsFile?.updated_at_ms ?? 0, sessions[0]?.updated_at_ms ?? 0),
    windows: parseClaudeRateLimits(rateLimitsFile?.rate_limits, nowMs),
    sessions,
  };
}

/** Read every supported source; one source failing never hides the others. */
export async function readUsageLimits(
  paths: UsageLimitsPaths = defaultUsageLimitsPaths(),
  nowMs: number = Date.now()
): Promise<UsageLimitsResponse> {
  const errors: string[] = [];
  const [claude, codex] = await Promise.all([
    readClaudeUsage(paths.claudeUsageDir, nowMs).catch((error: unknown): undefined => {
      errors.push(`claude: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }),
    readCodexUsage(paths.codexSessionsDir, nowMs).catch((error: unknown): undefined => {
      errors.push(`codex: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }),
  ]);
  return { claude, codex, errors };
}
