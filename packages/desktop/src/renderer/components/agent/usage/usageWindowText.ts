/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { useTranslation } from 'react-i18next';

import type { UsageLimitWindow } from '@/common/types/provider/usageLimits';
import { formatCostAmount } from './ContextUsageIndicator';
import { formatDurationShort } from './usageFormat';

type Translate = ReturnType<typeof useTranslation>['t'];

/** Row label for a plan-limit window, e.g. `5-hour`, `Weekly`, `Opus weekly`. */
export function windowLabel(window: UsageLimitWindow, t: Translate): string {
  if (window.id === 'spend') return t('conversation.usage.spendLimit', 'Spend limit');
  const minutes = window.window_minutes;
  if (window.model) {
    return minutes === 300
      ? t('conversation.usage.modelFiveHour', '{{model}} 5-hour', { model: window.model })
      : t('conversation.usage.modelWeekly', '{{model}} weekly', { model: window.model });
  }
  if (minutes === 300 || window.id === 'five_hour') return t('conversation.usage.fiveHour', '5-hour');
  if (minutes === 10080 || window.id === 'seven_day') return t('conversation.usage.weekly', 'Weekly');
  if (minutes) return formatDurationShort(minutes * 60_000);
  return window.id;
}

/** Muted line under a window's bar: spend amounts and when the window resets. */
export function windowHint(window: UsageLimitWindow, now: number, t: Translate, locale: string): string | undefined {
  const parts: string[] = [];
  if (window.used_usd !== undefined && window.limit_usd !== undefined) {
    parts.push(
      `${formatCostAmount({ amount: window.used_usd, currency: 'USD' }, locale)} / ${formatCostAmount(
        { amount: window.limit_usd, currency: 'USD' },
        locale
      )}`
    );
  }
  if (window.reset_passed) {
    parts.push(t('conversation.usage.resetSinceUpdate', 'Reset since last update'));
  } else if (window.resets_at_ms !== undefined) {
    parts.push(
      t('conversation.usage.resetsIn', 'Resets in {{time}}', { time: formatDurationShort(window.resets_at_ms - now) })
    );
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}
