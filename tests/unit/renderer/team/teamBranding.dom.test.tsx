/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, render, renderHook } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import type { TeamAssistant } from '@/common/types/team/teamTypes';
import TeamColorMarker from '@/renderer/pages/team/branding/TeamColorMarker';
import TeamLogo from '@/renderer/pages/team/branding/TeamLogo';
import {
  contrastTextColor,
  normalizeHexColor,
  readTeamBranding,
  sanitizeTeamBranding,
  writeTeamBranding,
} from '@/renderer/pages/team/branding/teamBranding';
import { useTeamBranding } from '@/renderer/pages/team/branding/useTeamBranding';
import { useTeamMemberColors } from '@/renderer/pages/team/identity/useTeamMemberColors';
import { pruneOrphanTeamStorage } from '@/renderer/pages/team/utils/teamStorage';

const LOGO = 'data:image/png;base64,iVBORw0KGgo=';

afterEach(() => localStorage.clear());

describe('teamBranding storage', () => {
  it('normalises hex colors and rejects anything else', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc');
    expect(normalizeHexColor('#4F8AC9')).toBe('#4f8ac9');
    expect(normalizeHexColor('#4f8ac9ff')).toBe('#4f8ac9');
    expect(normalizeHexColor('red')).toBeUndefined();
    expect(normalizeHexColor('url(javascript:alert(1))')).toBeUndefined();
  });

  it('drops malformed fields from stored branding', () => {
    expect(
      sanitizeTeamBranding({
        color: 'blue',
        logo: 'https://example.com/a.png',
        member_colors: { s1: '#112233', s2: 'nope' },
      })
    ).toEqual({ member_colors: { s1: '#112233' } });
    expect(sanitizeTeamBranding('x')).toEqual({});
  });

  it('round-trips, clears when empty, and is pruned with its team', () => {
    writeTeamBranding('t1', { color: '#4F8AC9', logo: LOGO });
    expect(readTeamBranding('t1')).toEqual({ color: '#4f8ac9', logo: LOGO });
    writeTeamBranding('t1', {});
    expect(localStorage.getItem('team-branding-t1')).toBeNull();

    writeTeamBranding('gone', { color: '#112233' });
    pruneOrphanTeamStorage(['t1']);
    expect(localStorage.getItem('team-branding-gone')).toBeNull();
  });

  it('picks readable text on light and dark team colors', () => {
    expect(contrastTextColor('#ffffff')).toBe('#1d1d1f');
    expect(contrastTextColor('#1a237e')).toBe('#ffffff');
  });
});

describe('useTeamBranding', () => {
  it('updates every mounted view when branding is saved', () => {
    const { result: a } = renderHook(() => useTeamBranding('t1'));
    const { result: b } = renderHook(() => useTeamBranding('t1'));
    act(() => a.current.setBranding({ color: '#c07d97' }));
    expect(b.current.branding).toEqual({ color: '#c07d97' });
  });
});

describe('TeamLogo', () => {
  it('keeps the fallback for unbranded teams and shows the logo once set', () => {
    const { queryByTestId, getByTestId } = render(
      <TeamLogo team_id='t1' testId='logo' fallback={<span data-testid='fallback' />} />
    );
    expect(getByTestId('fallback')).toBeTruthy();
    act(() => writeTeamBranding('t1', { logo: LOGO }));
    expect(queryByTestId('fallback')).toBeNull();
    expect(getByTestId('logo').getAttribute('src')).toBe(LOGO);
  });

  it('draws the icon on the team color when there is no logo', () => {
    writeTeamBranding('t2', { color: '#4f8ac9' });
    const { getByTestId } = render(<TeamLogo team_id='t2' testId='logo' />);
    expect(getByTestId('logo').style.background).toBe('rgb(79, 138, 201)');
  });

  it('ignores the team color when showColor is off (the header)', () => {
    writeTeamBranding('t2', { color: '#4f8ac9' });
    const { getByTestId, queryByTestId } = render(
      <TeamLogo team_id='t2' testId='logo' showColor={false} fallback={<span data-testid='fallback' />} />
    );
    expect(getByTestId('fallback')).toBeTruthy();
    expect(queryByTestId('logo')).toBeNull();
    act(() => writeTeamBranding('t2', { color: '#4f8ac9', logo: LOGO }));
    expect(getByTestId('logo').getAttribute('src')).toBe(LOGO);
  });
});

describe('TeamColorMarker', () => {
  it('marks the sidebar row in the team color, with or without a logo', () => {
    const { queryByTestId, getByTestId } = render(<TeamColorMarker team_id='t3' testId='marker' />);
    expect(queryByTestId('marker')).toBeNull();
    act(() => writeTeamBranding('t3', { color: '#4f8ac9', logo: LOGO }));
    expect(getByTestId('marker').style.background).toBe('rgb(79, 138, 201)');
    act(() => writeTeamBranding('t3', { logo: LOGO }));
    expect(queryByTestId('marker')).toBeNull();
  });
});

describe('useTeamMemberColors with branding', () => {
  const member = (slot_id: string, role: 'leader' | 'teammate'): TeamAssistant => ({
    slot_id,
    conversation_id: `conv-${slot_id}`,
    role,
    assistant_backend: 'claude',
    assistant_name: slot_id,
    status: 'idle',
    context_reset: { availability: 'unavailable' } as TeamAssistant['context_reset'],
  });
  const assistants = [member('lead', 'leader'), member('m1', 'teammate'), member('m2', 'teammate')];

  it('keeps the palette with a team color, and applies member overrides', () => {
    const { result } = renderHook(() => useTeamMemberColors('t1', assistants));
    expect(result.current.colorOf('lead')).toBe('var(--brand)');
    const autoM1 = result.current.colorOf('m1');

    // The team color marks the team in the sidebar only; the leader keeps its palette color.
    act(() => writeTeamBranding('t1', { color: '#d0605e', member_colors: { m2: '#112233' } }));
    expect(result.current.colorOf('lead')).toBe('var(--brand)');
    expect(result.current.colorOfConversation('conv-lead')).toBe('var(--brand)');
    expect(result.current.colorOf('m1')).toBe(autoM1);
    expect(result.current.colorOf('m2')).toBe('#112233');
    expect(result.current.colorOfConversation('conv-m2')).toBe('#112233');
    // Unknown senders fall back to the leader's color, as before.
    expect(result.current.colorOf('stranger')).toBe('var(--brand)');

    act(() => writeTeamBranding('t1', { color: '#d0605e', member_colors: { lead: '#445566' } }));
    expect(result.current.colorOf('lead')).toBe('#445566');
  });
});
