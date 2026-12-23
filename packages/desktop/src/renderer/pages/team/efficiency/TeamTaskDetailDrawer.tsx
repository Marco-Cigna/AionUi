/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Drawer, Empty, Spin, Tag, Typography } from '@arco-design/web-react';
import { Comment, Lock, Refresh } from '@icon-park/react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';
import { ipcBridge } from '@/common';
import type { ITeamTaskItem, TeamAssistant, TTeamTaskResult } from '@/common/types/team/teamTypes';
import type { TaskExecutionState, TaskSummary } from './teamBoardState';

type Props = {
  team_id: string;
  task: ITeamTaskItem | null;
  taskId: string | null;
  summary?: TaskSummary;
  executionState?: TaskExecutionState;
  assistants: TeamAssistant[];
  onClose: () => void;
  onAskLead: (prefill: string) => void;
};

const TeamTaskDetailDrawer: React.FC<Props> = ({
  team_id,
  task,
  taskId,
  summary,
  executionState,
  assistants,
  onClose,
  onAskLead,
}) => {
  const { t } = useTranslation();

  const {
    data: resultData,
    isLoading,
    mutate,
  } = useSWR<TTeamTaskResult>(
    task ? `team-task-result/${team_id}/${task.id}` : null,
    () => ipcBridge.team.getTaskResult.invoke({ team_id, task_id: task!.id }),
    { revalidateOnFocus: false }
  );

  const ownerName = task?.owner
    ? (assistants.find((a) => a.slot_id === task.owner)?.assistant_name ?? task.owner)
    : t('team.efficiency.unassigned', { defaultValue: 'Unassigned' });

  return (
    <Drawer
      width='min(480px, 100%)'
      headerStyle={{
        height: 'auto',
        minHeight: 48,
        maxHeight: '30%',
        alignItems: 'flex-start',
        overflowY: 'auto',
        paddingBlock: 12,
      }}
      visible={Boolean(taskId)}
      onCancel={onClose}
      footer={
        task ? (
          <div className='flex flex-wrap items-center gap-8px'>
            <Button
              type='primary'
              size='small'
              icon={<Comment theme='outline' size='14' fill='currentColor' style={{ marginInlineEnd: 4 }} />}
              onClick={() => {
                onAskLead(`About task ${task.id} ("${task.subject}"): `);
                onClose();
              }}
            >
              {t('team.efficiency.drawer.askLead', { defaultValue: 'Ask Lead about this' })}
            </Button>
            {executionState === 'failed' || executionState === 'paused' || executionState === 'quota' ? (
              <Button
                type='secondary'
                size='small'
                onClick={() => {
                  onAskLead(
                    t('team.efficiency.drawer.retryPrompt', {
                      id: task.id,
                      defaultValue:
                        'Check task {{id}} and propose a retry or reassignment. Preserve any pending approval.',
                    })
                  );
                  onClose();
                }}
              >
                {t('team.efficiency.drawer.askRecovery', { defaultValue: 'Ask Lead about recovery' })}
              </Button>
            ) : null}
            <Button
              type='secondary'
              size='small'
              onClick={() => {
                onAskLead(`Please revise task ${task.id} ("${task.subject}"): `);
                onClose();
              }}
            >
              {t('team.efficiency.drawer.askRevise', { defaultValue: 'Ask Lead to revise' })}
            </Button>
          </div>
        ) : null
      }
      title={task && <div className='min-w-0 pe-24px font-600 text-15px text-t-primary'>{task.subject}</div>}
      style={{ overflowWrap: 'anywhere' }}
    >
      {task ? (
        <div className='flex flex-col gap-16px text-13px'>
          <div className='flex flex-col gap-4px'>
            <div className='flex items-center gap-6px flex-wrap'>
              <span data-team-tone={summary?.tone ?? 'neutral'} data-team-label=''>
                {summary?.label ?? task.status}
              </span>
              {task.kind ? <Tag size='small'>{task.kind}</Tag> : null}
              {task.task_class ? (
                <Tag size='small' color='purple'>
                  {task.task_class}
                </Tag>
              ) : null}
              {task.exclusive_resource ? (
                <Tag size='small' color='orangered' icon={<Lock theme='outline' size='12' fill='currentColor' />}>
                  {task.exclusive_resource}
                </Tag>
              ) : null}
            </div>
            <Typography.Text className='text-12px text-t-secondary break-all' copyable={{ text: task.id }}>
              #{task.id} · {ownerName}
            </Typography.Text>
          </div>
          {task.description ? (
            <div>
              <div className='text-11px uppercase tracking-wider text-t-secondary mb-6px font-600'>
                {t('team.efficiency.drawer.description', { defaultValue: 'Description' })}
              </div>
              <div className='rounded-8px bg-fill-2 p-10px whitespace-pre-wrap text-t-primary'>{task.description}</div>
            </div>
          ) : null}

          {task.contract ? (
            <div>
              <div className='text-11px uppercase tracking-wider text-t-secondary mb-6px font-600'>
                {t('team.efficiency.drawer.contract', { defaultValue: 'Task Contract' })}
              </div>
              <div className='grid grid-cols-[112px_minmax(0,1fr)] gap-x-10px gap-y-6px rounded-8px border border-solid border-arco-2 p-10px text-12px'>
                {task.contract.objective ? (
                  <>
                    <div className='text-t-secondary'>
                      {t('team.efficiency.drawer.objective', { defaultValue: 'Objective' })}
                    </div>
                    <div className='text-t-primary'>{task.contract.objective}</div>
                  </>
                ) : null}
                {task.contract.owned_paths && task.contract.owned_paths.length > 0 ? (
                  <>
                    <div className='text-t-secondary'>
                      {t('team.efficiency.drawer.ownedPaths', { defaultValue: 'Owned paths' })}
                    </div>
                    <div className='text-t-primary font-mono text-11px'>{task.contract.owned_paths.join(', ')}</div>
                  </>
                ) : null}
                {task.contract.do_not_touch && task.contract.do_not_touch.length > 0 ? (
                  <>
                    <div className='text-t-secondary'>
                      {t('team.efficiency.drawer.doNotTouch', { defaultValue: 'Do not touch' })}
                    </div>
                    <div className='text-t-primary font-mono text-11px'>{task.contract.do_not_touch.join(', ')}</div>
                  </>
                ) : null}
                {task.contract.acceptance_criteria && task.contract.acceptance_criteria.length > 0 ? (
                  <>
                    <div className='text-t-secondary'>
                      {t('team.efficiency.drawer.acceptance', { defaultValue: 'Acceptance' })}
                    </div>
                    <ul className='m-0 pl-16px text-t-primary'>
                      {task.contract.acceptance_criteria.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {task.contract.required_checks && task.contract.required_checks.length > 0 ? (
                  <>
                    <div className='text-t-secondary'>
                      {t('team.efficiency.drawer.checks', { defaultValue: 'Checks' })}
                    </div>
                    <div className='text-t-primary font-mono text-11px'>
                      {task.contract.required_checks.join(' · ')}
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {task.blocked_by.length > 0 || task.blocks.length > 0 ? (
            <div>
              <div className='text-11px uppercase tracking-wider text-t-secondary mb-6px font-600'>
                {t('team.efficiency.drawer.dependencies', { defaultValue: 'Dependencies' })}
              </div>
              <div className='flex flex-col gap-6px text-12px'>
                {task.blocked_by.length > 0 ? (
                  <div className='flex items-center gap-6px flex-wrap'>
                    <span className='text-t-secondary'>
                      {t('team.efficiency.drawer.blockedBy', { defaultValue: 'Blocked by:' })}
                    </span>
                    {task.blocked_by.map((dep) => (
                      <Tag key={dep} size='small'>
                        <span title={dep}>#{dep.slice(-7)}</span>
                        {task.unresolved_dependencies?.[dep] === 'deleted' ||
                        task.unresolved_dependencies?.[dep] === 'missing'
                          ? ` · ${t(`team.efficiency.dependency.${task.unresolved_dependencies[dep]}`)}`
                          : null}
                      </Tag>
                    ))}
                  </div>
                ) : null}
                {task.blocks.length > 0 ? (
                  <div className='flex items-center gap-6px flex-wrap'>
                    <span className='text-t-secondary'>
                      {t('team.efficiency.drawer.blocks', { defaultValue: 'Blocks:' })}
                    </span>
                    {task.blocks.map((dep) => (
                      <Tag key={dep} size='small'>
                        <span title={dep}>#{dep.slice(-7)}</span>
                      </Tag>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <div>
            <div className='flex items-center justify-between mb-6px'>
              <span className='text-11px uppercase tracking-wider text-t-secondary font-600'>
                {t('team.efficiency.drawer.resultMd', { defaultValue: 'Result (result.md)' })}
              </span>
              <Button
                type='text'
                size='mini'
                aria-label={t('common.refresh')}
                title={t('common.refresh')}
                icon={<Refresh theme='outline' size='13' fill='currentColor' />}
                onClick={() => void mutate()}
              />
            </div>
            {isLoading ? (
              <div className='py-16px flex justify-center'>
                <Spin />
              </div>
            ) : resultData?.exists && resultData.content ? (
              <div className='rounded-8px bg-fill-2 p-10px text-12px font-mono whitespace-pre-wrap break-words text-t-primary'>
                {resultData.content}
              </div>
            ) : (
              <div className='rounded-8px border border-dashed border-arco-2 p-12px'>
                <Empty
                  description={
                    <Typography.Text type='secondary' className='text-12px'>
                      {t('team.efficiency.drawer.noResultYet', {
                        defaultValue: 'No result.md written yet.',
                      })}
                    </Typography.Text>
                  }
                />
              </div>
            )}
          </div>
        </div>
      ) : (
        <Empty
          description={t('team.efficiency.drawer.taskUnavailable', {
            defaultValue: 'This task is no longer available on the board.',
          })}
        />
      )}
    </Drawer>
  );
};

export default TeamTaskDetailDrawer;
