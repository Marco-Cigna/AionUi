/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { closeSync, fstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';

let reserveBeforeQuit = (): boolean => true;

/** Called before quit cleanup stops Core. Other platforms and ordinary quits pass through. */
export const canQuitForForkUpdate = (): boolean => reserveBeforeQuit();

/**
 * Windows checks hold read handles that deny write sharing from queueing
 * through completion. Keeping our writer open also prevents a check starting
 * between the idle decision and shutdown. Windows releases it at process exit.
 */
export function createForkUpdateLock(dir: string, pending: () => boolean, blocked: (busy: boolean) => void) {
  let handle: number | undefined;
  const release = () => {
    if (handle !== undefined) closeSync(handle);
    handle = undefined;
  };
  const reserve = (): boolean => {
    if (handle !== undefined) return true;
    try {
      mkdirSync(dir, { recursive: true });
      handle = openSync(path.join(dir, 'team-checks.lock'), 'a+');
      // On Windows openSync can succeed for a directory, unlike Core's file open.
      if (!fstatSync(handle).isFile()) throw new Error('Invalid team check lock file');
      return true;
    } catch (error) {
      release();
      const code = (error as NodeJS.ErrnoException).code;
      console.warn('[fork-update] Deferring shutdown because the team check lock is unavailable', code);
      blocked(code === 'EBUSY');
      return false;
    }
  };
  reserveBeforeQuit = () => !pending() || reserve();
  return { reserve, held: () => handle !== undefined, release };
}
