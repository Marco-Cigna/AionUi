/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { parseClaudeUsageReport } from './usageLimitsParse';

/**
 * Keeps `rate-limits.json` fresh for Claude Code sessions that AionUi runs.
 *
 * Claude Code only hands plan limits to an interactive status line, and the
 * sessions AionUi starts are headless, so the status-line script never runs for
 * them. Instead this runs Claude Code's `/usage` local command headlessly
 * (`claude -p /usage`): it reads the account's limits without a model call, so
 * it costs nothing, and the result is written in the status-line format for
 * `readClaudeUsage`. A status line that writes fresher data simply wins, as the
 * probe skips while the file is newer than the refresh interval.
 */

/** Plan limits move slowly; refresh at most this often while the panel polls. */
export const PROBE_INTERVAL_MS = 5 * 60_000;
/** Wait after a failed run (CLI missing, signed out, timeout) before retrying. */
export const FAILURE_BACKOFF_MS = 15 * 60_000;
/** Wait after a run that reported no plan limits (API-key login) before retrying. */
export const NO_DATA_BACKOFF_MS = 60 * 60_000;
const PROBE_TIMEOUT_MS = 30_000;

/**
 * `--setting-sources project` with an empty working directory skips the user's
 * hooks and status line; `--strict-mcp-config` skips starting MCP servers.
 * `/usage` needs neither, and both make the run faster and side-effect free.
 */
export const PROBE_ARGS = [
  '-p',
  '/usage',
  '--output-format',
  'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--setting-sources',
  'project',
];

export type ClaudeUsageProbeDeps = {
  usageDir: string;
  now: () => number;
  /** Run the probe in `cwd` and resolve with its stdout. */
  run: (cwd: string) => Promise<string>;
};

export type ClaudeUsageProbe = {
  /**
   * Start a refresh when the data is stale. Resolves `true` once new limits are
   * written, `false` when nothing changed. Never rejects.
   */
  maybeRefresh: () => Promise<boolean>;
};

type RateLimitsFile = { updated_at_ms?: unknown };

async function readUpdatedAt(file: string): Promise<number | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as RateLimitsFile;
    return typeof parsed.updated_at_ms === 'number' ? parsed.updated_at_ms : undefined;
  } catch {
    return undefined;
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value));
  await fs.rename(tmp, file);
}

export function createClaudeUsageProbe(deps: ClaudeUsageProbeDeps): ClaudeUsageProbe {
  const rateLimitsFile = path.join(deps.usageDir, 'rate-limits.json');
  // A fixed, empty working directory: no project settings or CLAUDE.md to load,
  // and Claude Code's per-directory state stays in one place across runs.
  const probeCwd = path.join(deps.usageDir, 'probe');
  let inFlight: Promise<boolean> | null = null;
  let retryAtMs = 0;

  const refresh = async (): Promise<boolean> => {
    const updatedAt = await readUpdatedAt(rateLimitsFile);
    const now = deps.now();
    if (updatedAt !== undefined && now - updatedAt < PROBE_INTERVAL_MS) return false;

    try {
      await fs.mkdir(probeCwd, { recursive: true });
      const rateLimits = parseClaudeUsageReport(await deps.run(probeCwd));
      if (!rateLimits) {
        retryAtMs = deps.now() + NO_DATA_BACKOFF_MS;
        return false;
      }
      await writeJsonAtomic(rateLimitsFile, {
        updated_at_ms: deps.now(),
        source: 'usage-command',
        rate_limits: rateLimits,
      });
      return true;
    } catch {
      retryAtMs = deps.now() + FAILURE_BACKOFF_MS;
      return false;
    }
  };

  return {
    maybeRefresh: () => {
      if (inFlight) return inFlight;
      if (deps.now() < retryAtMs) return Promise.resolve(false);
      inFlight = refresh()
        .catch(() => false)
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}

function execClaude(command: string, cwd: string, shell: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      PROBE_ARGS,
      { cwd, shell, timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    );
  });
}

/**
 * Run `claude` from PATH. On Windows an npm install provides `claude.cmd`,
 * which only starts through a shell; the arguments are fixed literals.
 */
export async function runClaudeUsageCommand(cwd: string): Promise<string> {
  try {
    return await execClaude('claude', cwd, false);
  } catch (error) {
    const missing = (error as { code?: unknown }).code === 'ENOENT';
    if (process.platform !== 'win32' || !missing) throw error;
    return execClaude('claude.cmd', cwd, true);
  }
}

/** Set `AIONUI_CLAUDE_USAGE_PROBE=off` to rely on the status line only. */
export function isClaudeUsageProbeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|off|false|no)$/i.test(env.AIONUI_CLAUDE_USAGE_PROBE?.trim() ?? '');
}
