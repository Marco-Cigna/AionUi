/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useState } from 'react';
import { Button, Radio } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import type { ITeamTaskItem, TeamAssistant, TTeamResourceLock } from '@/common/types/team/teamTypes';
import type { TaskDisplay, TaskSummary, TeamMemberDisplayStatus } from '../../teamBoardState';
import type { useWorkerActivity } from '../../TeamLiveView';
import useSWR from 'swr';
import { ipcBridge } from '@/common';
import type { TeamTimeStats, TeamPerformance } from '@/common/types/team/teamTypes';
import { availableIdle, duration, hour, period, phases, utilisation } from './performance';
import css from './PerformanceView.module.css';

type Props = {
  teamId: string;
  members: TeamAssistant[];
  tasks: ITeamTaskItem[];
  activity: ReturnType<typeof useWorkerActivity>;
  display: ReadonlyMap<string, TaskDisplay>;
  describe: (task: ITeamTaskItem) => TaskSummary;
  locks: TTeamResourceLock[];
  stalled: ReadonlySet<string>;
  statuses: ReadonlyMap<string, TeamMemberDisplayStatus>;
  select: (task: ITeamTaskItem) => void;
  inspect: (slot: string) => void;
  draft: (text: string) => void;
};
const tones = {
  work: 'running',
  checks: 'testing',
  ready: 'stalled',
  dependency: 'review',
  resource: 'waiting',
  waiting: 'queue',
  quota: 'blocked',
  unavailable: 'offline',
  idle: 'ready',
};
const normalise = (s: string) => s.trim().toLowerCase();
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const pct = (v: number) => percent.format(v);

export default function PerformanceView({
  teamId,
  members,
  tasks,
  activity,
  display,
  describe,
  locks,
  stalled,
  statuses,
  select,
  inspect,
  draft,
}: Props) {
  const { t } = useTranslation();
  const [hours, setHours] = useState(1);
  const [all, setAll] = useState(false);
  const { snapshot, failed } = activity;
  const usage = failed ? undefined : snapshot?.usage;
  const now = snapshot?.time ?? Date.now();
  const { data, error } = useSWR<TeamPerformance>(
    ['team-performance', teamId, hours],
    () => ipcBridge.team.getPerformance.invoke({ team_id: teamId, hours }),
    { refreshInterval: 30000, revalidateOnFocus: true, keepPreviousData: false }
  );
  const report = !error && data?.hours === hours ? data : undefined;
  const missing = error ? t('team.operations.error') : t('common.loading');
  const slots = members.filter((m) => m.role !== 'leader');
  const lead = members.find((m) => m.role === 'leader');
  const rows = report?.harnesses ?? [];
  const time = report?.worker_time;
  const times = utilisation(time);
  const name = (id: string) => members.find((m) => m.slot_id === id)?.assistant_name ?? id;
  const waits = Object.entries(usage?.live_workers ?? {}).flatMap(([slot, live]) =>
    (live.checks ?? []).flatMap((check, index) =>
      check.state === 'resource'
        ? [{ slot, resource: check.resource, since: check.since ?? (index === 0 ? live.check_since : undefined) }]
        : []
    )
  );
  const held = new Map(locks.map((l) => [normalise(l.resource), l]));
  const resources = new Set([...held.keys(), ...waits.map((w) => normalise(w.resource ?? ''))]);
  const unassigned = tasks.filter(
    (task) => !task.owner && (task.status === 'pending' || task.status === 'in_progress')
  );
  const ready = unassigned.filter((task) => ['ready', 'review'].includes(display.get(task.id)?.bucket ?? ''));
  const idle = slots.filter(
    (m) => statuses.get(m.slot_id) === 'idle' && availableIdle(m.slot_id, tasks, usage?.live_workers?.[m.slot_id])
  );
  const cooling = slots.filter((m) => statuses.get(m.slot_id) === 'quota');
  const issues = tasks
    .filter((task) => {
      const d = display.get(task.id);
      return (
        task.status !== 'completed' &&
        (stalled.has(task.id) ||
          d?.bucket === 'blocked' ||
          ['failed', 'approval', 'escalated', 'resource', 'repair'].includes(d?.state ?? ''))
      );
    })
    .toSorted((a, b) => Number(stalled.has(b.id)) - Number(stalled.has(a.id)) || a.updated_at - b.updated_at);
  const attention = [...new Set([...issues, ...ready])];
  const labels = {
    work: t('team.performance.work'),
    checks: t('team.efficiency.memberState.checking') + ' / ' + t('team.efficiency.memberState.testing'),
    ready: t('team.performance.readyIdle'),
    dependency: t('team.performance.dependency'),
    resource: t('team.efficiency.memberState.resource'),
    waiting: t('team.efficiency.col.waiting'),
    quota: t('team.efficiency.memberState.quota'),
    unavailable: t('team.efficiency.memberState.paused') + ' / ' + t('team.efficiency.memberState.failed'),
    idle: t('team.efficiency.memberState.idle'),
  };
  const metric = (label: string, value: string | number, sub: string | number) => (
    <div className={css.metric}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{sub}</small>
    </div>
  );
  const statCells = (row: TeamTimeStats) => (
    <>
      <td>{row.count}</td>
      <td>{duration(row.mean)}</td>
      <td>{duration(row.median)}</td>
      <td>{duration(row.p95)}</td>
    </>
  );
  const statHeaders = (
    <>
      <th>{t('team.performance.samples')}</th>
      <th>{t('team.performance.average')}</th>
      <th>{t('team.performance.median')}</th>
      <th>P95</th>
    </>
  );
  const open = (slot: string) => (
    <Button className={css.link} size='mini' type='text' onClick={() => inspect(slot)}>
      {name(slot)}
    </Button>
  );
  return (
    <div className={css.scroll} data-testid='team-performance'>
      <header className={css.split}>
        <span>
          {report ? t('team.operations.updated') + ' · ' + new Date(report.as_of).toLocaleTimeString() : missing}
        </span>
        <Radio.Group
          type='button'
          size='small'
          value={hours}
          onChange={setHours}
          aria-label={t('team.performance.throughput')}
        >
          {[1, 6, 24, 168].map((h) => (
            <Radio key={h} value={h}>
              {period(h)}
            </Radio>
          ))}
        </Radio.Group>
      </header>
      {report ? (
        <>
          <div className={css.metrics}>
            {metric(
              t('team.performance.throughput'),
              (report.completed / hours).toLocaleString(undefined, { maximumFractionDigits: 2 }),
              report.completed + ' ' + t('team.efficiency.col.done')
            )}
            {metric(
              t('team.performance.elapsed'),
              duration(report.cycle.median),
              t('team.performance.median') + ' · ' + report.cycle.count
            )}
            {metric(
              t('team.performance.activeCycle'),
              duration(report.active.median),
              t('team.performance.median') + ' · ' + report.active.count + ' / ' + report.completed
            )}
            {metric(
              t('team.performance.incidents'),
              (report.legacy_limits ? '≈ ' : '') + report.incidents,
              t('team.performance.windows') + ' · ' + report.capacity_windows
            )}
          </div>
          <section className={css.card}>
            <h3>
              {t('team.performance.timings')}
              <small>{period(hours)}</small>
            </h3>
            <div className={css.table}>
              <table>
                <thead>
                  <tr>
                    <th>{t('team.performance.metric')}</th>
                    {statHeaders}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{t('team.performance.elapsed')}</td>
                    {statCells(report.cycle)}
                  </tr>
                  <tr>
                    <td>{t('team.performance.activeCycle')}</td>
                    {statCells(report.active)}
                  </tr>
                  <tr>
                    <td>
                      {t('team.performance.dispatch')} · {report.dispatch.count}/{report.assignments}
                    </td>
                    {statCells(report.dispatch)}
                  </tr>
                  <tr>
                    <td>{t('team.performance.pickup')}</td>
                    {statCells(report.pickup)}
                  </tr>
                  <tr>
                    <td>
                      {t('team.performance.response')} · {report.response.count}/{report.pickup.count}
                    </td>
                    {statCells(report.response)}
                  </tr>
                </tbody>
              </table>
            </div>
            <div className={css.coverage}>
              <strong>{t('team.performance.taskTotals')}</strong>
              {(['work', 'checks', 'waiting', 'inactive', 'unobserved'] as const).map((key) => (
                <span key={key}>
                  {key === 'unobserved'
                    ? t('team.performance.unobserved')
                    : key === 'inactive'
                      ? t('team.performance.inactiveTime')
                      : labels[key]}{' '}
                  <strong>
                    {duration(
                      key === 'unobserved'
                        ? report.unobserved
                        : report.active.count
                          ? (report.phases[key] ?? 0)
                          : undefined
                    )}
                  </strong>
                </span>
              ))}
            </div>
            <div className={css.note}>{t('team.performance.scope')}</div>
            <div className={css.coverage}>
              {report.estimated > 0 && (
                <span>
                  {t('team.performance.estimated')}{' '}
                  <strong>
                    {report.estimated} / {report.completed}
                  </strong>
                </span>
              )}
              {report.recording_since > report.as_of - hours * hour && (
                <span>
                  {t('team.performance.since')} <strong>{new Date(report.recording_since).toLocaleString()}</strong>
                </span>
              )}
            </div>
          </section>
          {!!report.resources.length && (
            <section className={css.card}>
              <h3>
                {t('team.performance.waits')}
                <small>{period(hours)}</small>
              </h3>
              <div className={css.table}>
                <table>
                  <thead>
                    <tr>
                      <th>{t('team.performance.resources')}</th>
                      <th>{t('team.performance.total')}</th>
                      {statHeaders}
                    </tr>
                  </thead>
                  <tbody>
                    {report.resources.map((row) => (
                      <tr key={row.name}>
                        <td>
                          <strong>{row.name}</strong>
                          <br />
                          <small>{row.slots.map(name).join(', ')}</small>
                        </td>
                        <td>{duration(row.total)}</td>
                        {statCells(row.time)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      ) : (
        <div className={css.note} role='status'>
          {missing}
        </div>
      )}
      <div className={css.live}>
        <strong>{t('team.performance.live')}</strong>
        {failed || !snapshot ? (
          <span>{failed ? t('team.operations.error') : t('common.loading')}</span>
        ) : (
          <>
            <span>
              {t('team.efficiency.unassigned')} · {unassigned.length}
            </span>
            <span>
              {t('team.efficiency.col.ready')} · {ready.length}
            </span>
            <span>
              {t('team.efficiency.memberState.idle')} · {idle.length}
            </span>
            <span>
              {t('team.efficiency.memberState.quota')} · {cooling.length}
            </span>
            <small>{new Date(now).toLocaleTimeString()}</small>
          </>
        )}
      </div>
      <div className={css.columns}>
        <section className={css.card}>
          <h3>
            {t('team.performance.bottlenecks')}{' '}
            <small>
              {attention.length} · {t('team.efficiency.memberState.quota')} {cooling.length}
            </small>
          </h3>
          {cooling.length > 0 && (
            <div className={css.row} data-team-tone='waiting'>
              <div>
                {cooling.map((m) => (
                  <React.Fragment key={m.slot_id}>{open(m.slot_id)}</React.Fragment>
                ))}{' '}
                · {t('team.efficiency.memberState.quota')}
              </div>
              <Button
                type='outline'
                size='mini'
                disabled={!lead?.conversation_id}
                onClick={() => draft(t('team.performance.clearPrompt'))}
              >
                {t('team.performance.clear')}
              </Button>
            </div>
          )}
          {!attention.length && !cooling.length && (
            <span className={css.note}>{failed ? t('team.operations.error') : t('team.performance.clearQueue')}</span>
          )}
          {(all ? attention : attention.slice(0, 5)).map((task) => {
            const summary = describe(task);
            const recovery =
              stalled.has(task.id) || ['failed', 'repair', 'escalated'].includes(display.get(task.id)?.state ?? '');
            return (
              <div key={task.id} className={css.row} data-team-tone={summary.tone}>
                <div className={css.grow}>
                  <small className={css.accent}>
                    {summary.owner ?? t('team.efficiency.unassigned')} · {summary.label}
                  </small>
                  <Button
                    type='text'
                    size='mini'
                    className={css.task}
                    title={task.subject}
                    onClick={() => select(task)}
                  >
                    {task.subject}
                  </Button>
                </div>
                {recovery && (
                  <Button
                    type='outline'
                    size='mini'
                    disabled={!lead?.conversation_id}
                    onClick={() => draft(t('team.performance.recoverPrompt', { id: task.id }))}
                  >
                    {t('team.performance.recover')}
                  </Button>
                )}
              </div>
            );
          })}
          {attention.length > 5 && (
            <Button type='text' size='mini' onClick={() => setAll(!all)}>
              {all ? t('team.activity.collapse') : t('team.activity.expand') + ' · ' + (attention.length - 5)}
            </Button>
          )}
        </section>
        <section className={css.card}>
          <h3>
            {t('team.performance.resources')}{' '}
            <small>
              {t('team.performance.locks')} · {held.size}
            </small>
            <small>
              {t('team.efficiency.col.waiting')} ·{' '}
              {failed || !snapshot?.data ? '—' : new Set(waits.map((w) => w.slot)).size}
            </small>
          </h3>
          {!resources.size && (
            <span className={css.note}>
              {failed || !snapshot?.data ? t('team.operations.empty') : t('team.performance.free')}
            </span>
          )}
          {[...resources]
            .toSorted(
              (a, b) =>
                Number(waits.some((w) => normalise(w.resource ?? '') === b)) -
                Number(waits.some((w) => normalise(w.resource ?? '') === a))
            )
            .map((key) => {
              const lock = held.get(key);
              return (
                <div className={css.resource} key={key}>
                  <strong>{lock?.resource || key || t('team.efficiency.memberState.resource')}</strong>
                  {lock && (
                    <div className={css.split}>
                      <span>
                        {t('team.efficiency.heldBy', { owner: lock.holder_label || name(lock.holder_slot_id) })}
                      </span>
                      <span>{duration(now - lock.acquired_at)}</span>
                    </div>
                  )}
                  {waits
                    .filter((w) => normalise(w.resource ?? '') === key)
                    .map((w, i) => (
                      <div data-team-tone='waiting' className={css.split} key={w.slot + i}>
                        <span>
                          {open(w.slot)} · {t('team.efficiency.col.waiting')}
                        </span>
                        <strong className={css.accent}>{duration(w.since ? now - w.since : undefined)}</strong>
                      </div>
                    ))}
                </div>
              );
            })}
        </section>
      </div>
      <section className={css.card}>
        <h3>
          {t('team.performance.utilisation')}
          <small>{period(hours)}</small>
        </h3>
        {!time ? (
          <div className={css.note}>{missing}</div>
        ) : (
          <>
            <div className={css.coverage}>
              <span>
                {t('team.performance.activeTime')} <strong>{duration(time.active_ms)}</strong>
              </span>
              <span>
                {t('team.performance.inactiveTime')} <strong>{duration(time.observed_ms - time.active_ms)}</strong>
              </span>
              <span>
                {t('team.performance.unobserved')}{' '}
                <strong>{duration(Math.max(0, hours * hour - time.observed_ms))}</strong>
              </span>
            </div>
            {time.observed_ms === 0 ? (
              <div className={css.note}>{t('team.performance.sampling')}</div>
            ) : (
              <div className={css.summary}>
                <div className={css.split}>
                  <strong>
                    {t('team.performance.efficiency')} · {times.efficiency === undefined ? '—' : pct(times.efficiency)}
                  </strong>
                  <span>
                    {t('team.performance.readyIdle')} · {duration(times.missed)}
                  </span>
                </div>
                <div className={css.note}>{t('team.performance.timeHint')}</div>
              </div>
            )}
          </>
        )}
        {slots.map((m) => {
          const row = times.rows.get(m.slot_id);
          if (!row) return null;
          const visible = phases.filter((phase) => row.parts[phase] > 0);
          return (
            <div className={css.util} key={m.slot_id}>
              {open(m.slot_id)}
              <div className={css.grow}>
                <div className={css.bar}>
                  {visible.map((phase) => (
                    <span
                      key={phase}
                      data-team-tone={tones[phase]}
                      title={labels[phase] + ' · ' + duration(row.parts[phase])}
                      style={{ width: (row.parts[phase] / row.total) * 100 + '%' }}
                    />
                  ))}
                </div>
                <div className={css.legend}>
                  {visible.map((phase) => (
                    <small key={phase} data-team-tone={tones[phase]}>
                      <i data-team-dot='' />
                      {labels[phase]} · {duration(row.parts[phase])} ({pct(row.parts[phase] / row.total)})
                    </small>
                  ))}
                </div>
              </div>
              <div className={css.ratio}>
                <strong>{pct(row.busy / row.total)}</strong>
                <small>
                  {duration(row.busy)} / {duration(row.total)}
                </small>
              </div>
            </div>
          );
        })}
      </section>
      <section className={css.card}>
        <h3>
          {t('team.performance.harness')}
          <small>{period(hours)}</small>
        </h3>
        <div className={css.table}>
          <table>
            <thead>
              <tr>
                <th>{t('team.performance.provider')}</th>
                <th>{t('team.performance.taskType')}</th>
                <th>{t('team.performance.turns')}</th>
                <th>{t('team.performance.average')}</th>
                <th>{t('team.performance.median')}</th>
                <th>P95</th>
                <th>{t('team.efficiency.memberState.failed')}</th>
                <th>{t('team.performance.cancelled')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={JSON.stringify([row.lead, row.backend, row.model, row.kind])}>
                  <td>
                    <strong>
                      {row.lead ? t('team.efficiency.leadLabel') : t('team.performance.worker')} · {row.backend || '—'}
                    </strong>
                    <br />
                    <small>{row.model || '—'}</small>
                  </td>
                  <td>{row.kind === 'unknown' ? t('team.efficiency.memberState.unknown') : row.kind}</td>
                  {statCells(row.time)}
                  <td>{row.failed}</td>
                  <td>{row.cancelled}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && <div className={css.note}>{report ? t('team.activity.empty') : missing}</div>}
      </section>
    </div>
  );
}
