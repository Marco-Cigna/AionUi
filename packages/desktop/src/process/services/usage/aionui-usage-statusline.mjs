#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Claude Code status-line + PostCompact hook that records usage for AionUi.
 *
 * Install (see docs/guides/usage-tracking.md):
 *   statusLine: node <this file>
 *   hooks.PostCompact: node <this file> --compact
 *
 * Status-line mode reads the JSON Claude Code pipes on stdin, saves the
 * account `rate_limits` plus this session's `context_window` / `prompt_cache`
 * under ~/.aionui-usage/claude/, then prints a one-line status bar.
 * `--compact` mode appends the compaction to compactions.jsonl and prints nothing.
 * `--quiet` suppresses the status bar text.
 *
 * Everything is best effort: any failure is swallowed so Claude Code's status
 * line and compaction never break because of this script.
 */

import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.AIONUI_USAGE_DIR || join(homedir(), '.aionui-usage', 'claude');
const args = new Set(process.argv.slice(2));

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
    // Never hang the status line if stdin is not closed.
    setTimeout(() => resolve(data), 1500).unref();
  });
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

const safeName = (id) =>
  String(id)
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 128);

function pct(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}%` : null;
}

function statusText(input) {
  const parts = [];
  const model = input?.model?.display_name || input?.model?.id;
  if (model) parts.push(model);
  const ctx = pct(input?.context_window?.used_percentage);
  if (ctx) parts.push(`ctx ${ctx}`);
  const cache = input?.prompt_cache;
  if (cache && typeof cache.warm === 'boolean') parts.push(cache.warm ? 'cache hot' : 'cache cold');
  const five = pct(input?.rate_limits?.five_hour?.used_percentage);
  if (five) parts.push(`5h ${five}`);
  const week = pct(input?.rate_limits?.seven_day?.used_percentage);
  if (week) parts.push(`7d ${week}`);
  return parts.join(' · ');
}

async function main() {
  const raw = await readStdin();
  let input = null;
  try {
    input = raw ? JSON.parse(raw) : null;
  } catch {
    input = null;
  }

  try {
    mkdirSync(join(ROOT, 'sessions'), { recursive: true });
    const now = Date.now();
    const cwd = input?.workspace?.current_dir || input?.cwd;

    if (args.has('--compact')) {
      const event = {
        session_id: input?.session_id,
        cwd,
        trigger: input?.trigger || input?.matcher,
        at_ms: now,
      };
      appendFileSync(join(ROOT, 'compactions.jsonl'), `${JSON.stringify(event)}\n`);
      return;
    }

    if (input?.rate_limits && typeof input.rate_limits === 'object') {
      writeJsonAtomic(join(ROOT, 'rate-limits.json'), { updated_at_ms: now, rate_limits: input.rate_limits });
    }

    if (input?.session_id) {
      writeJsonAtomic(join(ROOT, 'sessions', `${safeName(input.session_id)}.json`), {
        updated_at_ms: now,
        session_id: input.session_id,
        cwd,
        model: input?.model?.display_name || input?.model?.id,
        context_window: input.context_window ?? null,
        prompt_cache: input.prompt_cache ?? null,
      });
    }
  } catch {
    // Best effort — never break the status line.
  }

  if (!args.has('--quiet') && !args.has('--compact')) {
    process.stdout.write(statusText(input));
  }
}

main().catch(() => {});
