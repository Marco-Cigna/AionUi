/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Personal-fork updates. A background task (`scripts/update-app.ps1 -Stage`)
 * merges upstream, builds an installer when there are new commits and stages
 * it in `%LOCALAPPDATA%\AionUi-updates`; the app announces it and installs it
 * when it is closed or reopened. Upstream's CDN updater stays off in fork builds.
 */

export type ForkUpdateState =
  /** Nothing to install. */
  | 'none'
  /** A newer build is staged; it installs when AionUi closes or reopens. */
  | 'ready'
  /** The installer is running right now. */
  | 'installing'
  /** The last install attempt did not take; it is not retried automatically. */
  | 'failed'
  /** The background check could not build (e.g. upstream changes conflict with the fork). */
  | 'attention';

export type ForkUpdateSnapshot = {
  state: ForkUpdateState;
  /** Commit the running app was built from. */
  running_commit?: string;
  staged?: {
    commit: string;
    built_at_ms: number;
    /** Commit subjects new since the running build, newest first. */
    changes: string[];
  };
  /** Why the state is `failed` or `attention`. */
  message?: string;
  /** Epoch ms of the background task's last check. */
  checked_at_ms?: number;
};

export type ForkUpdateRestartResult = { ok: true } | { ok: false; error: string };
