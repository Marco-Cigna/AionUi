import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TeamMemberDisplayStatus } from '../efficiency/teamBoardState';

type Props = {
  status: TeamMemberDisplayStatus;
  testId?: string;
  /** 作为头像右下角叠加点时：绝对定位到右下角、带描边环以脱离头像底色。 */
  overlay?: boolean;
};

const STATUS_CONFIG: Record<TeamMemberDisplayStatus, { color: string }> = {
  starting: { color: 'bg-blue-500' },
  queued: { color: 'bg-blue-500' },
  quota: { color: 'bg-orange-500' },
  paused: { color: 'bg-orange-500' },
  approval: { color: 'bg-orange-500' },
  stopped: { color: 'bg-gray-400' },
  unknown: { color: 'bg-gray-400' },
  pending: { color: 'bg-gray-400' },
  idle: { color: 'bg-gray-400' },
  active: { color: 'bg-green-500' },
  completed: { color: 'bg-gray-400' },
  failed: { color: 'bg-red-500' },
  // Dormant = never woken (leader-only warmup). Hollow/outlined dot reads as
  // "asleep", visually distinct from idle's solid gray.
  dormant: { color: 'bg-transparent border border-solid border-gray-400' },
};

const FALLBACK_COLOR = 'bg-gray-400';

const AgentStatusBadge: React.FC<Props> = ({ status, testId, overlay = true }) => {
  const { t } = useTranslation();
  const color = STATUS_CONFIG[status]?.color ?? FALLBACK_COLOR;
  const overlayClass = overlay
    ? 'absolute -bottom-1px -end-1px w-8px h-8px border-2 border-solid border-[color:var(--color-bg-base)]'
    : 'inline-block w-2 h-2';
  return (
    <span
      data-testid={testId}
      data-status={status}
      className={`${overlayClass} rounded-full ${color} ${status === 'active' ? 'animate-pulse' : ''}`}
      aria-label={t(`team.efficiency.memberState.${status}`, { defaultValue: status })}
    />
  );
};

export default AgentStatusBadge;
