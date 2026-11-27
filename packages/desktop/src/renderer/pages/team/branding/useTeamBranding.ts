/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';

import { readTeamBranding, subscribeTeamBranding, writeTeamBranding, type TeamBranding } from './teamBranding';

/**
 * Read and update a team's branding. Every mounted view of the same team (sidebar,
 * header, member colors) stays in sync, including other windows.
 */
export function useTeamBranding(team_id: string | undefined): {
  branding: TeamBranding;
  setBranding: (next: TeamBranding) => void;
} {
  const [branding, setState] = useState<TeamBranding>(() => (team_id ? readTeamBranding(team_id) : {}));

  useEffect(() => {
    if (!team_id) {
      setState({});
      return undefined;
    }
    setState(readTeamBranding(team_id));
    return subscribeTeamBranding((changed) => {
      if (changed === team_id) setState(readTeamBranding(team_id));
    });
  }, [team_id]);

  const setBranding = useCallback(
    (next: TeamBranding) => {
      if (team_id) writeTeamBranding(team_id, next);
    },
    [team_id]
  );

  return { branding, setBranding };
}
