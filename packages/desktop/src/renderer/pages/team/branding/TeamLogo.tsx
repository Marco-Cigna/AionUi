/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Peoples } from '@icon-park/react';
import React from 'react';

import { contrastTextColor, type TeamBranding } from './teamBranding';
import { useTeamBranding } from './useTeamBranding';

type TeamLogoViewProps = {
  branding: TeamBranding;
  size?: number;
  testId?: string;
};

/**
 * Team mark: the uploaded logo, else the Peoples icon on the team color, else
 * the plain Peoples icon (unbranded teams look exactly as before).
 */
export const TeamLogoView: React.FC<TeamLogoViewProps> = ({ branding, size = 16, testId }) => {
  const radius = Math.max(3, Math.round(size / 4));
  if (branding.logo) {
    return (
      <img
        src={branding.logo}
        alt=''
        data-testid={testId}
        className='block shrink-0 object-cover'
        style={{ width: size, height: size, borderRadius: radius }}
        draggable={false}
      />
    );
  }
  if (branding.color) {
    return (
      <span
        data-testid={testId}
        className='inline-flex shrink-0 items-center justify-center'
        style={{ width: size, height: size, borderRadius: radius, background: branding.color }}
      >
        <Peoples
          theme='outline'
          size={Math.round(size * 0.7)}
          fill={contrastTextColor(branding.color)}
          style={{ lineHeight: 0 }}
        />
      </span>
    );
  }
  return <Peoples data-testid={testId} theme='outline' size={size} fill='currentColor' style={{ lineHeight: 0 }} />;
};

/**
 * TeamLogoView bound to a team's live branding. `fallback` replaces the plain
 * icon for unbranded teams so existing call sites keep their exact markup.
 * `showColor={false}` ignores the team color (it marks the team in the sidebar only).
 */
const TeamLogo: React.FC<{
  team_id: string;
  size?: number;
  testId?: string;
  fallback?: React.ReactNode;
  showColor?: boolean;
}> = ({ team_id, size, testId, fallback, showColor = true }) => {
  const { branding: stored } = useTeamBranding(team_id);
  const branding = showColor ? stored : { ...stored, color: undefined };
  if (!branding.logo && !branding.color && fallback !== undefined) return <>{fallback}</>;
  return <TeamLogoView branding={branding} size={size} testId={testId} />;
};

export default TeamLogo;
