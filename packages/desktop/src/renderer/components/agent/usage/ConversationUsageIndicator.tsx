/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Fire } from '@icon-park/react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import type { TokenUsageData } from '@/common/config/storage';
import { getConversationOrNull } from '@/renderer/pages/conversation/utils/conversationCache';
import ContextUsageIndicator, { formatCostAmount, formatTokenCount } from './ContextUsageIndicator';
import { localDateKey, resolveCacheState } from './conversationUsageTracker';
import { formatCountdown, formatDurationShort, formatPercentWhole, SEVERITY_COLOR, usageSeverity } from './usageFormat';
import UsageMeter from './UsageMeter';
import { useNow, useTrackConversationUsage, useUsageLimits, useUsageTracker } from './usageStores';

type ConversationUsageIndicatorProps = {
  conversation_id: string;
  tokenUsage: TokenUsageData | null;
  context_limit: number;
};

/** Hot: a warm, filled flame. Cold: a muted outline, so the two read apart at a glance. */
const CACHE_COLOR: Record<'hot' | 'cold', string> = {
  hot: 'rgb(var(--warning-6))',
  cold: 'var(--color-text-3)',
};

/**
 * Context ring for a conversation, extended with prompt-cache hot/cold state,
 * compaction history and today's API spend. Feeds the shared usage tracker.
 */
const ConversationUsageIndicator: React.FC<ConversationUsageIndicatorProps> = ({
  conversation_id,
  tokenUsage,
  context_limit,
}) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  useTrackConversationUsage(conversation_id, tokenUsage);
  const tracker = useUsageTracker();
  const record = tracker.conversations[conversation_id];
  const { data: limits } = useUsageLimits();
  const now = useNow();

  const { data: conversation } = useSWR(conversation_id ? `conversation/${conversation_id}` : null, () =>
    getConversationOrNull(conversation_id)
  );
  const acpSessionId = (conversation?.extra as { acp_session_id?: string } | undefined)?.acp_session_id;
  const claudeSession = acpSessionId
    ? limits?.claude?.sessions?.find((session) => session.session_id === acpSessionId)
    : undefined;

  if (!tokenUsage) return null;

  const cache = resolveCacheState(record, claudeSession, now);
  const reportedCompactions = claudeSession?.compactions ?? [];
  const compactionCount = reportedCompactions.length > 0 ? reportedCompactions.length : (record?.compactions ?? 0);
  const lastCompactionMs =
    reportedCompactions.length > 0
      ? Math.max(...reportedCompactions.map((event) => event.at_ms))
      : record?.last_compaction_ms;
  const today = tracker.daily[localDateKey(now)];

  const contextPercent = context_limit > 0 ? (tokenUsage.total_tokens / context_limit) * 100 : undefined;
  const remaining = context_limit > 0 ? Math.max(0, context_limit - tokenUsage.total_tokens) : undefined;

  const estimateNote = (source: 'agent' | 'estimate') =>
    source === 'estimate' ? ` (${t('conversation.usage.estimated', 'estimated')})` : '';

  let cacheText: string;
  if (cache.state === 'hot') {
    cacheText =
      cache.expires_at_ms !== undefined
        ? t('conversation.usage.cacheHotExpires', 'Hot · expires in {{time}}', {
            time: formatCountdown(cache.expires_at_ms - now),
          })
        : t('conversation.usage.cacheHot', 'Hot');
    cacheText += estimateNote(cache.source);
  } else if (cache.state === 'cold') {
    cacheText =
      t('conversation.usage.cacheCold', 'Cold · next message re-sends the full context') + estimateNote(cache.source);
  } else {
    cacheText = t('conversation.usage.cacheUnknown', 'Not reported');
  }

  const hitRatio = claudeSession?.prompt_cache?.hit_ratio;

  const extraDetails = (
    <div className='mt-8px pt-8px flex flex-col gap-8px border-t border-solid border-[var(--color-border-2)] border-s-0 border-e-0 border-b-0'>
      {contextPercent !== undefined && (
        <UsageMeter
          testId='usage-context-meter'
          label={t('conversation.usage.contextWindow', 'Context window')}
          percent={contextPercent}
          value={formatPercentWhole(contextPercent, locale)}
          hint={
            remaining !== undefined
              ? t('conversation.usage.tokensLeft', '{{tokens}} left', { tokens: formatTokenCount(remaining, locale) })
              : undefined
          }
        />
      )}
      <div className='text-12px leading-18px' data-testid='usage-cache-row'>
        <span className='text-t-secondary'>{t('conversation.usage.promptCache', 'Prompt cache')}: </span>
        <span className='text-t-primary'>{cacheText}</span>
        {hitRatio !== undefined && (
          <span className='text-t-tertiary'>
            {' · '}
            {t('conversation.usage.hitRatio', '{{percent}} hit', {
              percent: formatPercentWhole(hitRatio * 100, locale),
            })}
          </span>
        )}
      </div>
      <div className='text-12px leading-18px' data-testid='usage-compaction-row'>
        <span className='text-t-secondary'>{t('conversation.usage.compaction', 'Compaction')}: </span>
        <span className='text-t-primary'>
          {compactionCount > 0
            ? t('conversation.usage.compactedTimes', '{{count}}× · last {{time}} ago', {
                count: compactionCount,
                time: formatDurationShort(now - (lastCompactionMs ?? now)),
              })
            : t('conversation.usage.notCompacted', 'Not compacted yet')}
        </span>
      </div>
      {today && (today.turns > 0 || Object.keys(today.cost).length > 0) && (
        <div className='text-12px leading-18px' data-testid='usage-today-row'>
          <span className='text-t-secondary'>{t('conversation.usage.today', 'Today (all chats)')}: </span>
          <span className='text-t-primary'>
            {[
              ...Object.entries(today.cost).map(([currency, amount]) => formatCostAmount({ amount, currency }, locale)),
              t('conversation.usage.tokensInOut', '{{input}} in / {{output}} out', {
                input: formatTokenCount(today.input_tokens, locale),
                output: formatTokenCount(today.output_tokens, locale),
              }),
            ].join(' · ')}
          </span>
        </div>
      )}
    </div>
  );

  // Always visible beside the ring: how much context is left before 100%, and the cache state.
  const leftPercent = contextPercent !== undefined ? Math.max(0, 100 - contextPercent) : undefined;
  const severity = usageSeverity(contextPercent ?? 0);
  const cacheLabel =
    cache.state === 'hot'
      ? cache.expires_at_ms !== undefined
        ? t('conversation.usage.cacheHotShort', 'Hot {{time}}', { time: formatCountdown(cache.expires_at_ms - now) })
        : t('conversation.usage.cacheHot', 'Hot')
      : t('conversation.usage.cacheColdShort', 'Cold');
  const label =
    leftPercent === undefined && cache.state === 'unknown' ? undefined : (
      <span
        className='flex items-center gap-8px pe-6px text-11px leading-16px tabular-nums whitespace-nowrap'
        data-testid='usage-inline-label'
      >
        {leftPercent !== undefined && (
          <span
            data-testid='usage-context-left'
            style={{ color: severity === 'normal' ? 'var(--color-text-2)' : SEVERITY_COLOR[severity] }}
          >
            {t('conversation.usage.contextLeft', '{{percent}} left', {
              percent: formatPercentWhole(leftPercent, locale),
            })}
          </span>
        )}
        {cache.state !== 'unknown' && (
          <span
            data-testid={`usage-cache-${cache.state}`}
            className='flex items-center gap-2px'
            style={{ color: CACHE_COLOR[cache.state] }}
          >
            <Fire
              theme={cache.state === 'hot' ? 'filled' : 'outline'}
              size='12'
              fill='currentColor'
              style={{ lineHeight: 0 }}
            />
            {cacheLabel}
          </span>
        )}
      </span>
    );

  return (
    <ContextUsageIndicator
      tokenUsage={tokenUsage}
      context_limit={context_limit}
      extraDetails={extraDetails}
      label={label}
    />
  );
};

export default ConversationUsageIndicator;
