/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * useAutoScroll - Auto-scroll hook for a plain scroll container
 *
 * Strategy:
 * - Track whether the user has intentionally scrolled away from the bottom.
 * - Observe content/scroller size changes and keep the list pinned to bottom
 *   only while auto-follow mode is active.
 * - Use DOM-native scrollIntoView for explicit message jumps.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TMessage } from '@/common/chat/chatLib';

const FOLLOW_BOTTOM_THRESHOLD_PX = 4;

interface UseAutoScrollOptions {
  messages: TMessage[];
  itemCount: number;
}

interface ScrollElementIntoViewOptions {
  behavior?: ScrollBehavior;
  block?: ScrollLogicalPosition;
}

interface UseAutoScrollReturn {
  handleScrollerRef: (ref: HTMLDivElement | null) => void;
  handleContentRef: (ref: HTMLDivElement | null) => void;
  handleScroll: (e: React.UIEvent<HTMLDivElement>) => void;
  handleWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
  showScrollButton: boolean;
  scrollToBottom: () => void;
  scrollElementIntoView: (element: HTMLElement | null, options?: ScrollElementIntoViewOptions) => void;
  hideScrollButton: () => void;
}

const getBottomGap = (element: HTMLElement): number => {
  return element.scrollHeight - element.clientHeight - element.scrollTop;
};

export function useAutoScroll({ messages, itemCount }: UseAutoScrollOptions): UseAutoScrollReturn {
  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null);
  const [contentEl, setContentEl] = useState<HTMLDivElement | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);

  const hasItems = itemCount > 0;
  const followingRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const previousListLengthRef = useRef(messages.length);
  const previousLastMessageRef = useRef<TMessage | undefined>(messages[messages.length - 1]);
  const pendingAutoFollowFrameRef = useRef<number | null>(null);

  const cancelPendingFollow = useCallback(() => {
    if (pendingAutoFollowFrameRef.current === null) return;
    cancelAnimationFrame(pendingAutoFollowFrameRef.current);
    pendingAutoFollowFrameRef.current = null;
  }, []);

  // Jump synchronously. A smooth scroll targets an old height and can still
  // be in flight when the next streaming update changes the bottom.
  const scrollToBottom = useCallback(() => {
    if (!scrollerEl || !hasItems) return;
    followingRef.current = true;
    scrollerEl.scrollTo({
      top: Math.max(0, scrollerEl.scrollHeight - scrollerEl.clientHeight),
      behavior: 'auto',
    });
    lastScrollTopRef.current = scrollerEl.scrollTop;
    setShowScrollButton(false);
  }, [hasItems, scrollerEl]);

  const scheduleAutoFollow = useCallback(() => {
    if (!scrollerEl || !followingRef.current || pendingAutoFollowFrameRef.current !== null) return;
    // Coalesce rapid token and layout updates without postponing the next frame.
    pendingAutoFollowFrameRef.current = requestAnimationFrame(() => {
      pendingAutoFollowFrameRef.current = null;
      if (!followingRef.current) return;
      if (getBottomGap(scrollerEl) > 2) scrollToBottom();
      else lastScrollTopRef.current = scrollerEl.scrollTop;
    });
  }, [scrollerEl, scrollToBottom]);

  const handleScrollerRef = useCallback((ref: HTMLDivElement | null) => {
    setScrollerEl(ref);
  }, []);

  const handleContentRef = useCallback((ref: HTMLDivElement | null) => {
    setContentEl(ref);
  }, []);

  const hideScrollButton = useCallback(() => {
    // A history jump must take precedence over an already queued follow frame.
    followingRef.current = false;
    cancelPendingFollow();
    setShowScrollButton(false);
  }, [cancelPendingFollow]);

  const scrollElementIntoView = useCallback(
    (element: HTMLElement | null, options?: ScrollElementIntoViewOptions) => {
      if (!element) return;
      hideScrollButton();
      element.scrollIntoView({
        behavior: options?.behavior ?? 'smooth',
        block: options?.block ?? 'start',
        inline: 'nearest',
      });
      if (scrollerEl) setShowScrollButton(getBottomGap(scrollerEl) > FOLLOW_BOTTOM_THRESHOLD_PX);
    },
    [hideScrollButton, scrollerEl]
  );

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const panel = e.currentTarget;
    const atBottom = getBottomGap(panel) <= FOLLOW_BOTTOM_THRESHOLD_PX;
    // A delayed event for our own downward move may arrive after the content
    // grows again. Only actual upward movement should interrupt live output.
    if (atBottom) followingRef.current = true;
    else if (panel.scrollTop < lastScrollTopRef.current) followingRef.current = false;
    lastScrollTopRef.current = panel.scrollTop;
    setShowScrollButton(!followingRef.current);
  }, []);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      // Let the browser apply an upward wheel gesture before the next follow.
      if (e.deltaY < 0) cancelPendingFollow();
    },
    [cancelPendingFollow]
  );

  useEffect(() => {
    if (!scrollerEl || !contentEl) return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current) scheduleAutoFollow();
      else if (scrollerEl.clientHeight > 0) setShowScrollButton(getBottomGap(scrollerEl) > FOLLOW_BOTTOM_THRESHOLD_PX);
    });
    observer.observe(scrollerEl);
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [contentEl, scheduleAutoFollow, scrollerEl]);

  useEffect(() => {
    if (hasItems) scheduleAutoFollow();
    return cancelPendingFollow;
  }, [cancelPendingFollow, hasItems, scheduleAutoFollow]);

  useEffect(() => {
    const currentListLength = messages.length;
    const previousLength = previousListLengthRef.current;
    const lastMessage = messages[messages.length - 1];
    const previousLastMessage = previousLastMessageRef.current;
    const isNewMessage = currentListLength > previousLength;
    const isLastMessageUpdated = currentListLength > 0 && lastMessage !== previousLastMessage;

    previousListLengthRef.current = currentListLength;
    previousLastMessageRef.current = lastMessage;

    if (
      isNewMessage &&
      isLastMessageUpdated &&
      lastMessage?.position === 'right' &&
      lastMessage.id !== previousLastMessage?.id
    ) {
      followingRef.current = true;
    }
    if (isNewMessage || isLastMessageUpdated) scheduleAutoFollow();
  }, [messages, scheduleAutoFollow]);

  return {
    handleScrollerRef,
    handleContentRef,
    handleScroll,
    handleWheel,
    showScrollButton,
    scrollToBottom,
    scrollElementIntoView,
    hideScrollButton,
  };
}
