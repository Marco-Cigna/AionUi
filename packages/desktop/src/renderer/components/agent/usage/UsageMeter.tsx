/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';

import { SEVERITY_COLOR, usageSeverity } from './usageFormat';

type UsageMeterProps = {
  label: React.ReactNode;
  /** 0–100; omit for a label-only row with an empty track. */
  percent?: number;
  /** Right-aligned value text, e.g. `57%` or `12.6K / 200K`. */
  value?: React.ReactNode;
  /** Muted line under the bar, e.g. the reset time. */
  hint?: React.ReactNode;
  /** Fixed bar color instead of the severity color (e.g. a team or provider color). */
  color?: string;
  dimmed?: boolean;
  testId?: string;
};

/** Labelled horizontal usage bar used by the sidebar panel and the usage popover. */
const UsageMeter: React.FC<UsageMeterProps> = ({ label, percent, value, hint, color, dimmed = false, testId }) => {
  const clamped = percent === undefined ? 0 : Math.min(100, Math.max(0, percent));
  const fill = color ?? SEVERITY_COLOR[usageSeverity(clamped)];
  return (
    <div className={dimmed ? 'opacity-60' : undefined} data-testid={testId}>
      <div className='flex items-baseline justify-between gap-8px text-12px leading-18px'>
        <span className='text-t-secondary truncate'>{label}</span>
        {value !== undefined && <span className='text-t-primary font-medium shrink-0 tabular-nums'>{value}</span>}
      </div>
      <div
        className='mt-2px h-4px w-full rd-full overflow-hidden'
        style={{ background: 'var(--color-fill-3)' }}
        role='meter'
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent === undefined ? undefined : Math.round(clamped)}
      >
        {percent !== undefined && (
          <div
            className='h-full rd-full'
            style={{ width: `${clamped}%`, background: fill, transition: 'width 0.3s ease, background 0.3s ease' }}
          />
        )}
      </div>
      {hint && <div className='mt-2px text-11px leading-16px text-t-tertiary truncate'>{hint}</div>}
    </div>
  );
};

export default UsageMeter;
