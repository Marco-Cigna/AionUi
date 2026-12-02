#!/usr/bin/env node
/**
 * Copy a locally built AionCore binary into `resources/bundled-aioncore/{platform}-{arch}`
 * and stamp `manifest.json` with `sourceType: "local"`.
 *
 * Usage:
 *   node scripts/use-local-aioncore.js [--aioncore-dir ../AionCore] [--binary <path>] [--build] [--refresh-managed-resources] [--reset]
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { installLocalAioncore } = require('../packages/shared-scripts/src/prepare-aioncore');

const projectRoot = path.resolve(__dirname, '..');
const platform = process.platform;
const arch = (process.env.AIONUI_BACKEND_ARCH || process.env.npm_config_target_arch || process.arch).trim();
const binaryName = platform === 'win32' ? 'aioncore.exe' : 'aioncore';

function parseArgs(argv) {
  const args = {
    aioncoreDir: (process.env.AIONCORE_DIR || '').trim() || path.resolve(projectRoot, '..', 'AionCore'),
    binary: '',
    build: false,
    refreshManagedResources: false,
    reset: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--aioncore-dir' && argv[i + 1]) {
      args.aioncoreDir = path.resolve(argv[++i]);
    } else if (arg === '--binary' && argv[i + 1]) {
      args.binary = path.resolve(argv[++i]);
    } else if (arg === '--build') {
      args.build = true;
    } else if (arg === '--refresh-managed-resources') {
      args.refreshManagedResources = true;
    } else if (arg === '--reset') {
      args.reset = true;
    }
  }
  return args;
}

function readGitCommit(repoDir) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf-8' }).trim();
  } catch {
    return '';
  }
}

function readBinaryVersion(binaryPath) {
  try {
    const out = execFileSync(binaryPath, ['--version'], { encoding: 'utf-8', timeout: 10000 }).trim();
    const match = out.match(/(\d+\.\d+\.\d+(?:[-+][^\s]+)?)/);
    if (match) return `v${match[1]}`;
  } catch {
    // Fall back if binary does not report --version
  }
  return 'v0.0.0-local';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const runtimeKey = `${platform}-${arch}`;
  const manifestPath = path.join(projectRoot, 'resources', 'bundled-aioncore', runtimeKey, 'manifest.json');

  if (args.reset) {
    if (fs.existsSync(manifestPath)) {
      fs.rmSync(manifestPath, { force: true });
      console.log(`Removed ${path.relative(projectRoot, manifestPath)}; next build will download upstream AionCore.`);
    } else {
      console.log(`No manifest found at ${path.relative(projectRoot, manifestPath)}.`);
    }
    return;
  }

  if (args.build) {
    const cargoBin = path.join(process.env.USERPROFILE || process.env.HOME || '', '.cargo', 'bin');
    const env = {
      ...process.env,
      PATH: fs.existsSync(cargoBin) ? `${cargoBin}${path.delimiter}${process.env.PATH || ''}` : process.env.PATH,
    };
    console.log(`Building local AionCore in ${args.aioncoreDir}...`);
    execFileSync('cargo', ['build', '--release', '-p', 'aionui-app'], {
      cwd: args.aioncoreDir,
      stdio: 'inherit',
      env,
    });
  }

  const binaryPath = args.binary || path.join(args.aioncoreDir, 'target', 'release', binaryName);
  const commit = readGitCommit(args.aioncoreDir);
  const baseVersion = readBinaryVersion(binaryPath);
  const version = commit ? `${baseVersion}-local+${commit.slice(0, 7)}` : `${baseVersion}-local`;

  const result = installLocalAioncore({
    projectRoot,
    platform,
    arch,
    binaryPath,
    version,
    commit,
    refreshManagedResources: args.refreshManagedResources,
  });

  console.log(`Local AionCore ready: ${result.manifest.version}`);
}

main();
