/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import { subscribeConversationRecovery } from '@/renderer/pages/conversation/runtime/subscribeConversationRecovery';
import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const MAX_PREVIEW_BYTES = 4096;
const firstFrameMeasure = 'aionui.antigravity.preview.nextFrame';

/** Display only turn-scoped snapshots. No Markdown, message cache, selection or actions. */
const AntigravityPreview = memo(({ conversationId, running }: { conversationId: string; running: boolean }) => {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const turn = useRef('');
  const firstReceived = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!running) {
      turn.current = '';
      setText('');
    }
  }, [running]);

  useEffect(() => {
    let sequence = 0;
    const clear = () => {
      turn.current = '';
      firstReceived.current = undefined;
      setText('');
    };
    const offMessage = ipcBridge.conversation.responseStream.on((message) => {
      if (message.conversation_id !== conversationId) return;
      if (message.type === 'start') {
        clear();
        sequence = 0;
        turn.current = message.turn_id ?? '';
        return;
      }
      if (!turn.current || (message.turn_id && message.turn_id !== turn.current)) return;
      switch (message.type) {
        case 'content':
        case 'finish':
        case 'error':
          clear();
          break;
        case 'tool_call':
        case 'acp_tool_call':
        case 'permission':
        case 'acp_permission':
        case 'ask':
        case 'tips':
          setText('');
          break;
      }
    });
    const offPreview = ipcBridge.conversation.preview.on((event) => {
      if (!turn.current || event.conversation_id !== conversationId || event.turn_id !== turn.current) return;
      if (event.sequence <= sequence) return;
      if (
        event.sequence !== sequence + 1 ||
        typeof event.text !== 'string' ||
        event.text.length > MAX_PREVIEW_BYTES ||
        event.text.includes('\uFFFD') ||
        new TextEncoder().encode(event.text).length > MAX_PREVIEW_BYTES
      ) {
        clear();
        return;
      }
      sequence = event.sequence;
      if (sequence === 1 && event.text) firstReceived.current = performance.now();
      setText(event.text);
    });
    const offTerminal = ipcBridge.conversation.turnCompleted.on((event) => {
      if (event.session_id === conversationId && event.turn_id === turn.current && event.status === 'finished') clear();
    });
    const offReset = subscribeConversationRecovery(conversationId, clear);
    const offDisconnect = ipcBridge.realtime.disconnected.on(clear);
    return () => {
      turn.current = '';
      offDisconnect();
      offReset();
      offTerminal();
      offPreview();
      offMessage();
    };
  }, [conversationId]);

  // One bounded, content-free performance entry for the first render opportunity.
  // A frame callback is not proof of paint, nor a provider first-token timestamp.
  const visible = running && !!text;
  useLayoutEffect(() => {
    const start = firstReceived.current;
    if (!visible || start === undefined || !performance.measure || !performance.clearMeasures) return;
    const id = requestAnimationFrame(() => {
      firstReceived.current = undefined;
      performance.clearMeasures(firstFrameMeasure);
      performance.measure(firstFrameMeasure, { start, end: performance.now() });
    });
    return () => cancelAnimationFrame(id);
  }, [visible]);

  if (!visible) return null;
  return (
    <div
      role='note'
      aria-live='off'
      className='pointer-events-none select-none overflow-hidden py-8px text-14px text-t-secondary'
    >
      <div className='text-12px text-t-tertiary'>{t('preview.preview')}</div>
      <div dir='auto' className='whitespace-pre-wrap break-words line-clamp-4'>
        {text}
      </div>
    </div>
  );
});

export default AntigravityPreview;
