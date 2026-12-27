/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useConversationRuntimeView } from '@/renderer/pages/conversation/runtime/useConversationRuntimeView';
import { resetConversationRuntimeViewStoreForTest } from '@/renderer/pages/conversation/runtime/conversationRuntimeViewStore';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  reconnect: vi.fn((_callback: () => void) => () => {}),
  generating: vi.fn(),
  waiting: vi.fn(),
}));

vi.mock('@/common', () => ({
  ipcBridge: { realtime: { reconnected: { on: mocks.reconnect } }, conversation: {} },
}));
vi.mock('@/renderer/pages/conversation/utils/conversationCache', () => ({ getConversationOrNull: mocks.read }));
vi.mock('@/renderer/pages/conversation/GroupedHistory/hooks/useConversationListSync', () => ({
  reconcileGeneratingFromRuntime: mocks.generating,
  reconcileWaitingConfirmationFromRuntime: mocks.waiting,
}));

it('keeps Stop available if an old reconnect response arrives after send acceptance', async () => {
  resetConversationRuntimeViewStoreForTest();
  let resolve!: (value: unknown) => void;
  const stale = new Promise((r) => {
    resolve = r;
  });
  const idle = { runtime: { state: 'idle', is_processing: false, can_send_message: true, turn_id: null } };
  mocks.read.mockResolvedValueOnce(idle).mockReturnValueOnce(stale);
  const { result, unmount } = renderHook(() => useConversationRuntimeView('chat'));
  await act(async () => {
    await Promise.resolve();
  });
  const reconnect = mocks.reconnect.mock.calls[0][0];
  act(() => {
    reconnect();
    result.current.markSendStarted();
    result.current.markSendAccepted('new', {
      state: 'running',
      can_send_message: false,
      has_task: true,
      task_status: 'running',
      is_processing: true,
      pending_confirmations: 0,
      turn_id: 'new',
    });
  });
  await act(async () => {
    resolve(idle);
  });
  expect(result.current.activeTurnId).toBe('new');
  expect(result.current.canSendMessage).toBe(false);
  expect(mocks.generating).toHaveBeenLastCalledWith('chat', true);
  expect(mocks.waiting).toHaveBeenCalledTimes(1);
  unmount();
});
