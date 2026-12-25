#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Make sure claude-swap (`cswap`) is installed. This fork requires it: the Usage
 * panel lists and switches Claude accounts with it, and AionCore uses it to
 * resume Claude teammates after a switch.
 *
 * Usage:
 *   node scripts/ensure-cswap.mjs           install or upgrade it with uv when needed
 *   node scripts/ensure-cswap.mjs --check   only report; exits 1 when it is missing or too old
 */

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Oldest claude-swap this fork has been tested with. */
const MIN_VERSION = '1.8.0';
const UV_INSTALL_URL = 'https://docs.astral.sh/uv/getting-started/installation/';

const runCommand = (command, args, options) => spawnSync(command, args, { encoding: 'utf8', ...options });

function readVersion(run) {
  const { status, stdout } = run('cswap', ['--version']);
  return status === 0 ? /\d+(\.\d+)+/.exec(stdout)?.[0] : undefined;
}

const isSupported = (version) =>
  version !== undefined && version.localeCompare(MIN_VERSION, 'en', { numeric: true }) >= 0;

/** Check for claude-swap and, unless `checkOnly`, install or upgrade it when needed. */
export function ensureCswap({ checkOnly = false, run = runCommand } = {}) {
  let version = readVersion(run);
  if (!isSupported(version) && !checkOnly) {
    const install = run('uv', ['tool', 'install', '--upgrade', 'claude-swap'], { stdio: 'inherit' });
    if (install.error) {
      return { ok: false, message: `claude-swap is required, and installing it needs uv: ${UV_INSTALL_URL}` };
    }
    version = readVersion(run);
  }
  if (isSupported(version)) return { ok: true, message: `claude-swap ${version}` };

  const found = version ? `found ${version}` : 'cswap was not found on PATH';
  return {
    ok: false,
    message: `claude-swap ${MIN_VERSION} or newer is required (${found}). Run: node scripts/ensure-cswap.mjs`,
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // On Windows, AionUi searches this folder even when it is not on PATH.
  if (process.platform === 'win32') {
    process.env.PATH = `${process.env.PATH}${path.delimiter}${path.join(os.homedir(), '.local', 'bin')}`;
  }
  const { ok, message } = ensureCswap({ checkOnly: process.argv.includes('--check') });
  if (ok) {
    console.log(message);
  } else {
    console.error(message);
    process.exitCode = 1;
  }
}
