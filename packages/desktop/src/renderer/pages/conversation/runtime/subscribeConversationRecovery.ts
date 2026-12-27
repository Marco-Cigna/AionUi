/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';

/** A relay gap is conversation-scoped. A socket reset invalidates all mounted views. */
export const subscribeConversationRecovery = (id: string, recover: () => void) => {
  const offReconnect = ipcBridge.realtime?.reconnected?.on(recover);
  const offBridge = ipcBridge.realtime?.deliveryGap?.on(recover);
  const offGap = ipcBridge.conversation.deliveryGap?.on((event) => {
    if (event.conversation_id === id) recover();
  });
  return () => {
    offReconnect?.();
    offGap?.();
    offBridge?.();
  };
};
