/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { render } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.UTC(2026, 10, 28, 1, 0, 0);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string, options?: Record<string, unknown>) => {
      const text = fallback ?? key;
      if (!options) return text;
      return Object.entries(options).reduce((acc, [name, value]) => acc.replaceAll(`{{${name}}}`, String(value)), text);
    },
    i18n: { language: 'en-US' },
  }),
}));

vi.mock('@arco-design/web-react', () => ({
  Popover: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

vi.mock('swr', () => ({ default: () => ({ data: undefined }) }));
vi.mock('@/renderer/pages/conversation/utils/conversationCache', () => ({ getConversationOrNull: vi.fn() }));

vi.mock('@/renderer/components/agent/usage/usageStores', () => ({
  useNow: () => NOW,
  useTrackConversationUsage: () => {},
  useUsageLimits: () => ({ data: null, loading: false, supported: true }),
  useUsageTracker: () => ({ conversations: {}, daily: {} }),
}));

type CacheState = { state: 'hot' | 'cold' | 'unknown'; source: 'agent' | 'estimate'; expires_at_ms?: number };
let cacheState: CacheState = { state: 'unknown', source: 'estimate' };
vi.mock('@/renderer/components/agent/usage/conversationUsageTracker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/renderer/components/agent/usage/conversationUsageTracker')>()),
  resolveCacheState: () => cacheState,
}));

import ConversationUsageIndicator from '@/renderer/components/agent/usage/ConversationUsageIndicator';

const renderIndicator = (total_tokens: number, context_limit: number) =>
  render(
    <ConversationUsageIndicator conversation_id='c1' tokenUsage={{ total_tokens }} context_limit={context_limit} />
  );

describe('ConversationUsageIndicator inline label', () => {
  beforeEach(() => {
    cacheState = { state: 'unknown', source: 'estimate' };
  });

  it('shows how much context is left before 100%', () => {
    const { getByTestId, queryByTestId } = renderIndicator(62_000, 200_000);
    expect(getByTestId('usage-context-left').textContent).toBe('69% left');
    expect(queryByTestId('usage-cache-hot')).toBeNull();
    expect(queryByTestId('usage-cache-cold')).toBeNull();
  });

  it('turns the context-left text to the warning color past 70% used', () => {
    const { getByTestId } = renderIndicator(160_000, 200_000);
    expect(getByTestId('usage-context-left').textContent).toBe('20% left');
    expect(getByTestId('usage-context-left').style.color).toBe('rgb(var(--warning-6))');
  });

  it('shows a hot cache with the time until it expires', () => {
    cacheState = { state: 'hot', source: 'agent', expires_at_ms: NOW + 4 * 60_000 + 12_000 };
    const { getByTestId } = renderIndicator(10_000, 200_000);
    expect(getByTestId('usage-cache-hot').textContent).toBe('Hot 4:12');
  });

  it('shows a cold cache', () => {
    cacheState = { state: 'cold', source: 'estimate' };
    const { getByTestId } = renderIndicator(10_000, 200_000);
    expect(getByTestId('usage-cache-cold').textContent).toBe('Cold');
  });

  it('shows only the cache state when the window size is unknown', () => {
    cacheState = { state: 'cold', source: 'estimate' };
    const { getByTestId, queryByTestId } = renderIndicator(10_000, 0);
    expect(queryByTestId('usage-context-left')).toBeNull();
    expect(getByTestId('usage-cache-cold')).toBeTruthy();
  });
});
