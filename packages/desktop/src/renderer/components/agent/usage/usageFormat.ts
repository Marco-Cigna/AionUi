/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { formatNumber } from '@/renderer/services/i18n/format';

/** Compact duration such as `2d 3h`, `2h 14m`, `14m` or `<1m`. */
export function formatDurationShort(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return `${minutes}m`;
  return '<1m';
}

/** Countdown `m:ss` (or `h:mm:ss` past an hour) for cache expiry. */
export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** Whole-number percentage in the app language, e.g. `57%`. */
export function formatPercentWhole(value: number, locale?: string): string {
  return formatNumber(Math.min(100, Math.max(0, value)) / 100, locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  });
}

export type UsageSeverity = 'normal' | 'warning' | 'danger';

/** Same thresholds as the context ring: warn above 70%, danger above 90%. */
export function usageSeverity(percent: number): UsageSeverity {
  if (percent > 90) return 'danger';
  if (percent > 70) return 'warning';
  return 'normal';
}

export const SEVERITY_COLOR: Record<UsageSeverity, string> = {
  normal: 'rgb(var(--primary-6))',
  warning: 'rgb(var(--warning-6))',
  danger: 'rgb(var(--danger-6))',
};
