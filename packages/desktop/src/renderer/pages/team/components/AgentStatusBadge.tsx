import React from 'react';
import { useTranslation } from 'react-i18next';
import { memberStatusColor, type TeamMemberDisplayStatus } from '../efficiency/teamBoardState';

type Props = {
  status: TeamMemberDisplayStatus;
  testId?: string;
  /** 作为头像右下角叠加点时：绝对定位到右下角、带描边环以脱离头像底色。 */
  overlay?: boolean;
};

const dotColors = { red: 'bg-red-500', green: 'bg-green-500', gray: 'bg-gray-400' };

const AgentStatusBadge: React.FC<Props> = ({ status, testId, overlay = true }) => {
  const { t } = useTranslation();
  const color =
    status === 'dormant' ? 'bg-transparent border border-solid border-gray-400' : dotColors[memberStatusColor(status)];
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
