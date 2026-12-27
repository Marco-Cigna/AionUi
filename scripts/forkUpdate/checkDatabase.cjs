/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DATABASE = 'aionui-backend.db';
const TIMEOUT_MS = 60_000;

function existingProfile(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || !stat.size) throw new Error('Invalid profile database');
    return file;
  }
  // An orphaned journal or a legacy profile must never be mistaken for a first launch.
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.lstatSync(file + suffix, { throwIfNoEntry: false })) throw new Error('Incomplete profile database');
  }
  return path.basename(file) === DATABASE ? existingProfile(path.join(path.dirname(file), 'aionui.db')) : null;
}

function readOnly(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5_000 });
  db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF');
  return db;
}

// The backup API includes committed WAL pages. Freeze one read transaction so a
// busy conversation cannot continuously restart the backup or change the baseline.
async function snapshot(source, before, copy) {
  const { backup } = require('node:sqlite');
  const db = readOnly(source);
  try {
    db.exec('BEGIN; SELECT count(*) FROM sqlite_schema');
    await backup(db, before, { rate: 1024 });
  } finally {
    db.close();
  }
  fs.copyFileSync(before, copy, fs.constants.COPYFILE_EXCL);
}

function verify(copy, before) {
  // Core opens this lock beside the database before running SQLx. It is
  // absent from the snapshot, so a no-op CLI exit cannot validate the copy.
  if (!fs.lstatSync(copy + '.migrate.lock').isFile()) throw new Error('The candidate did not open the copy');
  const db = readOnly(copy);
  try {
    if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') throw new Error('Integrity check failed');
    const migrations = db.prepare('SELECT version, success, checksum FROM _sqlx_migrations').all();
    if (!migrations.length || migrations.some((m) => m.success !== 1 || !m.checksum?.length)) {
      throw new Error('Invalid migration history');
    }
    if (before) db.prepare('ATTACH DATABASE ? AS old').run(before);
    for (const table of ['_sqlx_migrations', 'messages', 'conversations', 'team_turn_usage']) {
      const key = table === '_sqlx_migrations' ? 'version' : 'id';
      db.prepare(`SELECT ${key} FROM main.${table} LIMIT 0`).get();
      if (!before) continue;
      const columns = db.prepare(`PRAGMA old.table_info(${table})`).all();
      // Upstream-only databases acquire the fork's usage table on the first upgrade.
      if (!columns.length && table === 'team_turn_usage') continue;
      if (!columns.some((c) => c.name === key)) throw new Error('Missing original table');
      // Compare every original field with null-safe equality, allowing additive
      // schema changes. SQLite can use the primary key and stop at the first difference.
      const match = columns.map(({ name }) => {
        const field = `"${name.replaceAll('"', '""')}"`;
        return `a.${field} IS b.${field} COLLATE BINARY`;
      });
      const missing = db
        .prepare(
          `SELECT 1 FROM old.${table} b WHERE NOT EXISTS (
             SELECT 1 FROM main.${table} a WHERE ${match.join(' AND ')}
           ) LIMIT 1`
        )
        .get();
      if (missing) throw new Error('Historical data changed');
    }
  } finally {
    db.close();
  }
}

// Separate bounded processes also cover a stuck SQLite call. The parent owns
// cleanup even on timeout. No user list, SQL, database path or row gets logged.
function runPhase(stage, exe, args, cwd) {
  const result = childProcess.spawnSync(exe, args, {
    cwd,
    stdio: 'ignore',
    windowsHide: true,
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (result.error || result.status !== 0) {
    throw new Error(stage + (result.error?.code === 'ETIMEDOUT' ? ' timed out' : ' failed'));
  }
}

function checkDatabase(candidate, profile) {
  if (!path.isAbsolute(candidate) || !path.isAbsolute(profile)) throw new Error('Absolute paths required');
  const source = existingProfile(profile);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aionui-migration-'));
  try {
    const dataDir = path.join(root, 'candidate');
    fs.mkdirSync(dataDir);
    const copy = path.join(dataDir, DATABASE);
    const before = path.join(root, 'before.db');
    if (source) {
      runPhase(
        'Snapshot',
        process.execPath,
        [
          '-e',
          'require(process.argv[1]).snapshot(...process.argv.slice(2)).catch(() => { process.exitCode = 1 })',
          __filename,
          source,
          before,
          copy,
        ],
        root
      );
    }
    // The offline command runs the candidate's actual migrations, without
    // starting the HTTP server, agent runtimes, providers or scheduled jobs.
    runPhase('Candidate migration', candidate, ['--data-dir', dataDir, 'user', 'list'], dataDir);
    runPhase(
      'Integrity and retention',
      process.execPath,
      [
        '-e',
        'require(process.argv[1]).verify(...process.argv.slice(2))',
        __filename,
        copy,
        ...(source ? [before] : []),
      ],
      root
    );
    // A binary may migrate perfectly yet still predate the Windows check lock.
    const result = childProcess.spawnSync(candidate, ['capabilities'], {
      cwd: dataDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 10_000,
    });
    let info;
    try {
      if (result.status === 0) info = JSON.parse(result.stdout);
    } catch {
      // Malformed or missing capability output must block an unattended install.
    }
    if (info?.success !== true || info.data?.team_check_update_lock !== true) {
      throw new Error('Candidate does not support the Windows team check lock');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  return source ? 'existing' : 'new';
}

module.exports = { checkDatabase, snapshot, verify };

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('Absolute paths required');
    const kind = checkDatabase(process.argv[2], process.argv[3]);
    console.log('AionCore migration and integrity checks passed for ' + kind + ' profile.');
  } catch (error) {
    const reason = error.code ? 'Unable to access database or temporary files' : error.message;
    console.error('AionCore database check blocked the update. ' + reason + '.');
    process.exitCode = 1;
  }
}
