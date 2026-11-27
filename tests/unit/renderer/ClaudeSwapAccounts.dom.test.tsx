/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClaudeSwapSnapshot } from '@/common/types/provider/usageLimits';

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

const message = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));

vi.mock('@arco-design/web-react', () => ({
  Button: ({ children, onClick, disabled, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button
      type='button'
      onClick={onClick}
      disabled={disabled}
      data-testid={(rest as { 'data-testid'?: string })['data-testid']}
    >
      {children}
    </button>
  ),
  // Render the confirm inline: the trigger plus an OK control that runs onOk.
  Popconfirm: ({
    children,
    title,
    onOk,
  }: {
    children?: React.ReactNode;
    title?: React.ReactNode;
    onOk?: () => void;
  }) => (
    <span>
      {children}
      <span data-testid='popconfirm-title'>{title}</span>
      <button type='button' data-testid='popconfirm-ok' onClick={onOk}>
        ok
      </button>
    </span>
  ),
  Tooltip: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Message: message,
}));

const switchClaudeAccount = vi.hoisted(() => vi.fn());
vi.mock('@/renderer/components/agent/usage/usageStores', () => ({ switchClaudeAccount }));

import ClaudeSwapAccounts from '@/renderer/components/agent/usage/ClaudeSwapAccounts';

const NOW = Date.UTC(2026, 10, 27, 13, 0, 0);

const snapshot: ClaudeSwapSnapshot = {
  read_at_ms: NOW,
  accounts: [
    {
      number: 1,
      email: 'first@example.com',
      active: true,
      plan: 'Pro',
      status: 'ok',
      updated_at_ms: NOW - 60_000,
      windows: [
        { id: 'five_hour', used_percent: 52, window_minutes: 300, resets_at_ms: NOW + 3_600_000 },
        { id: 'seven_day', used_percent: 78, window_minutes: 10080 },
      ],
    },
    {
      number: 2,
      email: 'second@example.com',
      alias: 'work',
      active: false,
      status: 'relogin_required',
      windows: [{ id: 'seven_day', used_percent: 46, window_minutes: 10080 }],
      updated_at_ms: NOW - 120_000,
    },
  ],
};

describe('ClaudeSwapAccounts', () => {
  beforeEach(() => {
    switchClaudeAccount.mockReset();
    Object.values(message).forEach((fn) => fn.mockReset());
  });

  it('shows every account with its limits and marks the active one', () => {
    const { getByTestId, queryByTestId } = render(<ClaudeSwapAccounts snapshot={snapshot} now={NOW} />);

    const active = getByTestId('claude-swap-account-1');
    expect(active.getAttribute('data-active')).toBe('true');
    expect(active.textContent).toContain('first@example.com');
    expect(active.textContent).toContain('Active');
    expect(getByTestId('usage-window-claude-1-five_hour').textContent).toContain('52%');
    expect(getByTestId('usage-window-claude-1-seven_day').textContent).toContain('78%');
    expect(queryByTestId('claude-swap-switch-1')).toBeNull();

    const other = getByTestId('claude-swap-account-2');
    expect(other.getAttribute('data-active')).toBeNull();
    expect(other.textContent).toContain('work');
    expect(other.textContent).toContain('Sign in again with claude-swap');
    expect(getByTestId('usage-window-claude-2-seven_day').textContent).toContain('46%');
    expect(getByTestId('popconfirm-title').textContent).toBe('Switch Claude Code to work?');
  });

  it('switches after confirmation and reports success', async () => {
    switchClaudeAccount.mockResolvedValue({ ok: true, active_number: 2, warnings: ['heads up'] });
    const { getByTestId } = render(<ClaudeSwapAccounts snapshot={snapshot} now={NOW} />);

    fireEvent.click(getByTestId('popconfirm-ok'));

    await waitFor(() => expect(message.success).toHaveBeenCalledWith('Claude Code now uses work'));
    expect(switchClaudeAccount).toHaveBeenCalledWith(2);
    expect(message.warning).toHaveBeenCalledWith('heads up');
  });

  it('reports a failed switch', async () => {
    switchClaudeAccount.mockResolvedValue({ ok: false, error: 'Account 2 not found' });
    const { getByTestId } = render(<ClaudeSwapAccounts snapshot={snapshot} now={NOW} />);

    fireEvent.click(getByTestId('popconfirm-ok'));

    await waitFor(() => expect(message.error).toHaveBeenCalledWith('Could not switch: Account 2 not found'));
  });
});
