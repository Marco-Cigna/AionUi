/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TChatConversation } from '@/common/config/storage';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { navigateMock, requestPrefillMock, routeState } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  requestPrefillMock: vi.fn(),
  routeState: { id: 'current-conversation' as string | undefined },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'cron.status.defaultPrompt' ? 'Create with /cron in AionUi' : key),
  }),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock,
    useParams: () => ({ id: routeState.id }),
  };
});

vi.mock('@/common', () => ({
  ipcBridge: {
    conversation: {
      remove: { invoke: vi.fn() },
      update: { invoke: vi.fn() },
    },
  },
}));

vi.mock('@/renderer/hooks/chat/useSendBoxDraft', () => ({
  requestConversationSendBoxPrefill: requestPrefillMock,
}));

vi.mock('@/renderer/pages/conversation/utils/conversationCache', () => ({
  refreshConversationCache: vi.fn(),
}));

vi.mock('@/renderer/utils/emitter', () => ({
  emitter: { emit: vi.fn() },
}));

vi.mock('@/renderer/utils/ui/focus', () => ({
  blockMobileInputFocus: vi.fn(),
  blurActiveElement: vi.fn(),
}));

import { useConversationActions } from '@/renderer/pages/conversation/GroupedHistory/hooks/useConversationActions';
import { ipcBridge } from '@/common';
import { emitter } from '@/renderer/utils/emitter';
import { Modal, Message } from '@arco-design/web-react';

const makeConversation = (id: string, type: TChatConversation['type']): TChatConversation =>
  ({
    id,
    type,
    name: id,
    created_at: 1,
    modified_at: 1,
    extra: type === 'acp' ? { backend: 'claude' } : {},
    model: {},
  }) as TChatConversation;

const renderActions = (onSessionClick?: () => void, selected = new Set<string>(), setSelected = vi.fn()) =>
  renderHook(() =>
    useConversationActions({
      batchMode: false,
      onSessionClick,
      selectedConversationIds: selected,
      setSelectedConversationIds: setSelected,
      toggleSelectedConversation: vi.fn(),
      markAsRead: vi.fn(),
    })
  );

describe('direct sidebar deletion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeState.id = 'current-conversation';
    vi.spyOn(Message, 'success').mockImplementation(vi.fn());
    vi.spyOn(Message, 'error').mockImplementation(vi.fn());
    vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn());
  });

  it('waits for confirmation, refreshes the list and leaves the deleted chat', async () => {
    const { result } = renderActions();
    const remove = vi.mocked(ipcBridge.conversation.remove.invoke).mockResolvedValue(true);
    act(() => result.current.handleDelete(makeConversation('current-conversation', 'acp')));
    const dialog = vi.mocked(Modal.confirm).mock.calls[0][0];
    expect(dialog.okButtonProps?.status).toBe('danger');
    expect(dialog.content).toContain('conversation.history.deleteWorkspaceWarning');
    expect(remove).not.toHaveBeenCalled();
    await act(async () => {
      await dialog.onOk?.();
    });
    expect(remove).toHaveBeenCalledWith({ id: 'current-conversation' });
    expect(emitter.emit).toHaveBeenCalledWith('conversation.deleted', 'current-conversation');
    expect(emitter.emit).toHaveBeenCalledWith('chat.history.refresh');
    expect(navigateMock).toHaveBeenCalledWith('/', { replace: true });
  });

  it('keeps failed batch items selected and leaves the active chat alone', async () => {
    const setSelected = vi.fn();
    const { result } = renderActions(undefined, new Set(['a', 'b', 'c']), setSelected);
    vi.mocked(ipcBridge.conversation.remove.invoke)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('busy'));
    act(() => result.current.handleDelete());
    await act(async () => {
      await vi.mocked(Modal.confirm).mock.calls[0][0].onOk?.();
    });
    expect(setSelected).toHaveBeenCalledWith(new Set(['b', 'c']));
    expect(emitter.emit).toHaveBeenCalledWith('conversation.deleted', 'a');
    expect(emitter.emit).not.toHaveBeenCalledWith('conversation.deleted', 'b');
    expect(Message.error).toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });
});

describe('create scheduled task conversation action', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeState.id = 'current-conversation';
  });

  it('prefills the current editable conversation without navigating', () => {
    const { result } = renderActions();

    act(() => result.current.handleCreateCronTask(makeConversation('current-conversation', 'acp')));

    expect(requestPrefillMock).toHaveBeenCalledWith('current-conversation', 'Create with /cron in AionUi');
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('queues the target-scoped prefill before navigating to a background conversation', () => {
    const onSessionClick = vi.fn();
    const { result } = renderActions(onSessionClick);

    act(() => result.current.handleCreateCronTask(makeConversation('background-conversation', 'aionrs')));

    expect(requestPrefillMock).toHaveBeenCalledWith('background-conversation', 'Create with /cron in AionUi');
    expect(navigateMock).toHaveBeenCalledWith('/conversation/background-conversation');
    expect(requestPrefillMock.mock.invocationCallOrder[0]).toBeLessThan(navigateMock.mock.invocationCallOrder[0]);
    expect(onSessionClick).toHaveBeenCalledOnce();
  });

  it.each(['openclaw-gateway', 'nanobot', 'remote', 'gemini', 'codex'])(
    'routes the read-only %s conversation to a draft-preserving Guid prefill',
    (type) => {
      const { result } = renderActions();

      act(() => result.current.handleCreateCronTask(makeConversation(`readonly-${type}`, type)));

      expect(requestPrefillMock).not.toHaveBeenCalled();
      expect(navigateMock).toHaveBeenCalledWith('/guid', {
        state: {
          prefillPrompt: 'Create with /cron in AionUi',
          preservePrefillDraft: true,
          focusPrefill: true,
        },
      });
    }
  );
});
