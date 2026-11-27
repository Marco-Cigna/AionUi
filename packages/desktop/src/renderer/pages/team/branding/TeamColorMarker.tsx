/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import classNames from 'classnames';
import React from 'react';

import { useTeamBranding } from './useTeamBranding';

/**
 * The team color as a bar on the leading edge of the team's sidebar row, so
 * teams are easy to tell apart at a glance, with or without a logo. Renders
 * nothing for teams without a color. Place it inside a `relative` row.
 */
const TeamColorMarker: React.FC<{ team_id: string; collapsed?: boolean; testId?: string }> = ({
  team_id,
  collapsed = false,
  testId,
}) => {
  const { branding } = useTeamBranding(team_id);
  if (!branding.color) return null;
  return (
    <span
      aria-hidden
      data-testid={testId}
      className={classNames(
        'absolute start-2px w-3px rd-full pointer-events-none',
        collapsed ? 'top-10px bottom-10px' : 'top-7px bottom-7px'
      )}
      style={{ background: branding.color }}
    />
  );
};

export default TeamColorMarker;
