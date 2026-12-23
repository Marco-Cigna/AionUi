import React from 'react';
import { useTranslation } from 'react-i18next';
import '@renderer/styles/team-status.css';
import { getAgentTone, type TeamMemberDisplayStatus } from '../efficiency/teamBoardState';

type Props = {
  status: TeamMemberDisplayStatus;
  testId?: string;
  /** 作为头像右下角叠加点时：绝对定位到右下角、带描边环以脱离头像底色。 */
  overlay?: boolean;
};

const AgentStatusBadge: React.FC<Props> = ({ status, testId, overlay = true }) => {
  const { t } = useTranslation();
  const overlayClass = overlay
    ? 'absolute -bottom-1px -end-1px w-8px h-8px border-2 border-solid border-[color:var(--color-bg-base)]'
    : 'inline-block w-2 h-2';
  return (
    <span
      data-testid={testId}
      data-status={status}
      data-team-tone={getAgentTone(status)}
      data-team-dot={status === 'dormant' ? undefined : ''}
      className={`${overlayClass} rounded-full ${status === 'dormant' ? 'bg-transparent border border-solid border-gray-400' : ''}`}
      aria-label={t(`team.efficiency.memberState.${status}`, { defaultValue: status })}
    />
  );
};

export default AgentStatusBadge;
