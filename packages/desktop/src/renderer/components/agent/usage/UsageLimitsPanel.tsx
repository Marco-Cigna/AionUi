/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Popover, Tooltip } from '@arco-design/web-react';
import { ChartHistogram, Refresh, Right } from '@icon-park/react';
import classNames from 'classnames';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { AgentUsageSnapshot, UsageLimitWindow } from '@/common/types/provider/usageLimits';
import type { SiderTooltipProps } from '@renderer/utils/ui/siderTooltip';
import { formatCostAmount, formatTokenCount } from './ContextUsageIndicator';
import { localDateKey } from './conversationUsageTracker';
import { formatDurationShort, formatPercentWhole, SEVERITY_COLOR, usageSeverity } from './usageFormat';
import UsageMeter from './UsageMeter';
import { refreshUsageLimits, useUsageLimits, useUsageTracker } from './usageStores';

const EXPANDED_KEY = 'usage-panel-expanded';
/** Data older than this is shown dimmed with an "updated … ago" hint. */
const STALE_MS = 3 * 60 * 60 * 1000;

type Translate = ReturnType<typeof useTranslation>['t'];

function windowLabel(window: UsageLimitWindow, t: Translate): string {
  if (window.id === 'spend') return t('conversation.usage.spendLimit', 'Spend limit');
  const minutes = window.window_minutes;
  if (minutes === 300 || window.id === 'five_hour') return t('conversation.usage.fiveHour', '5-hour');
  if (minutes === 10080 || window.id === 'seven_day') return t('conversation.usage.weekly', 'Weekly');
  if (minutes) return formatDurationShort(minutes * 60_000);
  return window.id;
}

function windowHint(window: UsageLimitWindow, now: number, t: Translate, locale: string): string | undefined {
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

const AgentLimits: React.FC<{
  title: string;
  snapshot: AgentUsageSnapshot | undefined;
  emptyHint: string;
  now: number;
}> = ({ title, snapshot, emptyHint, now }) => {
  const { t, i18n } = useTranslation();
  const stale = snapshot ? now - snapshot.updated_at_ms > STALE_MS : false;
  return (
    <div className='flex flex-col gap-6px' data-testid={`usage-limits-${snapshot?.source ?? title}`}>
      <div className='flex items-center gap-6px text-12px leading-18px'>
        <span className='text-t-primary font-medium'>{title}</span>
        {snapshot?.plan_type && (
          <span className='px-4px rd-4px text-10px leading-14px uppercase text-t-secondary bg-fill-2'>
            {snapshot.plan_type}
          </span>
        )}
        {snapshot && (
          <span className='ms-auto text-11px text-t-tertiary'>
            {t('conversation.usage.updatedAgo', 'updated {{time}} ago', {
              time: formatDurationShort(now - snapshot.updated_at_ms),
            })}
          </span>
        )}
      </div>
      {!snapshot || snapshot.windows.length === 0 ? (
        <div className='text-11px leading-16px text-t-tertiary'>
          {snapshot ? t('conversation.usage.noLimits', 'No plan limits reported') : emptyHint}
        </div>
      ) : (
        snapshot.windows.map((window) => (
          <UsageMeter
            key={window.id}
            testId={`usage-window-${snapshot.source}-${window.id}`}
            label={windowLabel(window, t)}
            percent={window.used_percent}
            value={formatPercentWhole(window.used_percent, i18n.language)}
            hint={windowHint(window, now, t, i18n.language)}
            dimmed={stale}
          />
        ))
      )}
      {snapshot?.credits?.has_credits && snapshot.credits.balance && (
        <div className='text-11px text-t-tertiary'>
          {t('conversation.usage.credits', 'Credits: {{balance}}', { balance: snapshot.credits.balance })}
        </div>
      )}
    </div>
  );
};

/** Highest used percentage across all windows, for the collapsed icon tint. */
function peakPercent(...snapshots: Array<AgentUsageSnapshot | undefined>): number | undefined {
  const values = snapshots.flatMap((snapshot) => snapshot?.windows.map((window) => window.used_percent) ?? []);
  return values.length > 0 ? Math.max(...values) : undefined;
}

type UsageLimitsPanelProps = {
  collapsed: boolean;
  siderTooltipProps: SiderTooltipProps;
};

/**
 * Sidebar panel with subscription limits (Claude Code, Codex) and today's API
 * token spend. Collapsed sidebars show an icon whose color tracks the peak usage.
 */
const UsageLimitsPanel: React.FC<UsageLimitsPanelProps> = ({ collapsed, siderTooltipProps }) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { data, loading, supported } = useUsageLimits();
  const tracker = useUsageTracker();
  // Reset countdowns only need minute precision; avoid a per-second sidebar re-render.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [expanded, setExpanded] = useState<boolean>(() => localStorage.getItem(EXPANDED_KEY) !== 'false');
  useEffect(() => {
    localStorage.setItem(EXPANDED_KEY, String(expanded));
  }, [expanded]);

  const today = tracker.daily[localDateKey(now)];
  const peak = peakPercent(data?.claude, data?.codex);

  const body = (
    <div className='flex flex-col gap-10px'>
      {supported ? (
        <>
          <AgentLimits
            title='Claude Code'
            snapshot={data?.claude}
            now={now}
            emptyHint={t('conversation.usage.claudeEmpty', 'Shows after AionUi reads your Claude Code plan usage')}
          />
          <AgentLimits
            title='Codex'
            snapshot={data?.codex}
            now={now}
            emptyHint={t('conversation.usage.codexEmpty', 'Shows after your next Codex message')}
          />
        </>
      ) : (
        <div className='text-11px leading-16px text-t-tertiary'>
          {t('conversation.usage.desktopOnly', 'Plan limits are available in the desktop app')}
        </div>
      )}
      <div className='flex flex-col gap-2px' data-testid='usage-today'>
        <span className='text-12px leading-18px text-t-primary font-medium'>
          {t('conversation.usage.apiToday', 'API usage today')}
        </span>
        <span className='text-11px leading-16px text-t-secondary'>
          {today && (today.turns > 0 || Object.keys(today.cost).length > 0)
            ? [
                ...Object.entries(today.cost).map(([currency, amount]) =>
                  formatCostAmount({ amount, currency }, locale)
                ),
                t('conversation.usage.tokensInOut', '{{input}} in / {{output}} out', {
                  input: formatTokenCount(today.input_tokens, locale),
                  output: formatTokenCount(today.output_tokens, locale),
                }),
                t('conversation.usage.turns', '{{count}} turns', { count: today.turns }),
              ].join(' · ')
            : t('conversation.usage.noApiToday', 'No usage recorded yet today')}
        </span>
      </div>
    </div>
  );

  if (collapsed) {
    return (
      <div className='shrink-0 flex justify-center py-4px'>
        <Popover content={<div className='w-240px p-4px'>{body}</div>} position='right' trigger='hover'>
          <div
            data-testid='usage-panel-collapsed'
            className='w-full h-36px flex items-center justify-center rd-8px cursor-pointer hover:bg-fill-3'
          >
            <ChartHistogram
              theme='outline'
              size='16'
              fill={peak !== undefined ? SEVERITY_COLOR[usageSeverity(peak)] : 'currentColor'}
              style={{ lineHeight: 0 }}
            />
          </div>
        </Popover>
      </div>
    );
  }

  return (
    <div className='shrink-0 px-4px pt-6px pb-4px border-t border-solid border-[var(--color-border-2)] border-s-0 border-e-0 border-b-0'>
      <div
        className='group/usage flex items-center h-28px px-8px cursor-pointer select-none'
        data-testid='usage-panel-toggle'
        onClick={() => setExpanded((value) => !value)}
      >
        <span className='text-14px text-t-tertiary group-hover/usage:text-t-primary transition-colors font-[500] leading-none'>
          {t('conversation.usage.title', 'Usage')}
        </span>
        <Right
          theme='outline'
          size={12}
          className={classNames('ms-2px text-t-tertiary transition-transform duration-150', { 'rotate-90': expanded })}
        />
        {!expanded && peak !== undefined && (
          <span className='ms-8px text-12px tabular-nums' style={{ color: SEVERITY_COLOR[usageSeverity(peak)] }}>
            {formatPercentWhole(peak, locale)}
          </span>
        )}
        {supported && (
          <Tooltip {...siderTooltipProps} content={t('conversation.usage.refresh', 'Refresh')} position='top'>
            <span
              className={classNames(
                'ms-auto size-20px flex items-center justify-center rd-4px text-t-secondary hover:bg-fill-4 hover:text-t-primary',
                loading && 'animate-spin'
              )}
              onClick={(event) => {
                event.stopPropagation();
                void refreshUsageLimits();
              }}
            >
              <Refresh theme='outline' size='12' fill='currentColor' style={{ lineHeight: 0 }} />
            </span>
          </Tooltip>
        )}
      </div>
      {expanded && <div className='px-8px pt-4px pb-4px max-h-320px overflow-y-auto'>{body}</div>}
    </div>
  );
};

export default UsageLimitsPanel;
