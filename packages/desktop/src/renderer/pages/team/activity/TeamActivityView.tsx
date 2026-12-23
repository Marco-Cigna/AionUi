/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useMemo, useState } from 'react';
import { Button, Input, Select, Spin } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import type { TTeam } from '@/common/types/team/teamTypes';
import { useTeamTabs } from '../hooks/TeamTabsContext';
import { isBroadcastMessage, isSystemMessage } from './activityTypes';
import { useTeamActivityFeed } from './useTeamActivityFeed';
import MessageCard from './MessageCard';
import styles from '../efficiency/TeamEfficiencyBoard.module.css';

const TeamActivityView: React.FC<{ team: TTeam }> = ({ team }) => {
  const { t } = useTranslation();
  const { assistants, colorOf } = useTeamTabs();
  const [mode, setMode] = useState('human');
  const [member, setMember] = useState('');
  const [search, setSearch] = useState('');
  const [direction, setDirection] = useState<'desc' | 'asc'>('desc');
  const feed = useTeamActivityFeed(team.id, true, direction, 'message');
  const identity = useMemo(() => {
    const names = new Map(assistants.map((m) => [m.slot_id, m.assistant_name]));
    return { nameOf: (id?: string) => (id ? (names.get(id) ?? id) : ''), colorOf: (id?: string) => colorOf(id) };
  }, [assistants, colorOf]);
  const entries = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return feed.messages
      .filter((m) => {
        if (member && m.from_agent_id !== member && m.to_agent_id !== member) return false;
        if (mode === 'human' && isSystemMessage(m)) return false;
        if (mode === 'system' && !isSystemMessage(m)) return false;
        if (mode === 'broadcast' && !isBroadcastMessage(m)) return false;
        if (mode === 'unread' && m.read) return false;
        return (
          !query ||
          [identity.nameOf(m.from_agent_id), identity.nameOf(m.to_agent_id), m.content, m.summary, ...(m.files ?? [])]
            .join(' ')
            .toLocaleLowerCase()
            .includes(query)
        );
      })
      .toSorted((a, b) => (direction === 'desc' ? -1 : 1) * (a.created_at - b.created_at || a.id.localeCompare(b.id)));
  }, [feed.messages, identity, member, mode, search, direction]);
  const modes = [
    ['human', t('team.activity.control.filterMessages')],
    ['broadcast', t('team.activity.broadcast')],
    ['unread', t('team.activity.unread')],
    ['system', t('team.activity.control.showSystem')],
    ['all', t('team.activity.control.filterAll')],
  ];
  return (
    <div className={styles.timeline} data-testid='team-activity-view'>
      <div className={styles.filters}>
        <Input.Search
          allowClear
          size='small'
          value={search}
          onChange={setSearch}
          placeholder={t('team.performance.search')}
          aria-label={t('team.performance.search')}
        />
        <Select size='small' aria-label={t('team.activity.control.filterMessages')} value={mode} onChange={setMode}>
          {modes.map(([id, label]) => (
            <Select.Option key={id} value={id}>
              {label}
            </Select.Option>
          ))}
        </Select>
        <Select size='small' value={member} onChange={setMember} aria-label={t('team.activity.control.allMembers')}>
          <Select.Option value=''>{t('team.activity.control.allMembers')}</Select.Option>
          {assistants.map((m) => (
            <Select.Option key={m.slot_id} value={m.slot_id}>
              {m.assistant_name}
            </Select.Option>
          ))}
        </Select>
        <Button size='small' type='secondary' onClick={() => setDirection(direction === 'desc' ? 'asc' : 'desc')}>
          {direction === 'desc' ? t('team.activity.control.sortNewest') : t('team.activity.control.sortOldest')}
        </Button>
      </div>
      <div className={styles.history} key={[mode, member, direction, search].join('/')}>
        {feed.isLoading ? <Spin /> : null}
        {!entries.length && !feed.isLoading && !feed.error && (
          <div className={styles.center}>{t('team.activity.empty')}</div>
        )}
        {entries.map((m, index) => {
          const date = new Date(m.created_at).toLocaleDateString(undefined, {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          });
          const newDay =
            !index || new Date(m.created_at).toDateString() !== new Date(entries[index - 1].created_at).toDateString();
          return (
            <React.Fragment key={m.id}>
              {newDay && <div className={styles.day}>{date}</div>}
              <MessageCard identity={identity} message={m} />
            </React.Fragment>
          );
        })}
        {Boolean(feed.error) && (
          <div role='alert' className={styles.center}>
            {t('team.operations.error')}{' '}
            <Button size='small' onClick={feed.retry}>
              {t('common.retry')}
            </Button>
          </div>
        )}
        {feed.hasMore && !feed.error && (
          <div className={styles.center}>
            <Button type='secondary' size='small' loading={feed.isLoadingMore} onClick={feed.loadMore}>
              {t('team.performance.more')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
export default TeamActivityView;
