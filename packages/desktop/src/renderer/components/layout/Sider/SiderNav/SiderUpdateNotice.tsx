/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Message, Tooltip } from '@arco-design/web-react';
import { Attention, UpdateRotation } from '@icon-park/react';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ipcBridge } from '@/common';
import type { ForkUpdateSnapshot } from '@/common/update/forkUpdateTypes';
import { isElectronDesktop } from '@renderer/utils/platform';
import type { SiderTooltipProps } from '@renderer/utils/ui/siderTooltip';

const POLL_MS = 60_000;

/** Poll the fork update state from the main process (desktop app only). */
function useForkUpdate(): [ForkUpdateSnapshot | null, () => void] {
  const [snapshot, setSnapshot] = useState<ForkUpdateSnapshot | null>(null);
  const refresh = useCallback(() => {
    const channel = isElectronDesktop() ? ipcBridge.forkUpdate?.get : undefined;
    if (!channel) return;
    void Promise.resolve()
      .then(() => channel.invoke())
      .then((next) => setSnapshot(next ?? null))
      .catch(() => {});
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  return [snapshot, refresh];
}

/**
 * Sidebar notice for personal-fork updates: a staged build is ready (installs
 * when AionUi closes or reopens, or now), installing, failed, or needs attention.
 */
const SiderUpdateNotice: React.FC<{ collapsed: boolean; siderTooltipProps: SiderTooltipProps }> = ({
  collapsed,
  siderTooltipProps,
}) => {
  const { t } = useTranslation();
  const [snapshot, refresh] = useForkUpdate();
  const [restarting, setRestarting] = useState(false);

  if (!snapshot || snapshot.state === 'none') return null;

  const changes = snapshot.staged?.changes.length ?? 0;
  const attention = snapshot.state === 'failed' || snapshot.state === 'attention';
  const title =
    snapshot.state === 'ready'
      ? t('update.fork.readyTitle', 'Update ready')
      : snapshot.state === 'installing'
        ? t('update.fork.installingTitle', 'Installing update...')
        : snapshot.state === 'failed'
          ? t('update.fork.failedTitle', 'Update did not install')
          : t('update.fork.attentionTitle', 'Update needs attention');
  const detail =
    snapshot.state === 'ready'
      ? changes > 0
        ? t('update.fork.readyDetailChanges', '{{count}} changes · installs when you reopen AionUi', { count: changes })
        : t('update.fork.readyDetail', 'Installs when you reopen AionUi')
      : (snapshot.message ?? '');
  const tooltip = [title, detail, ...(snapshot.staged?.changes.slice(0, 8) ?? []).map((c) => `• ${c}`)]
    .filter(Boolean)
    .join('\n');

  const restart = async () => {
    setRestarting(true);
    try {
      const result = await ipcBridge.forkUpdate.restartToInstall.invoke();
      if ('error' in result) {
        Message.error(result.error);
        setRestarting(false);
        refresh();
      }
    } catch (error) {
      Message.error(error instanceof Error ? error.message : String(error));
      setRestarting(false);
    }
  };
  const canRestart = snapshot.state === 'ready' || snapshot.state === 'failed';
  const Icon = attention ? Attention : UpdateRotation;
  const color = attention ? 'rgb(var(--warning-6))' : 'rgb(var(--primary-6))';

  if (collapsed) {
    return (
      <div className='shrink-0 flex justify-center py-4px' data-testid='fork-update-notice'>
        <Tooltip
          {...siderTooltipProps}
          content={<span className='whitespace-pre-line'>{tooltip}</span>}
          position='right'
        >
          <div
            data-testid='fork-update-collapsed'
            className='w-full h-36px flex items-center justify-center rd-8px cursor-pointer hover:bg-fill-3'
            onClick={() => canRestart && !restarting && void restart()}
          >
            <Icon theme='outline' size='18' fill={color} style={{ lineHeight: 0 }} />
          </div>
        </Tooltip>
      </div>
    );
  }

  return (
    <div className='shrink-0 px-8px pb-6px' data-testid='fork-update-notice' data-state={snapshot.state}>
      <Tooltip {...siderTooltipProps} content={<span className='whitespace-pre-line'>{tooltip}</span>} position='right'>
        <div
          className='flex items-center gap-8px px-10px py-8px rd-8px border border-solid'
          style={{ borderColor: color, background: 'var(--color-fill-1)' }}
        >
          <Icon theme='outline' size='16' fill={color} style={{ lineHeight: 0 }} className='shrink-0' />
          <div className='flex flex-col min-w-0 flex-1'>
            <span className='text-12px leading-18px text-t-primary font-medium truncate'>{title}</span>
            {detail && <span className='text-11px leading-16px text-t-tertiary truncate'>{detail}</span>}
          </div>
          {canRestart && (
            <Button
              size='mini'
              type='primary'
              loading={restarting}
              data-testid='fork-update-restart'
              onClick={() => void restart()}
            >
              {snapshot.state === 'failed'
                ? t('update.fork.retry', 'Try again')
                : t('update.fork.restartNow', 'Restart now')}
            </Button>
          )}
        </div>
      </Tooltip>
    </div>
  );
};

export default SiderUpdateNotice;
