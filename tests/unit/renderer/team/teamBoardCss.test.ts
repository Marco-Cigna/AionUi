/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Guards the team board's styling where it actually breaks: in the CSS that gets generated.
 *
 * The board once shipped `border-border-2` and `bg-bg-1` on every card. UnoCSS emits no rule
 * for either, so the cards rendered with no border and no background while every DOM test
 * stayed green (jsdom loads no stylesheets). These tests run the real generator and read the
 * real Arco stylesheet instead.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { createGenerator, type UnoGenerator } from 'unocss';
import { beforeAll, describe, expect, it } from 'vitest';

import unoConfig from '../../../../uno.config';

const repoRoot = path.join(__dirname, '../../../..');
const teamPagesDir = path.join(repoRoot, 'packages/desktop/src/renderer/pages/team');

/** Utility classes the board, its drawers and the activity lanes rely on for surfaces and text. */
const TEAM_BOARD_CLASSES = [
  'border-arco-1',
  'border-arco-2',
  'border-arco-3',
  'bg-fill-2',
  'bg-1',
  'bg-2',
  'text-t-primary',
  'text-t-secondary',
  'border-[color:var(--border-base)]',
  'flex-[1_0_240px]',
  'min-w-240px',
  'max-w-[360px]',
];

/** Look like theme utilities but generate nothing with this config. */
const NO_OP_PATTERN = /\b(?:border-border|bg-bg|text-text)-\d\b/;

let uno: UnoGenerator;

beforeAll(async () => {
  uno = await createGenerator(unoConfig);
});

const cssFor = async (cls: string): Promise<string> => (await uno.generate(cls, { preflights: false })).css;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(tsx|ts)$/.test(name) ? [full] : [];
  });

describe('team board utility classes', () => {
  it.each(TEAM_BOARD_CLASSES)('%s emits a CSS rule', async (cls) => {
    expect(await cssFor(cls), `UnoCSS emitted no rule for .${cls}`).toMatch(/\{[^}]+\}/);
  });

  it('emits nothing for the look-alike classes the guard below rejects', async () => {
    expect(await cssFor('border-border-2')).toBe('');
    expect(await cssFor('bg-bg-1')).toBe('');
  });

  it('keeps those no-op classes out of every team page file', () => {
    const offenders = sourceFiles(teamPagesDir)
      .filter((file) => NO_OP_PATTERN.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(repoRoot, file));
    expect(offenders).toEqual([]);
  });
});

describe('Arco colour scales used by the board status colours', () => {
  const arco = readFileSync(path.join(repoRoot, 'node_modules/@arco-design/web-react/dist/css/arco.css'), 'utf8');
  const definitions = (name: string): number => arco.match(new RegExp(`--${name}:`, 'g'))?.length ?? 0;

  it.each(['success-6', 'warning-6', 'danger-6', 'purple-6', 'arcoblue-6', 'gray-6', 'gold-6', 'primary-6'])(
    '--%s is defined for the light and the dark theme',
    (name) => {
      // The CSS modules paint `rgb(var(--name))`; an undefined variable would leave that colour unpainted.
      expect(definitions(name)).toBeGreaterThanOrEqual(2);
    }
  );
});
