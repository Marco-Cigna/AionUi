/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Alert, Button, Select, Spin, Tooltip } from '@arco-design/web-react';
import { Info } from '@icon-park/react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TChatConversation } from '@/common/config/storage';
import type { ITeamRunAck, TeamAssistant } from '@/common/types/team/teamTypes';
import TeamChatView from '../../components/TeamChatView';
import type { TeamRunReconcileResult, TeamRunViewState } from '../../hooks/useTeamRunView';
import type { TeamMemberDisplayStatus } from '../teamBoardState';
import type { PlanLimitWarning } from '../useTeamEfficiency';
import styles from './LeadChatPanel.module.css';

const LEAD_PROVIDER_OPTIONS = [
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'antigravity', label: 'Antigravity' },
];

type Props = {
  team_id: string;
  leadAssistant?: TeamAssistant;
  leadStatus: TeamMemberDisplayStatus;
  leadConversation?: TChatConversation | null;
  leadConversationLoading: boolean;
  leadConversationError: boolean;
  onRetryLeadConversation: () => void;
  switching: boolean;
  planLimitWarning: PlanLimitWarning | null;
  onDismissPlanLimitWarning: () => void;
  onSwitchLead: (backend: string, model: string | undefined, reason: string) => void;
  onShowStatus: () => void;
  teamRunView: TeamRunViewState;
  onTeamRunAck: (ack: ITeamRunAck) => void;
  onTeamSlotPaused: (slot_id: string) => void;
  onRunStateStale: () => Promise<TeamRunReconcileResult>;
};

/** The docked Lead conversation with a one-line header: who, state, provider, and team status. */
const LeadChatPanel: React.FC<Props> = ({
  team_id,
  leadAssistant,
  leadStatus,
  leadConversation,
  leadConversationLoading,
  leadConversationError,
  onRetryLeadConversation,
  switching,
  planLimitWarning,
  onDismissPlanLimitWarning,
  onSwitchLead,
  onShowStatus,
  teamRunView,
  onTeamRunAck,
  onTeamSlotPaused,
  onRunStateStale,
}) => {
  const { t } = useTranslation();
  const statusLabel = t('team.efficiency.statusTooltip', { defaultValue: 'Team status (uses no tokens)' });

  return (
    <aside className={styles.panel} data-testid='team-lead-chat'>
      <div className={styles.header}>
        <span className={styles.name}>
          {leadAssistant?.assistant_name ?? t('team.efficiency.leadLabel', { defaultValue: 'Lead' })}
        </span>
        {leadAssistant ? <span className={styles.state}>{t(`team.efficiency.memberState.${leadStatus}`)}</span> : null}
        <span className={styles.spacer} />
        <Select
          size='mini'
          className={styles.provider}
          loading={switching}
          value={leadAssistant?.assistant_backend ?? 'claude'}
          onChange={(backend: string) => onSwitchLead(backend, undefined, 'user_dropdown')}
        >
          {LEAD_PROVIDER_OPTIONS.map((option) => (
            <Select.Option key={option.value} value={option.value}>
              {option.label}
            </Select.Option>
          ))}
        </Select>
        <Tooltip
          position='br'
          content={
            <div>
              <div>{statusLabel}</div>
              <div>
                {t('team.efficiency.leadChatHint', {
                  defaultValue: 'Type /handoff, /pause, /resume, /status, or /lead <provider>',
                })}
              </div>
            </div>
          }
        >
          <Button
            type='text'
            size='mini'
            aria-label={statusLabel}
            data-testid='team-lead-status'
            icon={<Info theme='outline' size='14' fill='currentColor' />}
            onClick={onShowStatus}
          />
        </Tooltip>
      </div>

      {planLimitWarning ? (
        <div className={styles.banner}>
          <Alert
            type='warning'
            content={
              <div className='flex flex-col gap-6px text-12px'>
                <span>
                  {t('team.efficiency.limitBanner', {
                    defaultValue: `${planLimitWarning.provider} usage limit at ${planLimitWarning.usedPercent}%.`,
                    provider: planLimitWarning.provider,
                    percent: planLimitWarning.usedPercent,
                  })}
                </span>
                <div className='flex items-center gap-6px'>
                  <Button
                    type='primary'
                    size='mini'
                    onClick={() =>
                      onSwitchLead(
                        planLimitWarning.suggestedBackend,
                        planLimitWarning.suggestedModel,
                        'plan_limit_banner'
                      )
                    }
                  >
                    {t('team.efficiency.switchLeadTo', {
                      defaultValue: `Switch Lead to ${planLimitWarning.suggestedBackend}`,
                      backend: planLimitWarning.suggestedBackend,
                    })}
                  </Button>
                  <Button size='mini' onClick={onDismissPlanLimitWarning}>
                    {t('team.efficiency.notNow', { defaultValue: 'Not now' })}
                  </Button>
                </div>
              </div>
            }
          />
        </div>
      ) : null}

      <div className={styles.body}>
        {leadConversation && leadAssistant ? (
          <TeamChatView
            conversation={leadConversation}
            team_id={team_id}
            slot_id={leadAssistant.slot_id}
            assistant_name={leadAssistant.assistant_name}
            assistant_backend={leadAssistant.assistant_backend}
            agent_icon={leadAssistant.icon}
            isLeader
            teamRunView={teamRunView}
            onTeamRunAck={onTeamRunAck}
            onTeamSlotPaused={onTeamSlotPaused}
            onRunStateStale={onRunStateStale}
          />
        ) : leadConversationLoading ? (
          <div className='flex h-full items-center justify-center'>
            <Spin />
          </div>
        ) : (
          <div className={styles.placeholder}>
            {leadConversationError
              ? t('team.efficiency.chatLoadFailed', { defaultValue: 'Could not load the Lead conversation.' })
              : t('team.efficiency.chatUnavailable', { defaultValue: 'Lead conversation unavailable.' })}
            {leadAssistant ? <Button onClick={onRetryLeadConversation}>{t('common.retry')}</Button> : null}
          </div>
        )}
      </div>
    </aside>
  );
};

export default LeadChatPanel;
