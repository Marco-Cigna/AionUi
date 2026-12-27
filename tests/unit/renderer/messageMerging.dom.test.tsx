/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { type PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import { emitter } from '@/renderer/utils/emitter';
import { usePendingConfirmationsRecovery } from '@/renderer/pages/conversation/Messages/usePendingConfirmationsRecovery';
import type { IMessageAcpToolCall, IMessageText, IMessageThinking } from '@/common/chat/chatLib';
import {
  MessageListLoadingProvider,
  MessageListProvider,
  MessagePaginationProvider,
  useAddOrUpdateMessage,
  normalizeDbMessage,
  useMessageLstCache,
  useLoadPreviousMessagePage,
  useMessageList,
  useReplaceWithAnchorWindow,
} from '@/renderer/pages/conversation/Messages/hooks';

vi.mock('@/common', () => ({
  ipcBridge: {
    realtime: { reconnected: { on: vi.fn().mockReturnValue(() => {}) } },
    conversation: {
      confirmation: { list: { invoke: vi.fn() }, remove: { on: vi.fn().mockReturnValue(() => {}) } },
      deliveryGap: { on: vi.fn().mockReturnValue(() => {}) },
      userCreated: {
        on: vi.fn().mockReturnValue(() => {}),
      },
      statusChanged: {
        on: vi.fn().mockReturnValue(() => {}),
      },
      turnCompleted: {
        on: vi.fn().mockReturnValue(() => {}),
      },
    },
    database: {
      getConversationMessages: {
        invoke: vi.fn(),
      },
    },
  },
}));

const CONVERSATION_ID = 'conversation-1';

function createTextMessage(msgId: string, content: string): IMessageText {
  return {
    id: `text-${msgId}-${content}`,
    type: 'text',
    msg_id: msgId,
    conversation_id: CONVERSATION_ID,
    position: 'left',
    content: {
      content,
    },
  };
}

function createThinkingMessage(msgId: string, content: string): IMessageThinking {
  return {
    id: `thinking-${msgId}-${content}`,
    type: 'thinking',
    msg_id: msgId,
    conversation_id: CONVERSATION_ID,
    position: 'left',
    content: {
      content,
      status: 'thinking',
    },
  };
}

function createThinkingDoneMessage(msgId: string, duration: number): IMessageThinking {
  return {
    id: `thinking-done-${msgId}`,
    type: 'thinking',
    msg_id: msgId,
    conversation_id: CONVERSATION_ID,
    position: 'left',
    content: {
      content: '',
      duration,
      status: 'done',
    },
  };
}

function createToolCallMessage(toolCallId: string): IMessageAcpToolCall {
  return {
    id: toolCallId,
    type: 'acp_tool_call',
    msg_id: toolCallId,
    conversation_id: CONVERSATION_ID,
    position: 'left',
    content: {
      session_id: 'session-1',
      update: {
        sessionUpdate: 'tool_call',
        tool_call_id: toolCallId,
        status: 'completed',
        title: 'Read file',
        kind: 'read',
      },
    },
  };
}

function TestWrapper({ children }: PropsWithChildren): JSX.Element {
  return <MessageListProvider value={[]}>{children}</MessageListProvider>;
}

function CacheWrapper({ children }: PropsWithChildren): JSX.Element {
  return (
    <MessageListLoadingProvider value={false}>
      <MessagePaginationProvider
        value={{ hasMoreBefore: false, hasMoreAfter: false, isLoadingBefore: false, isLoadingAnchor: false }}
      >
        <MessageListProvider value={[]}>{children}</MessageListProvider>
      </MessagePaginationProvider>
    </MessageListLoadingProvider>
  );
}

function useMessageHarness() {
  return {
    addOrUpdateMessage: useAddOrUpdateMessage(),
    messages: useMessageList(),
  };
}

function useAnchorMessageHarness() {
  return {
    addOrUpdateMessage: useAddOrUpdateMessage(),
    replaceWithAnchorWindow: useReplaceWithAnchorWindow(),
    messages: useMessageList(),
  };
}

async function flushMessageQueue(): Promise<void> {
  await act(async () => {
    vi.runAllTimers();
  });
}

describe('message merging', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('keeps text segments split when tool calls interrupt the same msg_id stream', async () => {
    const { result } = renderHook(() => useMessageHarness(), {
      wrapper: TestWrapper,
    });

    act(() => {
      result.current.addOrUpdateMessage(createTextMessage('msg-1', 'hello'));
      result.current.addOrUpdateMessage(createTextMessage('msg-1', ' world'));
    });
    await flushMessageQueue();

    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].type).toBe('text');
    expect((result.current.messages[0] as IMessageText).content.content).toBe('hello world');

    act(() => {
      result.current.addOrUpdateMessage(createToolCallMessage('tool-1'));
      result.current.addOrUpdateMessage(createTextMessage('msg-1', 'again'));
    });
    await flushMessageQueue();

    expect(result.current.messages.map((message) => message.type)).toEqual(['text', 'acp_tool_call', 'text']);
    expect((result.current.messages[0] as IMessageText).content.content).toBe('hello world');
    expect((result.current.messages[2] as IMessageText).content.content).toBe('again');
  });

  it('keeps thinking segments split when tool calls interrupt the same msg_id stream', async () => {
    const { result } = renderHook(() => useMessageHarness(), {
      wrapper: TestWrapper,
    });

    act(() => {
      result.current.addOrUpdateMessage(createThinkingMessage('msg-1', 'alpha'));
      result.current.addOrUpdateMessage(createThinkingMessage('msg-1', 'beta'));
    });
    await flushMessageQueue();

    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].type).toBe('thinking');
    expect((result.current.messages[0] as IMessageThinking).content.content).toBe('alphabeta');

    act(() => {
      result.current.addOrUpdateMessage(createToolCallMessage('tool-1'));
      result.current.addOrUpdateMessage(createThinkingMessage('msg-1', 'gamma'));
    });
    await flushMessageQueue();

    expect(result.current.messages.map((message) => message.type)).toEqual(['thinking', 'acp_tool_call', 'thinking']);
    expect((result.current.messages[0] as IMessageThinking).content.content).toBe('alphabeta');
    expect((result.current.messages[2] as IMessageThinking).content.content).toBe('gamma');
  });

  it('merges thinking done updates into the existing thinking message instead of appending a completion message', async () => {
    const { result } = renderHook(() => useMessageHarness(), {
      wrapper: TestWrapper,
    });

    act(() => {
      result.current.addOrUpdateMessage(createThinkingMessage('msg-1', 'alpha'));
      result.current.addOrUpdateMessage(createToolCallMessage('tool-1'));
      result.current.addOrUpdateMessage(createThinkingDoneMessage('msg-1', 4200));
    });
    await flushMessageQueue();

    expect(result.current.messages.map((message) => message.type)).toEqual(['thinking', 'acp_tool_call']);
    expect((result.current.messages[0] as IMessageThinking).content.status).toBe('done');
    expect((result.current.messages[0] as IMessageThinking).content.duration).toBe(4200);
  });

  it('ignores non-renderable transformed stream messages', async () => {
    const { result } = renderHook(() => useMessageHarness(), {
      wrapper: TestWrapper,
    });

    act(() => {
      result.current.addOrUpdateMessage(undefined);
    });
    await flushMessageQueue();

    expect(result.current.messages).toEqual([]);
  });

  it('keeps live-only and richer streaming messages when replacing with an anchor window', async () => {
    const { result } = renderHook(() => useAnchorMessageHarness(), {
      wrapper: TestWrapper,
    });

    act(() => {
      result.current.addOrUpdateMessage(createTextMessage('agent-1', 'partial streaming response'));
      result.current.addOrUpdateMessage(createTextMessage('agent-2', 'live tail'));
    });
    await flushMessageQueue();

    act(() => {
      result.current.replaceWithAnchorWindow(CONVERSATION_ID, [
        createTextMessage('user-anchor', 'anchor'),
        createTextMessage('agent-1', 'partial'),
      ]);
    });

    expect(result.current.messages.map((message) => message.msg_id)).toEqual(['user-anchor', 'agent-1', 'agent-2']);
    expect((result.current.messages[1] as IMessageText).content.content).toBe('partial streaming response');
    expect((result.current.messages[2] as IMessageText).content.content).toBe('live tail');
  });

  it('keeps one approval on reconnect and never resurrects one removed during a fetch', async () => {
    const list = vi.mocked(ipcBridge.conversation.confirmation.list.invoke);
    const pending = {
      id: 'a',
      call_id: 'a',
      title: 'Read',
      description: 'Read a file',
      command_type: 'read',
      options: [{ label: 'Yes', value: 'allow_once' }],
    };
    list.mockResolvedValue([pending, pending]);
    const { result } = renderHook(
      () => {
        usePendingConfirmationsRecovery(CONVERSATION_ID);
        return useMessageList();
      },
      { wrapper: CacheWrapper }
    );
    await act(async () => {
      await Promise.resolve();
    });
    const reconnect = vi.mocked(ipcBridge.realtime.reconnected.on).mock.calls.at(-1)![0];
    const remove = vi.mocked(ipcBridge.conversation.confirmation.remove.on).mock.calls.at(-1)![0];
    expect(result.current).toHaveLength(1);
    await act(async () => {
      reconnect({ timestamp: 1 });
    });
    expect(result.current).toHaveLength(1);
    await act(async () => {
      reconnect({ timestamp: 2 });
      remove({ conversation_id: CONVERSATION_ID, id: 'a' });
    });
    expect(result.current).toHaveLength(0);
    list.mockResolvedValue([pending]);
    await act(async () => {
      reconnect({ timestamp: 3 });
    });
    expect(result.current).toHaveLength(1);
    vi.advanceTimersByTime(10);
    list.mockResolvedValue([]);
    await act(async () => {
      reconnect({ timestamp: 4 });
    });
    expect(result.current).toHaveLength(0);
  });

  it.each([
    { initial: 'A', snapshot: 'ABC', chunk: 'CDE', offset: 2, expected: 'ABCDE' },
    { initial: '', snapshot: 'AB', chunk: 'CDE', offset: 2, expected: 'ABCDE' },
    { initial: 'A', snapshot: 'A', chunk: 'CDE', offset: 2, expected: 'A' },
    { initial: 'A', snapshot: 'AB', chunk: 'CDE', offset: 2, expected: 'ABCDE' },
  ])(
    'quarantines an offset hole until a checkpoint covers it ($initial / $snapshot)',
    async ({ initial, snapshot, chunk, offset, expected }) => {
      const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
      const page = (value: string, status: 'work' | 'finish' = 'work') => ({
        items: value ? [{ ...createTextMessage('reply', value), status }] : [],
        oldest_cursor: null,
        newest_cursor: null,
        has_more_before: false,
        has_more_after: false,
      });
      invoke
        .mockReset()
        .mockResolvedValueOnce(page(initial))
        .mockResolvedValueOnce(page(snapshot))
        .mockResolvedValueOnce(page('ABCDE', 'finish'));
      const { result, unmount } = renderHook(
        () => {
          useMessageLstCache(CONVERSATION_ID);
          return useMessageHarness();
        },
        { wrapper: CacheWrapper }
      );
      await act(async () => {
        await Promise.resolve();
      });
      const frame = { ...createTextMessage('reply', chunk), content: { content: chunk, offset_utf16: offset } };
      await act(async () => {
        result.current.addOrUpdateMessage(frame);
        result.current.addOrUpdateMessage(frame);
      });
      await flushMessageQueue();
      expect(result.current.messages[0]?.content).toMatchObject({ content: expected });
      expect(invoke).toHaveBeenCalledTimes(2);
      const finish = vi.mocked(ipcBridge.conversation.turnCompleted.on).mock.calls.at(-1)![0];
      await act(async () => {
        finish({ session_id: CONVERSATION_ID } as Parameters<typeof finish>[0]);
      });
      expect(result.current.messages[0].content).toMatchObject({ content: 'ABCDE' });
      expect(invoke).toHaveBeenCalledTimes(3);
      unmount();
    }
  );

  it('appends only the uncovered suffix on overlapping UTF-16 chunks without a reload', async () => {
    const { result } = renderHook(() => useMessageHarness(), { wrapper: TestWrapper });
    await act(async () => {
      result.current.addOrUpdateMessage(createTextMessage('r', 'A\u{1F9EA}B'));
      result.current.addOrUpdateMessage({
        ...createTextMessage('r', ''),
        content: { content: '\u{1F9EA}BC', offset_utf16: 1 },
      });
    });
    await flushMessageQueue();
    expect(result.current.messages[0].content).toMatchObject({ content: 'A\u{1F9EA}BC' });
  });

  it('deduplicates a checkpointed delta by UTF-16 position while keeping an intentional repeat', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    const page = (text: string) => ({
      items: [{ ...createTextMessage('reply', text), status: 'work' as const }],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });
    invoke.mockReset().mockResolvedValueOnce(page('🪴a')).mockResolvedValueOnce(page('🪴aa'));
    const { result, unmount } = renderHook(
      () => {
        useMessageLstCache(CONVERSATION_ID);
        return { items: useMessageList(), merge: useAddOrUpdateMessage() };
      },
      { wrapper: CacheWrapper }
    );
    await act(async () => {
      await Promise.resolve();
    });
    const reconnect = vi.mocked(ipcBridge.realtime.reconnected.on).mock.calls.at(-1)![0];
    await act(async () => {
      reconnect({ timestamp: 1 });
    });
    const delta = (offset_utf16: number) =>
      normalizeDbMessage({
        ...createTextMessage('reply', 'a'),
        content: { content: 'a', offset_utf16 },
      });
    await act(async () => {
      result.current.merge(delta(3));
      result.current.merge(delta(4));
      vi.runAllTimers();
    });
    expect(result.current.items[0].content).toMatchObject({ content: '🪴aaa' });
    unmount();
  });

  it('does not append a pre-recovery queued delta to an already final persisted reply', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockReset().mockResolvedValue({
      items: [{ ...createTextMessage('r', 'final'), status: 'finish' }],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });
    const { result } = renderHook(
      () => {
        useMessageLstCache(CONVERSATION_ID);
        return useMessageHarness();
      },
      { wrapper: CacheWrapper }
    );
    await act(async () => {
      await Promise.resolve();
    });
    const reconnect = vi.mocked(ipcBridge.realtime.reconnected.on).mock.calls.at(-1)![0];
    await act(async () => {
      result.current.addOrUpdateMessage(createTextMessage('r', 'nal'));
      reconnect({ timestamp: 1 });
    });
    await flushMessageQueue();
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].content).toMatchObject({ content: 'final' });
  });

  it('recovers older pages and shorter authoritative replies after a gap without a pending user row', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    const page = (items: IMessageText[], before: string | null = null) => ({
      items,
      oldest_cursor: before,
      newest_cursor: null,
      has_more_before: !!before,
      has_more_after: false,
    });
    const first = createTextMessage('anchor', 'start');
    const original = createTextMessage('r', 'wrong duplicated live text');
    const fixed: IMessageText = { ...createTextMessage('r', 'right'), status: 'finish' };
    invoke
      .mockReset()
      .mockResolvedValueOnce(page([first, original]))
      .mockResolvedValueOnce(page([createTextMessage('end', 'tail')], 'older'))
      .mockResolvedValueOnce(page([first, fixed]))
      .mockResolvedValueOnce(page([first, fixed, createTextMessage('end', 'tail')]));
    const { result, unmount } = renderHook(
      () => {
        useMessageLstCache(CONVERSATION_ID);
        return useMessageList();
      },
      { wrapper: CacheWrapper }
    );
    await act(async () => {
      await Promise.resolve();
    });
    const gap = vi.mocked(ipcBridge.conversation.deliveryGap.on).mock.calls.at(-1)![0];
    const finish = vi.mocked(ipcBridge.conversation.turnCompleted.on).mock.calls.at(-1)![0];
    await act(async () => {
      gap({ conversation_id: 'other', turn_id: 't', skipped: 1 });
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => {
      gap({ conversation_id: CONVERSATION_ID, turn_id: 't', skipped: 1 });
    });
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(result.current.map((m) => m.msg_id)).toEqual(['anchor', 'r', 'end']);
    expect(result.current[1].content).toMatchObject({ content: 'right' });
    await act(async () => {
      finish({ session_id: CONVERSATION_ID } as Parameters<typeof finish>[0]);
    });
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(result.current.map((m) => m.msg_id)).toEqual(['anchor', 'r', 'end']);
    unmount();
  });

  it('preserves older history when reconnect finishes before the initial page', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    const page = (msg: string, before: string | null) => ({
      items: [createTextMessage(msg, msg)],
      oldest_cursor: before,
      newest_cursor: null,
      has_more_before: !!before,
      has_more_after: false,
    });
    let resolve!: (value: ReturnType<typeof page>) => void;
    const pending = new Promise<ReturnType<typeof page>>((r) => {
      resolve = r;
    });
    invoke
      .mockReset()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(page('latest', 'older-cursor'))
      .mockResolvedValueOnce(page('earlier', null));
    const { result, unmount } = renderHook(
      () => {
        useMessageLstCache(CONVERSATION_ID);
        return { items: useMessageList(), previous: useLoadPreviousMessagePage(CONVERSATION_ID) };
      },
      { wrapper: CacheWrapper }
    );
    const reconnect = vi.mocked(ipcBridge.realtime.reconnected.on).mock.calls.at(-1)![0];
    await act(async () => {
      reconnect({ timestamp: 1 });
    });
    await act(async () => {
      resolve(page('stale', null));
    });
    await act(async () => {
      expect(await result.current.previous()).toBe(true);
    });
    expect(result.current.items.map((m) => m.msg_id)).toEqual(['earlier', 'latest']);
    unmount();
  });

  it('recovers a missing accepted bubble and its reply without posting the message again', async () => {
    vi.useFakeTimers();
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    const question = { ...createTextMessage('accepted', 'question'), position: 'right' as const };
    const answer = { ...createTextMessage('reply', 'answer'), status: 'finish' as const };
    const page = { oldest_cursor: null, newest_cursor: null, has_more_before: false, has_more_after: false };
    invoke
      .mockReset()
      .mockResolvedValueOnce({ ...page, items: [] })
      .mockResolvedValue({ ...page, items: [question, answer] });
    const { result, unmount } = renderHook(
      () => {
        useMessageLstCache(CONVERSATION_ID);
        return useMessageList();
      },
      { wrapper: CacheWrapper }
    );
    try {
      await act(async () => {
        emitter.emit('conversation.message.accepted', 'other', 'accepted');
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(invoke).toHaveBeenCalledTimes(1);
      await act(async () => {
        emitter.emit('conversation.message.accepted', CONVERSATION_ID, 'accepted');
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(result.current.map((m) => m.msg_id)).toEqual(['accepted', 'reply']);
      await act(async () => {
        emitter.emit('conversation.message.accepted', CONVERSATION_ID, 'accepted');
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(invoke).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it('cancels a missing-bubble check when the conversation closes', async () => {
    vi.useFakeTimers();
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockReset().mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });
    try {
      const { unmount } = renderHook(() => useMessageLstCache(CONVERSATION_ID), { wrapper: CacheWrapper });
      emitter.emit('conversation.message.accepted', CONVERSATION_ID, 'absent');
      unmount();
      await vi.advanceTimersByTimeAsync(2000);
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers a missed terminal on reconnect and discards an older overlapping snapshot', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    const page = (text: string) => ({
      items: [{ ...createTextMessage('reply', text), status: 'finish' as const }],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });
    let resolve!: (value: ReturnType<typeof page>) => void;
    const pending = new Promise<ReturnType<typeof page>>((r) => {
      resolve = r;
    });
    invoke
      .mockReset()
      .mockResolvedValueOnce(page('partial'))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(page('correct'));
    const { result } = renderHook(
      () => {
        useMessageLstCache(CONVERSATION_ID);
        return useMessageList();
      },
      { wrapper: CacheWrapper }
    );
    await act(async () => {
      await Promise.resolve();
    });
    const reconnect = vi.mocked(ipcBridge.realtime.reconnected.on).mock.calls.at(-1)![0];
    await act(async () => {
      reconnect({ timestamp: 1 });
      reconnect({ timestamp: 2 });
    });
    await act(async () => {
      resolve(page('stale'));
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0].content).toMatchObject({ content: 'correct' });
  });

  it('requests compact tool content when hydrating historical messages', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockClear();
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    renderHook(() => useMessageLstCache(CONVERSATION_ID), {
      wrapper: CacheWrapper,
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(invoke).toHaveBeenCalledWith({
      conversation_id: CONVERSATION_ID,
      limit: 50,
      content_mode: 'compact',
    });
  });

  it('flips a pending user message to finish when message.statusChanged arrives for it', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    let emitUserCreated: ((payload: any) => void) | undefined;
    let emitStatusChanged: ((payload: any) => void) | undefined;
    vi.mocked(ipcBridge.conversation.userCreated.on).mockImplementation((cb: any) => {
      emitUserCreated = cb;
      return () => {};
    });
    vi.mocked(ipcBridge.conversation.statusChanged.on).mockImplementation((cb: any) => {
      emitStatusChanged = cb;
      return () => {};
    });

    function useCacheAndListHarness() {
      useMessageLstCache(CONVERSATION_ID);
      return { messages: useMessageList() };
    }

    const { result } = renderHook(() => useCacheAndListHarness(), { wrapper: CacheWrapper });

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitUserCreated?.({
        conversation_id: CONVERSATION_ID,
        msg_id: 'msg-midturn-1',
        client_msg_id: 'client-1',
        content: 'sent mid-turn',
        position: 'right',
        status: 'pending',
        hidden: false,
        created_at: Date.now(),
      });
    });

    expect(
      (result.current.messages.find((m) => m.msg_id === 'msg-midturn-1') as IMessageText | undefined)?.status
    ).toBe('pending');

    act(() => {
      emitStatusChanged?.({
        user_id: 'user-1',
        conversation_id: CONVERSATION_ID,
        msg_id: 'msg-midturn-1',
        status: 'finish',
      });
    });

    expect(
      (result.current.messages.find((m) => m.msg_id === 'msg-midturn-1') as IMessageText | undefined)?.status
    ).toBe('finish');
  });

  it('ignores message.statusChanged for a different conversation', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    let emitUserCreated: ((payload: any) => void) | undefined;
    let emitStatusChanged: ((payload: any) => void) | undefined;
    vi.mocked(ipcBridge.conversation.userCreated.on).mockImplementation((cb: any) => {
      emitUserCreated = cb;
      return () => {};
    });
    vi.mocked(ipcBridge.conversation.statusChanged.on).mockImplementation((cb: any) => {
      emitStatusChanged = cb;
      return () => {};
    });

    function useCacheAndListHarness() {
      useMessageLstCache(CONVERSATION_ID);
      return { messages: useMessageList() };
    }

    const { result } = renderHook(() => useCacheAndListHarness(), { wrapper: CacheWrapper });

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitUserCreated?.({
        conversation_id: CONVERSATION_ID,
        msg_id: 'msg-midturn-2',
        content: 'sent mid-turn',
        position: 'right',
        status: 'pending',
        hidden: false,
        created_at: Date.now(),
      });
    });

    act(() => {
      emitStatusChanged?.({
        user_id: 'user-1',
        conversation_id: 'other-conversation',
        msg_id: 'msg-midturn-2',
        status: 'finish',
      });
    });

    expect(
      (result.current.messages.find((m) => m.msg_id === 'msg-midturn-2') as IMessageText | undefined)?.status
    ).toBe('pending');
  });

  it('reconciles a pending badge with the DB row when a turn completes for this conversation', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockResolvedValueOnce({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    let emitUserCreated: ((payload: any) => void) | undefined;
    let emitTurnCompleted: ((payload: any) => void) | undefined;
    vi.mocked(ipcBridge.conversation.userCreated.on).mockImplementation((cb: any) => {
      emitUserCreated = cb;
      return () => {};
    });
    vi.mocked(ipcBridge.conversation.turnCompleted.on).mockImplementation((cb: any) => {
      emitTurnCompleted = cb;
      return () => {};
    });

    function useCacheAndListHarness() {
      useMessageLstCache(CONVERSATION_ID);
      return { messages: useMessageList() };
    }

    const { result } = renderHook(() => useCacheAndListHarness(), { wrapper: CacheWrapper });

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitUserCreated?.({
        conversation_id: CONVERSATION_ID,
        msg_id: 'msg-midturn-3',
        content: 'sent mid-turn',
        position: 'right',
        status: 'pending',
        hidden: false,
        created_at: Date.now(),
      });
    });

    expect(
      (result.current.messages.find((m) => m.msg_id === 'msg-midturn-3') as IMessageText | undefined)?.status
    ).toBe('pending');

    // The reconcile reload returns the DB's authoritative 'finish' row — the
    // missed live statusChanged event never arrived, so this is the only
    // path that heals the badge.
    invoke.mockResolvedValueOnce({
      items: [
        {
          id: 'msg-midturn-3',
          msg_id: 'msg-midturn-3',
          conversation_id: CONVERSATION_ID,
          type: 'text',
          position: 'right',
          status: 'finish',
          hidden: false,
          created_at: Date.now(),
          content: { content: 'sent mid-turn' },
        },
      ],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    invoke.mockClear();

    act(() => {
      emitTurnCompleted?.({ session_id: CONVERSATION_ID, turn_id: 'turn-1' });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(invoke).toHaveBeenCalled();
    expect(
      (result.current.messages.find((m) => m.msg_id === 'msg-midturn-3') as IMessageText | undefined)?.status
    ).toBe('finish');
  });

  it('does not reload on turnCompleted when there is no pending right-position message', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    let emitTurnCompleted: ((payload: any) => void) | undefined;
    vi.mocked(ipcBridge.conversation.turnCompleted.on).mockImplementation((cb: any) => {
      emitTurnCompleted = cb;
      return () => {};
    });

    renderHook(() => useMessageLstCache(CONVERSATION_ID), { wrapper: CacheWrapper });

    await act(async () => {
      await Promise.resolve();
    });

    invoke.mockClear();

    act(() => {
      emitTurnCompleted?.({ session_id: CONVERSATION_ID, turn_id: 'turn-1' });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(invoke).not.toHaveBeenCalled();
  });

  it('ignores turnCompleted for a different conversation even with a pending row', async () => {
    const invoke = vi.mocked(ipcBridge.database.getConversationMessages.invoke);
    invoke.mockResolvedValue({
      items: [],
      oldest_cursor: null,
      newest_cursor: null,
      has_more_before: false,
      has_more_after: false,
    });

    let emitUserCreated: ((payload: any) => void) | undefined;
    let emitTurnCompleted: ((payload: any) => void) | undefined;
    vi.mocked(ipcBridge.conversation.userCreated.on).mockImplementation((cb: any) => {
      emitUserCreated = cb;
      return () => {};
    });
    vi.mocked(ipcBridge.conversation.turnCompleted.on).mockImplementation((cb: any) => {
      emitTurnCompleted = cb;
      return () => {};
    });

    function useCacheAndListHarness() {
      useMessageLstCache(CONVERSATION_ID);
      return { messages: useMessageList() };
    }

    renderHook(() => useCacheAndListHarness(), { wrapper: CacheWrapper });

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitUserCreated?.({
        conversation_id: CONVERSATION_ID,
        msg_id: 'msg-midturn-4',
        content: 'sent mid-turn',
        position: 'right',
        status: 'pending',
        hidden: false,
        created_at: Date.now(),
      });
    });

    invoke.mockClear();

    act(() => {
      emitTurnCompleted?.({ session_id: 'other-conversation', turn_id: 'turn-1' });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(invoke).not.toHaveBeenCalled();
  });
});
