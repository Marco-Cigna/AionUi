/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationContextValue } from '@/renderer/hooks/context/ConversationContext';
import AcpChat from '@/renderer/pages/conversation/platforms/acp/AcpChat';
import AntigravityPreview from '@/renderer/pages/conversation/platforms/acp/AntigravityPreview';

function channel() {
  const callbacks = new Set<(event: unknown) => void>();
  return {
    on: (cb: (event: unknown) => void) => {
      callbacks.add(cb);
      return () => callbacks.delete(cb);
    },
    send: (event: unknown) => {
      for (const cb of callbacks) cb(event);
    },
    callbacks,
  };
}

const streams = vi.hoisted(() => ({
  conversation: { preview: channel(), responseStream: channel(), deliveryGap: channel(), turnCompleted: channel() },
  realtime: { disconnected: channel(), reconnected: channel(), deliveryGap: channel() },
}));

vi.mock('@/common', () => ({ ipcBridge: streams }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: () => 'Preview' }) }));
afterEach(cleanup);

const state = vi.hoisted(() => ({
  values: [] as ConversationContextValue[],
  tick: () => {},
  passthrough: ({ children }: React.PropsWithChildren) => children,
}));

vi.mock('@/renderer/pages/conversation/platforms/acp/useAcpMessage', () => ({
  useAcpMessage: () => {
    const [step, update] = React.useState(0);
    state.tick = () => update((prev) => prev + 1);
    return { step, running: true };
  },
}));

// A memoized history row subscribes to the real context just like MarkdownView.
vi.mock('@/renderer/pages/conversation/Messages/MessageList', async () => {
  const { memo } = await import('react');
  const { useConversationContext } = await import('@/renderer/hooks/context/ConversationContext');
  return {
    default: memo(() => {
      state.values.push(useConversationContext());
      return null;
    }),
  };
});

vi.mock('@/renderer/pages/conversation/Messages/hooks', () => ({
  MessageListLoadingProvider: state.passthrough,
  MessageListProvider: state.passthrough,
  MessagePaginationProvider: state.passthrough,
  useMessageLstCache: vi.fn(),
}));
vi.mock('@/renderer/pages/conversation/Messages/artifacts', () => ({
  ConversationArtifactProvider: state.passthrough,
}));
vi.mock('@/renderer/pages/conversation/Messages/usePendingConfirmationsRecovery', () => ({
  usePendingConfirmationsRecovery: vi.fn(),
}));
vi.mock('@/renderer/pages/conversation/PlanBar/usePlanRecovery', () => ({ usePlanRecovery: vi.fn() }));
vi.mock('@/renderer/pages/team/hooks/TeamPermissionContext', () => ({ useTeamPermission: () => null }));
vi.mock('@/renderer/components/layout/FlexFullContainer', () => ({ default: state.passthrough }));
vi.mock('@/renderer/pages/conversation/PlanBar/ConversationPlanBar', () => ({ default: () => null }));
vi.mock('@/renderer/pages/conversation/platforms/acp/AcpE2EStreamInjector', () => ({ default: () => null }));
vi.mock('@/renderer/pages/conversation/platforms/acp/AcpSendBox', () => ({ default: () => null }));

describe('ACP conversation context during streaming', () => {
  const send = (type: string, turn = 't') =>
    act(() => streams.conversation.responseStream.send({ type, conversation_id: 'a', turn_id: turn }));
  const preview = (sequence: number, text: string, turn = 't', conversation = 'a') =>
    act(() => streams.conversation.preview.send({ conversation_id: conversation, turn_id: turn, sequence, text }));

  it('isolates plain-text previews from history and clears on canonical content', () => {
    state.values.length = 0;
    const view = render(<AcpChat backend='antigravity' conversation_id='a' />);
    preview(1, 'before start');
    expect(view.queryByRole('note')).toBeNull();
    send('start');
    preview(1, 'wrong turn', 'old');
    preview(1, 'wrong conversation', 't', 'other');
    expect(view.queryByRole('note')).toBeNull();
    const text = '<img src=x>[open](https://example.org)';
    preview(1, text);
    expect(view.getByRole('note').textContent).toContain(text);
    expect(view.container.querySelector('img, a, button')).toBeNull();
    preview(1, 'duplicate');
    expect(view.getByRole('note').textContent).toContain(text);
    send('tool_call');
    expect(view.queryByRole('note')).toBeNull();
    preview(2, 'next step');
    send('finish', 'previous');
    expect(view.getByRole('note').textContent).toContain('next step');
    send('content');
    preview(3, 'late');
    expect(view.queryByRole('note')).toBeNull();
    expect(state.values).toHaveLength(1);
    view.unmount();
    expect(streams.conversation.preview.callbacks.size).toBe(0);
    expect(streams.realtime.disconnected.callbacks.size).toBe(0);
  });

  it.each(['finish', 'error', 'gap', 'disconnect', 'resync', 'stop', 'sequence', 'oversize', 'unicode'])(
    'drops and fences stale previews after %s',
    (reason) => {
      const view = render(<AntigravityPreview conversationId='a' running />);
      send('start');
      preview(1, 'pending');
      expect(view.getByRole('note').textContent).toContain('pending');
      switch (reason) {
        case 'gap':
          act(() => streams.conversation.deliveryGap.send({ conversation_id: 'a' }));
          break;
        case 'disconnect':
          act(() => streams.realtime.disconnected.send(undefined));
          break;
        case 'resync':
          act(() => streams.realtime.reconnected.send({}));
          break;
        case 'stop':
          view.rerender(<AntigravityPreview conversationId='a' running={false} />);
          view.rerender(<AntigravityPreview conversationId='a' running />);
          break;
        case 'sequence':
          preview(3, 'missing predecessor');
          break;
        case 'oversize':
          preview(2, '中'.repeat(1400));
          break;
        case 'unicode':
          preview(2, '\uFFFD');
          break;
        default:
          send(reason);
      }
      preview(2, 'late');
      expect(view.queryByRole('note')).toBeNull();
      send('start', 'next');
      preview(1, 'next', 'next');
      expect(view.getByRole('note').textContent).toContain('next');
    }
  );

  it('leaves history subscribers alone when the chat receives stream-only state', () => {
    state.values.length = 0;
    render(<AcpChat backend='codex' conversation_id='a' workspace='/one' />);
    act(() => state.tick());
    act(() => state.tick());
    expect(state.values).toHaveLength(1);
  });

  it('publishes changed workspace, identity and capabilities even when streaming', () => {
    const { rerender } = render(<AcpChat backend='codex' conversation_id='a' workspace='/one' />);
    const next: ConversationContextValue = {
      type: 'acp',
      conversation_id: 'b',
      workspace: '/two',
      cron_job_id: 'scheduled',
      hideSendBox: true,
      loadedSkills: ['tasks'],
      loadedMcpServers: ['test'],
      loadedMcpStatuses: [],
      assistantId: 'worker',
      forkCapability: { at_turn: true },
      promptCapability: { audio: true, image: true },
    };
    const current = { ...next };
    rerender(<AcpChat backend='codex' {...current} />);
    expect(state.values.at(-1)).toEqual(next);
    for (const key of Object.keys(next) as (keyof ConversationContextValue)[]) {
      if (key === 'type') continue;
      Object.assign(current, { [key]: key === 'conversation_id' ? 'c' : undefined });
      rerender(<AcpChat backend='codex' {...current} />);
      expect(state.values.at(-1)).toEqual(current);
    }
  });
});
