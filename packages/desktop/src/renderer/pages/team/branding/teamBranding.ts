/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Per-team visual branding: a logo, a team color, and optional per-member
 * color overrides. Front-end only — stored in localStorage next to the other
 * per-team UI state (`team-member-colors-*`, `team-view-mode-*`) and pruned
 * with it when a team is removed.
 */

export const TEAM_BRANDING_PREFIX = 'team-branding-';
const CHANGE_EVENT = 'aionui:team-branding-changed';

/** Logos are downscaled to this many pixels square before storing. */
export const TEAM_LOGO_SIZE_PX = 96;
/** Reject source images larger than this before decoding. */
export const TEAM_LOGO_MAX_SOURCE_BYTES = 5 * 1024 * 1024;

export type TeamBranding = {
  /** Team color as `#rrggbb`. */
  color?: string;
  /** Logo as a `data:image/png;base64,…` URL. */
  logo?: string;
  /** Member color overrides keyed by `slot_id`, each `#rrggbb`. */
  member_colors?: Record<string, string>;
};

/** Suggested team colors — distinct hues that read on light and dark themes. */
export const TEAM_COLOR_PRESETS = [
  '#4f8ac9',
  '#5c9ea4',
  '#6ba07e',
  '#c99a4b',
  '#b58a5e',
  '#c07d97',
  '#9481bf',
  '#d0605e',
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Normalise `#RGB`, `#RRGGBB` or `#RRGGBBAA` to lowercase `#rrggbb`; anything else → undefined. */
export function normalizeHexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let hex = value.trim();
  if (/^#[0-9a-f]{3}$/i.test(hex)) {
    hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  } else if (/^#[0-9a-f]{8}$/i.test(hex)) {
    hex = hex.slice(0, 7);
  }
  return HEX_COLOR.test(hex) ? hex.toLowerCase() : undefined;
}

const isLogoDataUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(value);

/** Validate untrusted stored JSON into a TeamBranding (drops anything malformed). */
export function sanitizeTeamBranding(raw: unknown): TeamBranding {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const branding: TeamBranding = {};
  const color = normalizeHexColor(source.color);
  if (color) branding.color = color;
  if (isLogoDataUrl(source.logo)) branding.logo = source.logo;
  if (source.member_colors && typeof source.member_colors === 'object' && !Array.isArray(source.member_colors)) {
    const members: Record<string, string> = {};
    for (const [slot, value] of Object.entries(source.member_colors as Record<string, unknown>)) {
      const memberColor = normalizeHexColor(value);
      if (memberColor) members[slot] = memberColor;
    }
    if (Object.keys(members).length > 0) branding.member_colors = members;
  }
  return branding;
}

export const brandingStorageKey = (team_id: string): string => `${TEAM_BRANDING_PREFIX}${team_id}`;

export function readTeamBranding(team_id: string): TeamBranding {
  try {
    const raw = localStorage.getItem(brandingStorageKey(team_id));
    return raw ? sanitizeTeamBranding(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

/** Persist branding (an empty object removes the entry) and notify open views. */
export function writeTeamBranding(team_id: string, branding: TeamBranding): void {
  const clean = sanitizeTeamBranding(branding);
  const key = brandingStorageKey(team_id);
  if (Object.keys(clean).length === 0) {
    localStorage.removeItem(key);
  } else {
    // Throws QuotaExceededError when storage is full — callers surface it.
    localStorage.setItem(key, JSON.stringify(clean));
  }
  window.dispatchEvent(new CustomEvent<string>(CHANGE_EVENT, { detail: team_id }));
}

/** Subscribe to branding changes from this window (custom event) and other windows (storage event). */
export function subscribeTeamBranding(listener: (team_id: string) => void): () => void {
  const onCustom = (event: Event) => listener((event as CustomEvent<string>).detail);
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(TEAM_BRANDING_PREFIX)) listener(event.key.slice(TEAM_BRANDING_PREFIX.length));
  };
  window.addEventListener(CHANGE_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}

/** Readable foreground (near-black or white) for text drawn on a team color. */
export function contrastTextColor(hex: string): string {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return '#ffffff';
  const channel = (offset: number) => {
    const value = parseInt(normalized.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.45 ? '#1d1d1f' : '#ffffff';
}
