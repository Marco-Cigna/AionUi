/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */
import { BrowserWindow } from 'electron';

const stages = ['starting', 'database', 'agents', 'recovery', 'opening'] as const;
type Stage = (typeof stages)[number];

// The splash runs before the application bridges exist. Keep it entirely
// script-free, with no preload, network access or application data.
function page(label: string, step: number): string {
  const text = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<!doctype html><html><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>AionUi</title><style>
  :root{color-scheme:light dark;--accent:light-dark(#4564db,#96acff)}
  body{margin:0;background:light-dark(#fafbff,#191b23);color:light-dark(#161922,#f3f5ff);
    font:14px "Segoe UI",sans-serif;padding:27px 32px;app-region:drag}
  header{display:flex;align-items:center;gap:12px;font-size:22px;font-weight:600;letter-spacing:-.6px}
  svg{color:var(--accent)}
  main{margin:18px 0 14px;line-height:20px;min-height:20px}
  footer{display:flex;gap:5px}
  i{flex:1;height:4px;border-radius:4px;background:color-mix(in srgb,currentColor 15%,transparent)}
  i:nth-child(-n+${step + 1}){background:var(--accent)}
  @media(prefers-reduced-motion:no-preference){i:nth-child(${step + 1}){animation:pulse 1s ease-in-out infinite alternate}}
  @keyframes pulse{from{opacity:.35}to{opacity:1}}
  </style></head><body><header><svg width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
  <rect x="2" y="2" width="26" height="26" rx="8" stroke="currentColor" stroke-width="2.5"/>
  <path d="M8 21L15 8L22 21M12 17H18" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5"/>
  </svg>AionUi</header><main dir="auto" role="status">${text}</main>
  <footer aria-hidden="true">${'<i></i>'.repeat(stages.length)}</footer></body></html>`;
}

export class StartupSplash {
  private window?: BrowserWindow;
  private labels: Record<Stage, string>;
  private step = 0;
  private finished = false;

  visible() {
    return this.window != null && !this.window.isDestroyed();
  }

  show(labels: Record<Stage, string>) {
    if (this.finished) return;
    try {
      if (!this.window || this.window.isDestroyed()) {
        this.labels = labels;
        this.window = new BrowserWindow({
          width: 440,
          height: 158,
          useContentSize: true,
          frame: false,
          center: true,
          resizable: false,
          maximizable: false,
          show: false,
          title: 'AionUi',
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
        });
        this.render();
      }
      if (this.window.isMinimized()) this.window.restore();
      this.window.show();
      this.window.focus();
    } catch (error) {
      console.warn('[AionUi] Startup screen unavailable', error);
    }
  }

  advance(stage: Stage) {
    const next = stages.indexOf(stage);
    if (this.finished || next <= this.step) return;
    this.step = next;
    if (this.visible()) this.render();
  }

  private render() {
    const step = this.step;
    const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(page(this.labels[stages[step]], step));
    console.info('[AionUi] Startup screen', stages[step]);
    void this.window?.loadURL(url).catch((error: unknown) => {
      // Fast startup can supersede a navigation before its first paint.
      if (!this.finished && step === this.step) console.warn('[AionUi] Startup screen load failed', error);
    });
  }

  finish() {
    this.finished = true;
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
  }
}
