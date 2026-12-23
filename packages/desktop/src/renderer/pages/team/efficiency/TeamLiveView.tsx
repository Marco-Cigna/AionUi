/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import type { ITeamSlotWork, ITeamTaskItem, TeamAssistant, TTeamUsageSummary } from '@/common/types/team/teamTypes';
import type { WorkerTools } from './board/performance/useToolActivity';
import { getAgentTone, type TeamMemberDisplayStatus } from './teamBoardState';

type Props = {
  workerTools?: WorkerTools;
  assistants: TeamAssistant[];
  slots: Readonly<Record<string, ITeamSlotWork | undefined>>;
  statuses: ReadonlyMap<string, TeamMemberDisplayStatus>;
  tasks: ITeamTaskItem[];
  activity: ReturnType<typeof useWorkerActivity>;
  stalledSlots: ReadonlySet<string>;
  inspect: (worker: TeamAssistant) => void;
  select: (task: ITeamTaskItem) => void;
};

const clock = (ms: number) => new Date(ms).toLocaleTimeString();
const text = 'var(--color-text-1)';
const secondary = 'var(--color-text-2)';
const linkStyle: React.CSSProperties = {
  color: text,
  maxWidth: '100%',
  minWidth: 0,
  padding: 0,
  height: 'auto',
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  textAlign: 'start',
  justifyContent: 'flex-start',
  lineHeight: 1.5,
};

export const useWorkerActivity = (teamId: string, load: () => Promise<TTeamUsageSummary>) => {
  const loader = useRef(load);
  loader.current = load;
  const [snapshot, setSnapshot] = useState<{
    teamId: string;
    time: number;
    data: TTeamUsageSummary['live_workers'];
    usage: TTeamUsageSummary;
  }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let busy = false;
    const refresh = async () => {
      if (document.hidden) return;
      if (disposed || busy) return;
      busy = true;
      try {
        const result = await loader.current();
        if (!disposed && !document.hidden) {
          const time = Date.now();
          setSnapshot({ teamId, time, data: result.live_workers, usage: result });
          setFailed(false);
        }
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 10000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [teamId]);
  return { snapshot: snapshot?.teamId === teamId ? snapshot : undefined, failed };
};

export const TeamLiveView = ({
  workerTools,
  assistants,
  slots,
  statuses,
  tasks,
  activity,
  stalledSlots,
  inspect,
  select,
}: Props) => {
  const { t } = useTranslation();
  const { snapshot, failed } = activity;
  return (
    <div
      data-testid='team-live'
      style={{
        maxHeight: 'min(32vh, 290px)',
        overflow: 'auto',
        padding: 0,
        boxSizing: 'border-box',
        color: text,
        overflowWrap: 'anywhere',
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      <div role='status' style={{ paddingBottom: 4, fontSize: 12, color: secondary }}>
        {failed
          ? t('team.operations.error')
          : snapshot
            ? snapshot.data
              ? t('team.operations.updated') + ' · ' + clock(snapshot.time)
              : t('team.operations.empty')
            : t('common.loading')}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(340px, calc(100% / 3 - 8px))), 1fr))',
          gap: 12,
        }}
      >
        {assistants.map((member) => {
          const id = member.slot_id;
          const tools = workerTools?.get(id);
          const lead = member.role === 'leader';
          const work = slots[id];
          const live = snapshot?.data?.[id];
          const status = statuses.get(id) ?? 'unknown';
          const active = work?.active_task_id || live?.active_task;
          const assigned = tasks.filter(
            (task) =>
              task.status !== 'completed' && task.status !== 'deleted' && (task.id === active || task.owner === id)
          );
          const queued = work ? work.queued_foreground_count + work.queued_background_count : (live?.queued ?? 0);
          const retry = work?.quota_retry_at_ms ?? live?.retry_at;
          const phase =
            status === 'approval' || live?.phase === 'approval'
              ? 'approval'
              : retry && retry > Date.now()
                ? 'quota'
                : live?.phase === 'failed'
                  ? 'failed'
                  : stalledSlots.has(id)
                    ? 'stalled'
                    : ['testing', 'checking', 'resource'].includes(status)
                      ? status
                      : work?.active_turn_id
                        ? 'active'
                        : status;
          return (
            <section
              key={id}
              data-team-tone={getAgentTone(phase)}
              style={{
                border: '1px solid var(--color-border-2)',
                borderRadius: 10,
                minWidth: 0,
                padding: 14,
                background: 'color-mix(in srgb, var(--team-tone) 4%, var(--color-bg-2))',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px 10px',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                }}
              >
                {lead ? (
                  <strong style={{ color: text, fontSize: 14, lineHeight: 1.5 }}>{member.assistant_name}</strong>
                ) : (
                  <Button
                    type='text'
                    size='small'
                    style={{ ...linkStyle, fontWeight: 600, fontSize: 14 }}
                    onClick={() => inspect(member)}
                  >
                    {member.assistant_name}
                  </Button>
                )}
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    lineHeight: '18px',
                    fontWeight: 500,
                    color: text,
                    background: 'var(--team-wash)',
                    borderRadius: 12,
                    padding: '3px 9px',
                  }}
                >
                  <span
                    aria-hidden
                    data-team-dot=''
                    style={{ width: 7, height: 7, borderRadius: '50%', flexShrink: 0 }}
                  />
                  {tools?.current && ['testing', 'checking', 'active'].includes(phase) && !stalledSlots.has(id)
                    ? t('team.tools.' + tools.current)
                    : t(`team.efficiency.memberState.${phase}`, { defaultValue: phase })}
                </span>
              </div>
              <div style={{ fontSize: 12, color: secondary, lineHeight: 1.6, marginTop: 3 }}>
                {[member.assistant_backend, member.model].filter(Boolean).join(' · ')}
              </div>
              <div
                style={{
                  display: 'flex',
                  color: secondary,
                  fontSize: 12,
                  lineHeight: 1.6,
                  gap: '4px 16px',
                  flexWrap: 'wrap',
                  paddingTop: 8,
                }}
              >
                <span>
                  {t('team.operations.last')} · {live?.last_progress_at ? clock(live.last_progress_at) : '—'}
                  {live?.activity === 'tool_call' ? ' · ' + t('team.operations.tool') : ''}
                </span>
                {tools?.last && !tools.current && (
                  <span>
                    {t('team.tools.last')} · {t('team.tools.' + tools.last.action)} · {clock(tools.last.at)}
                  </span>
                )}
                {live?.check_since ? (
                  <span>
                    {t('team.operations.check')} · {clock(live.check_since)}
                  </span>
                ) : null}
                <span>
                  {t('team.efficiency.memberState.queued')} · {queued}
                </span>
                {phase === 'quota' && retry ? (
                  <span>{t('team.efficiency.nextRetry', { time: new Date(retry).toLocaleString() })}</span>
                ) : null}
                {live?.locks?.map((lock) => (
                  <span key={lock}>{t('team.efficiency.lockTooltip', { resource: lock })}</span>
                ))}
              </div>
              {assigned.map((task) => (
                <div
                  key={task.id}
                  style={{ marginTop: 10, borderTop: '1px solid var(--color-border-2)', paddingTop: 9 }}
                >
                  <Button
                    type='text'
                    size='small'
                    style={{
                      ...linkStyle,
                      fontSize: 13,
                      textDecoration: 'underline',
                      textDecorationColor: 'var(--color-border-4)',
                      textUnderlineOffset: 3,
                    }}
                    onClick={() => select(task)}
                  >
                    {task.subject}
                  </Button>
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
};
