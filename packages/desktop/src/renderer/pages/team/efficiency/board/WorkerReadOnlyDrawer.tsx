/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Drawer, Spin, Tag } from '@arco-design/web-react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';
import type { TChatConversation } from '@/common/config/storage';
import type { TeamAssistant } from '@/common/types/team/teamTypes';
import { getConversationOrNull } from '@/renderer/pages/conversation/utils/conversationCache';
import TeamChatView from '../../components/TeamChatView';

/** Read-only view of a worker's conversation, opened from the agent strip. */
const WorkerReadOnlyDrawer: React.FC<{
  team_id: string;
  worker: TeamAssistant | null;
  onClose: () => void;
}> = ({ team_id, worker, onClose }) => {
  const { t } = useTranslation();
  const { data: conversation, isLoading } = useSWR<TChatConversation | null>(
    worker?.conversation_id ? `team-worker-readonly/${worker.conversation_id}` : null,
    () => getConversationOrNull(worker!.conversation_id),
    { revalidateOnFocus: false }
  );

  return (
    <Drawer
      width={560}
      visible={Boolean(worker)}
      onCancel={onClose}
      footer={null}
      title={
        worker ? (
          <div className='flex items-center gap-8px'>
            <span className='font-600 text-14px text-t-primary'>{worker.assistant_name}</span>
            <Tag size='small' color='gray'>
              {t('team.efficiency.readOnlySession', { defaultValue: 'Read-only worker session' })}
            </Tag>
          </div>
        ) : null
      }
    >
      {isLoading ? (
        <div className='flex h-240px items-center justify-center'>
          <Spin />
        </div>
      ) : conversation ? (
        <div className='flex h-[calc(100vh-110px)] min-h-0 flex-col'>
          <TeamChatView
            conversation={conversation}
            hideSendBox
            team_id={team_id}
            slot_id={worker?.slot_id}
            assistant_name={worker?.assistant_name}
            assistant_backend={worker?.assistant_backend}
            agent_icon={worker?.icon}
            isLeader={false}
          />
        </div>
      ) : (
        <div className='py-24px text-center text-13px text-t-secondary'>
          {t('team.noMessages', { defaultValue: 'No messages yet.' })}
        </div>
      )}
    </Drawer>
  );
};

export default WorkerReadOnlyDrawer;
