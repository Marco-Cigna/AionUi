/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { checkDatabase } = require('./checkDatabase.cjs');

const schema = [
  'CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY, success BOOLEAN, checksum BLOB)',
  "INSERT INTO _sqlx_migrations VALUES(900005,1,x'0102')",
  'CREATE TABLE messages(id TEXT PRIMARY KEY, content TEXT, status TEXT)',
  'CREATE TABLE conversations(id TEXT PRIMARY KEY, name TEXT)',
  'CREATE TABLE team_turn_usage(id TEXT PRIMARY KEY, tokens INTEGER)',
  "INSERT INTO conversations VALUES('c','old')",
  "INSERT INTO team_turn_usage VALUES('u',3)",
].join(';');
const upgrade =
  "ALTER TABLE team_turn_usage ADD COLUMN attempt_tokens INTEGER; INSERT INTO _sqlx_migrations VALUES(900006,1,x'77')";

function fixture(t, fresh = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test profile '));
  const profile = path.join(root, 'aionui-backend.db');
  const candidate = path.join(root, 'fake core.exe');
  const db = fresh ? null : new DatabaseSync(profile);
  t.after(() => {
    db?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  if (db) {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;' + schema);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO messages VALUES('m','secret',NULL)");
  }
  return { candidate, db, profile };
}

// Replace only the native executable with a tiny subprocess. The online
// backup, independent candidate connection, verification and cleanup are real.
function simulateCandidate(t, candidate, sql, { timeout = false, noOp = false, guarded = true } = {}) {
  const spawn = childProcess.spawnSync;
  let probeRoot;
  t.mock.method(childProcess, 'spawnSync', (exe, args, options) => {
    if (exe !== candidate) return spawn(exe, args, options);
    if (args[0] === 'capabilities') {
      return { status: 0, stdout: JSON.stringify({ success: true, data: { team_check_update_lock: guarded } }) };
    }
    const dir = args[1];
    assert.deepEqual(args, ['--data-dir', options.cwd, 'user', 'list']);
    assert.equal(options.stdio, 'ignore');
    assert.ok(options.timeout > 0);
    probeRoot = path.dirname(dir);
    if (noOp) return { status: 0 };
    const code = timeout
      ? 'setInterval(()=>{},1000)'
      : [
          "require('node:fs').writeFileSync('aionui-backend.db.migrate.lock','')",
          "const db = new (require('node:sqlite').DatabaseSync)('aionui-backend.db')",
          'db.exec(' + JSON.stringify(sql) + ')',
          'db.close()',
        ].join(';');
    return spawn(process.execPath, ['-e', code], { ...options, timeout: timeout ? 100 : options.timeout });
  });
  t.after(() => assert.ok(probeRoot && !fs.existsSync(probeRoot), 'probe data was not removed'));
}

test('candidate failure blocks update and leaves the source untouched', (t) => {
  const { candidate, db, profile } = fixture(t);
  simulateCandidate(t, candidate, 'DROP TABLE messages; SELECT * FROM unknown');
  assert.throws(() => checkDatabase(candidate, profile), /Candidate migration failed/);
  assert.equal(db.prepare('SELECT content FROM messages').get().content, 'secret');
});

test('committed WAL messages are compared even when a rewrite preserves row counts', (t) => {
  const { candidate, profile } = fixture(t);
  simulateCandidate(t, candidate, "UPDATE messages SET content='changed'");
  assert.throws(() => checkDatabase(candidate, profile), /Integrity and retention failed/);
});

for (const [name, sql] of [
  ['lost conversations', 'DELETE FROM conversations'],
  ['lost usage', 'DELETE FROM team_turn_usage'],
  ['modified checksum', "UPDATE _sqlx_migrations SET checksum=x'ff'"],
  ['failed migration', "INSERT INTO _sqlx_migrations VALUES(900006,0,x'ff')"],
  ['changed nullable field', "UPDATE messages SET status='finish'"],
]) {
  test('blocks ' + name, (t) => {
    const { candidate, profile } = fixture(t);
    simulateCandidate(t, candidate, sql);
    assert.throws(() => checkDatabase(candidate, profile), /Integrity and retention failed/);
  });
}

test('candidate timeout blocks the update and removes the copy', (t) => {
  const { candidate, profile } = fixture(t);
  simulateCandidate(t, candidate, '', { timeout: true });
  assert.throws(() => checkDatabase(candidate, profile), /Candidate migration timed out/);
});

test('a successful exit without opening the snapshot does not qualify', (t) => {
  const { candidate, profile } = fixture(t);
  simulateCandidate(t, candidate, '', { noOp: true });
  assert.throws(() => checkDatabase(candidate, profile), /Integrity and retention failed/);
});

test('an empty database cannot pass as a first-run schema', (t) => {
  const { candidate, profile } = fixture(t, true);
  simulateCandidate(t, candidate, '');
  assert.throws(() => checkDatabase(candidate, profile), /Integrity and retention failed/);
});

test('additive migration passes on the copy without changing the original', (t) => {
  const { candidate, profile, db } = fixture(t);
  simulateCandidate(t, candidate, upgrade);
  assert.equal(checkDatabase(candidate, profile), 'existing');
  assert.equal(db.prepare('SELECT MAX(version) AS version FROM _sqlx_migrations').get().version, 900005);
});

test('a compatible database alone does not qualify a Core without lock support', (t) => {
  const { candidate, profile } = fixture(t);
  simulateCandidate(t, candidate, upgrade, { guarded: false });
  assert.throws(() => checkDatabase(candidate, profile), /Windows team check lock/);
});

test('new install must initialize a real schema in temporary storage', (t) => {
  const { candidate, profile } = fixture(t, true);
  simulateCandidate(t, candidate, schema);
  assert.equal(checkDatabase(candidate, profile), 'new');
  assert.ok(!fs.existsSync(profile));
});

test('legacy profile is probed instead of treating it as a new installation', (t) => {
  const { candidate, profile } = fixture(t, true);
  const legacy = new DatabaseSync(path.join(path.dirname(profile), 'aionui.db'));
  legacy.exec(schema);
  legacy.close();
  simulateCandidate(t, candidate, upgrade);
  assert.equal(checkDatabase(candidate, profile), 'existing');
});

test('an orphaned WAL blocks first-run initialization', (t) => {
  const { candidate, profile } = fixture(t, true);
  fs.writeFileSync(profile + '-wal', 'incomplete');
  assert.throws(() => checkDatabase(candidate, profile), /Incomplete profile/);
});

test('an unreadable SQLite file fails before launching the candidate', (t) => {
  const { candidate, profile } = fixture(t, true);
  fs.writeFileSync(profile, 'invalid data');
  assert.throws(() => checkDatabase(candidate, profile), /Snapshot failed/);
});

test('CLI rejects missing and relative arguments without logging sensitive paths', () => {
  for (const args of [[], [process.execPath, 'private-name.db']]) {
    const result = childProcess.spawnSync(process.execPath, [require.resolve('./checkDatabase.cjs'), ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Absolute paths required/);
    assert.doesNotMatch(result.stderr, /private-name/);
  }
});
