/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TMessage } from '@/common/chat/chatLib';
import { ipcBridge } from '@/common';
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildMessageAnchors, type MessageAnchorItem } from './anchors';

/** Seed the rail from turn previews; visible messages supply live updates before history catches up. */
export const useConversationAnchors = (
  conversationId: string | undefined,
  liveMessages: TMessage[]
): MessageAnchorItem[] => {
  const [historyAnchors, setHistoryAnchors] = useState<MessageAnchorItem[]>([]);
  // Guards against a stale conversation's response landing after a switch.
  const requestedIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    requestedIdRef.current = conversationId;
    if (!conversationId) {
      setHistoryAnchors([]);
      return;
    }

    let cancelled = false;
    // Drop the previous conversation's ticks immediately, so the rail never shows
    // one conversation's anchors while another is open.
    setHistoryAnchors([]);

    ipcBridge.database.getMessageAnchors
      .invoke({ conversation_id: conversationId })
      .then((rows) => {
        if (cancelled || requestedIdRef.current !== conversationId) return;
        setHistoryAnchors(
          rows.map((row, i) => ({
            index: i + 1,
            messageId: row.message_id,
            msgId: row.msg_id ?? undefined,
            question: row.question,
            answer: row.answer,
          }))
        );
      })
      .catch(() => {
        // Best-effort: the rail still works off the in-memory list, it just starts
        // at whatever the chat area has paged in.
        if (cancelled || requestedIdRef.current !== conversationId) return;
        setHistoryAnchors([]);
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  const liveAnchors = useMemo(
    () => buildMessageAnchors(liveMessages.filter((message) => message.conversation_id === conversationId)),
    [conversationId, liveMessages]
  );

  return useMemo(() => {
    if (!historyAnchors.length || requestedIdRef.current !== conversationId) return liveAnchors;
    if (!liveAnchors.length) return historyAnchors;
    const byId = new Map(liveAnchors.map((anchor) => [anchor.messageId, anchor]));
    const byMsgId = new Map(liveAnchors.filter((anchor) => anchor.msgId).map((anchor) => [anchor.msgId, anchor]));
    const matched = new Set<MessageAnchorItem>();
    const result = historyAnchors.map((anchor) => {
      const live = byId.get(anchor.messageId) ?? (anchor.msgId ? byMsgId.get(anchor.msgId) : undefined);
      if (!live) return anchor;
      matched.add(live);
      return { ...anchor, question: live.question, answer: live.answer || anchor.answer };
    });
    for (const anchor of liveAnchors) {
      if (!matched.has(anchor)) result.push({ ...anchor, index: result.length + 1 });
    }
    return result;
  }, [conversationId, historyAnchors, liveAnchors]);
};
