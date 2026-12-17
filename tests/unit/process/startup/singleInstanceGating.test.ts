/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import { createQuitRelaunch, shouldRegisterBackendStartup } from '@/process/startup/singleInstanceGating';

describe('reopening during shutdown', () => {
  it('schedules one fresh launch even when the user clicks repeatedly', () => {
    const relaunch = vi.fn();
    const request = createQuitRelaunch(relaunch);
    request(['--profile=test'], 'aionui://open');
    request([]);
    expect(relaunch.mock.calls).toEqual([[['--profile=test', 'aionui://open']]]);
  });

  it('can retry after failing to schedule a launch', () => {
    const relaunch = vi.fn().mockImplementationOnce(() => {
      throw new Error('relaunch failed');
    });
    const request = createQuitRelaunch(relaunch);
    expect(() => request([])).toThrow('relaunch failed');
    request([]);
    expect(relaunch).toHaveBeenCalledTimes(2);
  });
});

describe('shouldRegisterBackendStartup', () => {
  it('registers the backend startup flow only for the single-instance lock owner', () => {
    expect(shouldRegisterBackendStartup(true)).toBe(true);
  });

  it('never registers backend startup for a lock-losing instance', () => {
    expect(shouldRegisterBackendStartup(false)).toBe(false);
  });
});
