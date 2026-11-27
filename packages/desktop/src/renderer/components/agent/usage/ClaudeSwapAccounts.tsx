/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Message, Popconfirm, Tooltip } from '@arco-design/web-react';
import { CheckOne, Round } from '@icon-park/react';
import classNames from 'classnames';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ClaudeSwapAccount, ClaudeSwapSnapshot } from '@/common/types/provider/usageLimits';
import { formatDurationShort, formatPercentWhole } from './usageFormat';
import UsageMeter from './UsageMeter';
import { switchClaudeAccount } from './usageStores';
import { windowHint, windowLabel } from './usageWindowText';

/** Usage older than this is shown dimmed. claude-swap polls every few minutes while it runs. */
const STALE_MS = 30 * 60 * 1000;

type Translate = ReturnType<typeof useTranslation>['t'];

/** Why an account shows no usage, for the statuses claude-swap reports instead of numbers. */
function statusText(account: ClaudeSwapAccount, t: Translate): string | undefined {
  switch (account.status) {
    case 'ok':
      return undefined;
    case 'api_key':
      return t('conversation.usage.swapApiKey', 'API key: no plan limits');
    case 'token_expired':
      return t('conversation.usage.swapTokenExpired', 'Sign-in expired; Claude Code refreshes it on next use');
    case 'relogin_required':
      return t('conversation.usage.swapRelogin', 'Sign in again with claude-swap to read usage');
    case 'no_credentials':
      return t('conversation.usage.swapNoCredentials', 'No saved sign-in for this account');
    default:
      return account.usage_error
        ? t('conversation.usage.swapFetchError', 'Usage unavailable ({{reason}})', { reason: account.usage_error })
        : t('conversation.usage.swapUnavailable', 'Usage unavailable right now');
  }
}

const AccountCard: React.FC<{
  account: ClaudeSwapAccount;
  now: number;
  switching: boolean;
  disabled: boolean;
  onSwitch: (account: ClaudeSwapAccount) => void;
}> = ({ account, now, switching, disabled, onSwitch }) => {
  const { t, i18n } = useTranslation();
  const name = account.alias || account.email;
  const stale = account.updated_at_ms !== undefined && now - account.updated_at_ms > STALE_MS;
  const status = statusText(account, t);
  return (
    <div
      data-testid={`claude-swap-account-${account.number}`}
      data-active={account.active || undefined}
      className={classNames(
        'flex flex-col gap-4px px-8px py-6px rd-8px border border-solid',
        account.active ? 'border-primary-6 bg-primary-light-1' : 'border-[var(--color-border-2)]'
      )}
    >
      <div className='flex items-center gap-6px min-w-0 text-12px leading-18px'>
        {account.active ? (
          <CheckOne theme='filled' size='14' fill='rgb(var(--primary-6))' style={{ lineHeight: 0 }} />
        ) : (
          <Round theme='outline' size='14' fill='var(--color-text-3)' style={{ lineHeight: 0 }} />
        )}
        <Tooltip content={account.alias ? `${account.alias} · ${account.email}` : account.email} position='top'>
          <span className={classNames('truncate', account.active ? 'text-t-primary font-medium' : 'text-t-secondary')}>
            {name}
          </span>
        </Tooltip>
        {account.plan && (
          <span className='shrink-0 px-4px rd-4px text-10px leading-14px uppercase text-t-secondary bg-fill-2'>
            {account.plan}
          </span>
        )}
        <span className='ms-auto shrink-0'>
          {account.active ? (
            <span className='text-11px text-primary-6'>{t('conversation.usage.swapActive', 'Active')}</span>
          ) : (
            <Popconfirm
              title={t('conversation.usage.swapConfirmTitle', 'Switch Claude Code to {{name}}?', { name })}
              content={t(
                'conversation.usage.swapConfirmBody',
                'New Claude Code sessions use this account. Conversations already running may keep the current account until they restart.'
              )}
              okText={t('conversation.usage.swapConfirmOk', 'Switch')}
              cancelText={t('conversation.usage.swapConfirmCancel', 'Cancel')}
              onOk={() => onSwitch(account)}
              disabled={disabled}
            >
              <Button
                size='mini'
                type='secondary'
                loading={switching}
                disabled={disabled}
                data-testid={`claude-swap-switch-${account.number}`}
              >
                {t('conversation.usage.swapSwitch', 'Switch')}
              </Button>
            </Popconfirm>
          )}
        </span>
      </div>
      {account.windows.map((window) => (
        <UsageMeter
          key={window.id}
          testId={`usage-window-claude-${account.number}-${window.id}`}
          label={windowLabel(window, t)}
          percent={window.used_percent}
          value={formatPercentWhole(window.used_percent, i18n.language)}
          hint={windowHint(window, now, t, i18n.language)}
          dimmed={stale}
        />
      ))}
      {(status || account.windows.length === 0) && (
        <div className='text-11px leading-16px text-t-tertiary'>
          {status ?? t('conversation.usage.noLimits', 'No plan limits reported')}
        </div>
      )}
      {account.updated_at_ms !== undefined && (status || stale) && (
        <div className='text-11px leading-16px text-t-tertiary'>
          {t('conversation.usage.updatedAgo', 'updated {{time}} ago', {
            time: formatDurationShort(now - account.updated_at_ms),
          })}
        </div>
      )}
    </div>
  );
};

/**
 * Claude Code plan usage for every account claude-swap manages, with the active
 * login marked and a one-step switch to any other account.
 */
const ClaudeSwapAccounts: React.FC<{ snapshot: ClaudeSwapSnapshot; now: number }> = ({ snapshot, now }) => {
  const { t } = useTranslation();
  const [switchingTo, setSwitchingTo] = useState<number | null>(null);

  const handleSwitch = async (account: ClaudeSwapAccount) => {
    setSwitchingTo(account.number);
    try {
      const result = await switchClaudeAccount(account.number);
      if ('error' in result) {
        Message.error(t('conversation.usage.swapFailed', 'Could not switch: {{reason}}', { reason: result.error }));
      } else {
        Message.success(
          t('conversation.usage.swapSwitched', 'Claude Code now uses {{name}}', {
            name: account.alias || account.email,
          })
        );
        result.warnings.forEach((warning) => Message.warning(warning));
      }
    } finally {
      setSwitchingTo(null);
    }
  };

  return (
    <div className='flex flex-col gap-6px' data-testid='usage-limits-claude-swap'>
      <div className='flex items-center gap-6px text-12px leading-18px'>
        <span className='text-t-primary font-medium'>Claude Code</span>
        <span className='ms-auto text-11px text-t-tertiary'>
          {t('conversation.usage.swapSource', 'via claude-swap')}
        </span>
      </div>
      {snapshot.accounts.map((account) => (
        <AccountCard
          key={account.number}
          account={account}
          now={now}
          switching={switchingTo === account.number}
          disabled={switchingTo !== null}
          onSwitch={(target) => void handleSwitch(target)}
        />
      ))}
    </div>
  );
};

export default ClaudeSwapAccounts;
