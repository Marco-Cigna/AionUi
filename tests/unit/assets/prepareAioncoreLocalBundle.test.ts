import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { installLocalAioncore, prepareAioncore } = require('../../../packages/shared-scripts/src/prepare-aioncore');

function writeValidManagedResources(bundleDir: string, runtimeKey = 'win32-x64'): void {
  const nodeDir = join(bundleDir, 'managed-resources', 'node', 'node-v24.11.0-win-x64');
  mkdirSync(nodeDir, { recursive: true });
  writeFileSync(join(nodeDir, 'node.exe'), 'node');
  writeFileSync(
    join(bundleDir, 'managed-resources', 'manifest.json'),
    JSON.stringify({
      schemaVersion: 2,
      runtimeKey,
      node: {
        version: '24.11.0',
        root: 'node/node-v24.11.0-win-x64',
        executable: 'node.exe',
      },
      clis: [],
    })
  );
}

describe('prepare-aioncore local bundle input', () => {
  it('hard fails local bundle input that lacks managed-resources manifest', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'aionui-local-bundle-'));
    const projectRoot = join(tmp, 'project');
    const localBundle = join(tmp, 'bundle');
    mkdirSync(join(localBundle, 'managed-resources'), { recursive: true });
    writeFileSync(join(localBundle, 'aioncore.exe'), '');

    const previous = process.env.AIONUI_BACKEND_LOCAL_BUNDLE_DIR;
    process.env.AIONUI_BACKEND_LOCAL_BUNDLE_DIR = localBundle;
    try {
      expect(() =>
        prepareAioncore({
          projectRoot,
          platform: 'win32',
          arch: 'x64',
          version: 'v0.1.46',
        })
      ).toThrow(/managed-resources\/manifest\.json/);
    } finally {
      if (previous === undefined) delete process.env.AIONUI_BACKEND_LOCAL_BUNDLE_DIR;
      else process.env.AIONUI_BACKEND_LOCAL_BUNDLE_DIR = previous;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('installs a local binary with sourceType=local and preserves it in prepareAioncore', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'aionui-local-build-'));
    const projectRoot = join(tmp, 'project');
    const targetDir = join(projectRoot, 'resources', 'bundled-aioncore', 'win32-x64');
    const builtBinary = join(tmp, 'aioncore.exe');
    writeValidManagedResources(targetDir);
    writeFileSync(builtBinary, 'local-aioncore-bytes');

    try {
      const installed = installLocalAioncore({
        projectRoot,
        platform: 'win32',
        arch: 'x64',
        binaryPath: builtBinary,
        version: 'v0.2.2-local+abcdef0',
        commit: 'abcdef0123456789',
      });
      expect(installed.sourceType).toBe('local');
      expect(readFileSync(join(targetDir, 'aioncore.exe'), 'utf-8')).toBe('local-aioncore-bytes');

      const manifest = JSON.parse(readFileSync(join(targetDir, 'manifest.json'), 'utf-8'));
      expect(manifest.sourceType).toBe('local');
      expect(manifest.source.commit).toBe('abcdef0123456789');

      const prepared = prepareAioncore({
        projectRoot,
        platform: 'win32',
        arch: 'x64',
        version: 'v0.2.2',
      });
      expect(prepared.sourceType).toBe('local');
      expect(readFileSync(join(targetDir, 'aioncore.exe'), 'utf-8')).toBe('local-aioncore-bytes');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails loudly when manifest has sourceType=local but binary is missing', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'aionui-local-missing-'));
    const projectRoot = join(tmp, 'project');
    const targetDir = join(projectRoot, 'resources', 'bundled-aioncore', 'win32-x64');
    writeValidManagedResources(targetDir);
    writeFileSync(
      join(targetDir, 'manifest.json'),
      JSON.stringify({
        platform: 'win32',
        arch: 'x64',
        version: 'v0.2.2-local',
        sourceType: 'local',
        files: ['aioncore.exe', 'managed-resources/'],
      })
    );

    try {
      expect(() =>
        prepareAioncore({
          projectRoot,
          platform: 'win32',
          arch: 'x64',
          version: 'v0.2.2',
        })
      ).toThrow(/binary is missing/i);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
