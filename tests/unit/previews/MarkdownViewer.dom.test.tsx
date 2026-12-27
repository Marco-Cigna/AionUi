/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { Message } from '@arco-design/web-react';
import { setCurrentProject } from '@/renderer/pages/conversation/explorer/currentProjectStore';

const previewMocks = vi.hoisted(() => ({
  openPreview: vi.fn(),
}));
const copyTextMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('@/common', () => ({
  ipcBridge: {
    project: { resolveRef: { invoke: vi.fn() } },
    fs: {
      openPreviewFile: { invoke: vi.fn().mockResolvedValue(undefined) },
      fetchRemoteImage: { invoke: vi.fn() },
      getImageBase64: { invoke: vi.fn() },
      getFileMetadata: { invoke: vi.fn() },
      readFile: { invoke: vi.fn() },
      // ChatFileRef content endpoints — local file links open via a Local ref.
      getContentMetadata: { invoke: vi.fn() },
      readContent: { invoke: vi.fn() },
    },
  },
}));

vi.mock('@/common/chat/chatLib', () => ({
  joinPath: (base: string, rel: string) => `${base}/${rel}`,
}));

vi.mock('@/renderer/hooks/chat/useAutoScroll', () => ({
  useAutoScroll: () => {},
}));

vi.mock('@/renderer/hooks/ui/useTextSelection', () => ({
  useTextSelection: () => ({ selectedText: '', selectionPosition: null, clearSelection: vi.fn() }),
}));

vi.mock('@/renderer/hooks/chat/useTypingAnimation', () => ({
  useTypingAnimation: ({ content }: { content: string }) => ({
    displayedContent: content,
    isAnimating: false,
  }),
}));

vi.mock('@/renderer/utils/platform', () => ({
  isElectronDesktop: vi.fn(() => true),
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/renderer/utils/ui/clipboard', () => ({
  copyText: copyTextMock,
}));

vi.mock('@/renderer/pages/conversation/Preview/context/PreviewContext', () => ({
  useOptionalPreviewContext: () => ({ openBrowserTab: vi.fn() }),
  usePreviewContext: () => ({
    openPreview: previewMocks.openPreview,
  }),
}));

vi.mock('@/renderer/utils/chat/latexDelimiters', () => ({
  convertLatexDelimiters: (text: string) => text,
}));

vi.mock('@/renderer/pages/conversation/Preview/components/editors/MarkdownEditor', () => ({
  default: () => <div data-testid='markdown-editor' />,
}));

vi.mock('@/renderer/pages/conversation/Preview/components/renderers/SelectionToolbar', () => ({
  default: () => <div data-testid='selection-toolbar' />,
}));

vi.mock('@/renderer/pages/conversation/Preview/hooks/useScrollSyncHelpers', () => ({
  useContainerScroll: vi.fn(),
  useContainerScrollTarget: vi.fn(),
}));

vi.mock('@/renderer/components/Markdown/MermaidBlock', () => ({
  default: () => <div data-testid='mermaid-block' />,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('@arco-design/web-react', () => ({
  Button: ({
    children,
    icon,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: React.ReactNode }) => (
    <button type='button' {...props}>
      {icon}
      {children}
    </button>
  ),
  Message: {
    error: vi.fn(),
  },
  Tooltip: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@icon-park/react', () => ({
  Copy: () => <span data-testid='copy-icon' />,
}));

import MarkdownViewer from '@/renderer/pages/conversation/Preview/components/viewers/MarkdownViewer';
import { ipcBridge } from '@/common';
import { isElectronDesktop, openExternalUrl } from '@/renderer/utils/platform';

const fileMetadata = (path: string) => ({
  name: path.split(/[\\/]/).pop() || path,
  path,
  size: 128,
  type: 'file',
  lastModified: 1_717_000_000,
});

describe('MarkdownViewer', () => {
  afterEach(() => {
    setCurrentProject(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.mocked(isElectronDesktop).mockReturnValue(true);
    vi.mocked(ipcBridge.project.resolveRef.invoke).mockReset();
    vi.mocked(Message.error).mockClear();
    vi.mocked(ipcBridge.fs.openPreviewFile.invoke).mockClear();
    previewMocks.openPreview.mockClear();
    copyTextMock.mockClear();
    vi.mocked(ipcBridge.fs.getFileMetadata.invoke).mockReset();
    vi.mocked(ipcBridge.fs.getImageBase64.invoke).mockReset();
    vi.mocked(ipcBridge.fs.readFile.invoke).mockReset();
    vi.mocked(ipcBridge.fs.fetchRemoteImage.invoke).mockReset();
    // Default: file exists (metadata resolves); tests that read set readContent.
    vi.mocked(ipcBridge.fs.getContentMetadata.invoke).mockReset().mockResolvedValue(fileMetadata('/x'));
    vi.mocked(ipcBridge.fs.readContent.invoke).mockReset().mockResolvedValue('');
  });

  it('resolves a nested Markdown report within the workspace and keeps its project identity', async () => {
    setCurrentProject('project');
    vi.mocked(ipcBridge.project.resolveRef.invoke).mockResolvedValue({
      upgraded: true,
      file: { kind: 'project', pe_id: 'main', relative_path: '' },
    });
    vi.mocked(ipcBridge.fs.readContent.invoke).mockResolvedValue('# Notes');
    render(
      <MarkdownViewer
        workspace='/tmp/work'
        file_path='/tmp/work/docs/index.md'
        content='[notes](../nested/my%20notes.md)'
      />
    );
    expect(ipcBridge.project.resolveRef.invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'notes' }));
    const file = { kind: 'project', pe_id: 'main', relative_path: 'nested/my notes.md' };
    await waitFor(() =>
      expect(previewMocks.openPreview).toHaveBeenCalledWith(
        '# Notes',
        'markdown',
        expect.objectContaining({ fileRef: file, editable: false }),
        { replace: true }
      )
    );
    expect(ipcBridge.project.resolveRef.invoke).toHaveBeenCalledWith({
      project_id: 'project',
      file: { kind: 'local', path: '/tmp/work' },
    });
    expect(ipcBridge.fs.openPreviewFile.invoke).not.toHaveBeenCalled();
  });

  it('never falls back to unscoped local access after a failed workspace lookup', async () => {
    setCurrentProject('project');
    vi.mocked(ipcBridge.project.resolveRef.invoke).mockRejectedValue(new Error('no access'));
    render(<MarkdownViewer workspace='/tmp/work' file_path='/tmp/work/docs/index.md' content='[notes](../notes.md)' />);
    fireEvent.click(screen.getByRole('button', { name: 'notes' }));
    await waitFor(() => expect(Message.error).toHaveBeenCalledWith('messages.openLinkFailed'));
    expect(ipcBridge.fs.getContentMetadata.invoke).not.toHaveBeenCalled();
    expect(ipcBridge.fs.readContent.invoke).not.toHaveBeenCalled();
  });

  it('never clamps a project escape back into the project root', () => {
    const fileRef = { kind: 'project', pe_id: 'main', relative_path: 'docs/index.md' } as const;
    render(<MarkdownViewer content='[notes](../../notes.md)' fileRef={fileRef} />);
    expect(screen.getByText('notes').closest('a,button')).toBeNull();
    expect(ipcBridge.fs.getContentMetadata.invoke).not.toHaveBeenCalled();
  });

  it('shows the missing-file notice when the referenced document disappears', async () => {
    vi.mocked(ipcBridge.fs.getContentMetadata.invoke).mockRejectedValue(new Error('missing'));
    const fileRef = { kind: 'project', pe_id: 'main', relative_path: 'docs/index.md' } as const;
    render(<MarkdownViewer content='[notes](../notes.md)' fileRef={fileRef} />);
    fireEvent.click(screen.getByRole('button', { name: 'notes' }));
    await waitFor(() =>
      expect(previewMocks.openPreview).toHaveBeenCalledWith(
        '',
        'markdown',
        expect.objectContaining({ missingFile: true, editable: false }),
        { replace: true }
      )
    );
  });

  it.each([true, false])('downloads a project ZIP once with unmodified bytes (desktop: %s)', async (desktop) => {
    vi.mocked(isElectronDesktop).mockReturnValue(desktop);
    const fileRef = { kind: 'project', pe_id: 'main', relative_path: 'docs/index.md' } as const;
    const blob = new Blob([new Uint8Array([80, 75, 3, 4, 0, 255])], { type: 'application/zip' });
    const fetch = vi.fn().mockResolvedValue({ ok: true, blob: async () => blob });
    vi.stubGlobal('fetch', fetch);
    const create = vi.fn().mockReturnValue('blob:test');
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = vi.fn();
      }
    );
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    render(<MarkdownViewer content='[bundle](../My%20archive.zip)' fileRef={fileRef} />);
    fireEvent.click(screen.getByRole('button', { name: 'bundle' }));
    await waitFor(() => expect(downloads).toEqual(['My archive.zip']));
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('/api/fs/stream?kind=project&pe_id=main&relative_path=My+archive.zip')
    );
    expect(create).toHaveBeenCalledExactlyOnceWith(blob);
    expect(ipcBridge.fs.openPreviewFile.invoke).not.toHaveBeenCalled();
    expect(previewMocks.openPreview).not.toHaveBeenCalled();
  });

  it('reports a missing ZIP without opening a host application or a binary preview', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    const fileRef = { kind: 'project', pe_id: 'main', relative_path: 'docs/index.md' } as const;
    render(<MarkdownViewer content='[bundle](../bundle.zip)' fileRef={fileRef} />);
    fireEvent.click(screen.getByRole('button', { name: 'bundle' }));
    await waitFor(() => expect(Message.error).toHaveBeenCalledWith('messages.downloadFailed'));
    expect(ipcBridge.fs.openPreviewFile.invoke).not.toHaveBeenCalled();
    expect(previewMocks.openPreview).not.toHaveBeenCalled();
  });

  it('opens a project PNG by identity from an inline image', async () => {
    vi.mocked(ipcBridge.fs.readContent.invoke).mockResolvedValue('data:image/png;base64,abc123');
    render(
      <MarkdownViewer
        content='![chart](../chart.png)'
        fileRef={{ kind: 'project', pe_id: 'root', relative_path: 'docs/report.md' }}
      />
    );
    fireEvent.click(await screen.findByRole('img', { name: 'chart' }));
    expect(ipcBridge.fs.openPreviewFile.invoke).toHaveBeenCalledExactlyOnceWith({
      file: { kind: 'project', pe_id: 'root', relative_path: 'chart.png' },
    });
  });

  it('opens a relative HTML link next to the document', async () => {
    render(<MarkdownViewer content='[report](./my%20report.html)' file_path='C:/work/doc.md' />);
    fireEvent.click(screen.getByRole('button', { name: 'report' }));
    expect(ipcBridge.fs.openPreviewFile.invoke).toHaveBeenCalledWith({
      file: { kind: 'local', path: 'C:/work/my report.html' },
    });
  });

  it('keeps relative HTML links inside their project identity', () => {
    render(
      <MarkdownViewer
        content='[report](../my%20report.html)'
        fileRef={{ kind: 'project', pe_id: 'root', relative_path: 'docs/doc.md' }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'report' }));
    expect(ipcBridge.fs.openPreviewFile.invoke).toHaveBeenCalledWith({
      file: { kind: 'project', pe_id: 'root', relative_path: 'my report.html' },
    });
  });

  it('renders markdown content in preview mode', () => {
    render(<MarkdownViewer content='# Hello World' />);
    expect(screen.getByText('Hello World')).toBeInTheDocument();
  });

  it('renders MarkdownEditor in source mode', () => {
    render(<MarkdownViewer content='# Test' viewMode='source' />);
    expect(screen.getByTestId('markdown-editor')).toBeInTheDocument();
  });

  it('hides toolbar when hideToolbar is true', () => {
    render(<MarkdownViewer content='# Test' hideToolbar />);
    expect(screen.queryByText('preview.preview')).not.toBeInTheDocument();
  });

  it('opens local file links in the preview panel instead of browser windows', async () => {
    const filePath = '/Users/demo/Desktop/chart.jpg';
    vi.mocked(ipcBridge.fs.readContent.invoke).mockResolvedValue('data:image/jpeg;base64,abc123');

    render(<MarkdownViewer content={`[image](${filePath})`} file_path='/Users/demo/Desktop/test.md' />);

    expect(screen.queryByRole('link', { name: 'image' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'image' }));

    await waitFor(() => {
      expect(previewMocks.openPreview).toHaveBeenCalledWith(
        'data:image/jpeg;base64,abc123',
        'image',
        expect.objectContaining({
          file_name: 'chart.jpg',
          fileRef: { kind: 'local', path: filePath },
          file_path: filePath,
          language: 'jpg',
          editable: false,
        }),
        { replace: true }
      );
    });
    // Image link content read as a data URL over /content by Local ref.
    expect(ipcBridge.fs.readContent.invoke).toHaveBeenCalledWith({
      file: { kind: 'local', path: filePath },
      encoding: 'dataurl',
    });
  });

  it('opens hash range local file links at the start line in preview mode', async () => {
    const filePath = '/Users/demo/Desktop/app.ts';
    vi.mocked(ipcBridge.fs.readContent.invoke).mockResolvedValue('const value = 1;\n');

    render(<MarkdownViewer content={`[app.ts](${filePath}#L10-L20)`} file_path='/Users/demo/Desktop/test.md' />);

    expect(screen.queryByRole('link', { name: /app\.ts/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /app\.ts\s+L10-L20/ }));

    await waitFor(() => {
      expect(previewMocks.openPreview).toHaveBeenCalledWith(
        'const value = 1;\n',
        'code',
        expect.objectContaining({
          file_name: 'app.ts',
          file_path: filePath,
          language: 'ts',
          targetLine: 10,
          targetColumn: undefined,
          oversized: false,
          lastModified: 1_717_000_000,
        }),
        { replace: true }
      );
    });

    const metadata = previewMocks.openPreview.mock.calls[0]?.[2];
    expect(metadata).not.toHaveProperty('endLine');
    expect(metadata).not.toHaveProperty('targetEndLine');
  });

  it('opens encoded file URL hash links in preview mode', async () => {
    const filePath = '/Users/demo/Desktop/My File.ts';
    vi.mocked(ipcBridge.fs.readContent.invoke).mockResolvedValue('const value = 1;\n');

    render(<MarkdownViewer content='[encoded file](file:///Users/demo/Desktop/My%20File.ts#L1)' />);

    expect(screen.queryByRole('link', { name: 'encoded file' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /encoded file\s+L1/ }));

    await waitFor(() => {
      expect(previewMocks.openPreview).toHaveBeenCalledWith(
        'const value = 1;\n',
        'code',
        expect.objectContaining({
          file_name: 'My File.ts',
          file_path: filePath,
          language: 'ts',
          targetLine: 1,
          targetColumn: undefined,
          oversized: false,
          lastModified: 1_717_000_000,
        }),
        { replace: true }
      );
    });
  });

  it('keeps remote links as browser anchors', () => {
    render(<MarkdownViewer content='[docs](https://aionui.com/docs)' />);

    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('href', 'https://aionui.com/docs');
    fireEvent.click(link);
    expect(openExternalUrl).toHaveBeenCalledWith('https://aionui.com/docs');
  });

  it('sanitizes raw HTML in preview mode (drops <script>, keeps benign markup)', () => {
    const { container } = render(
      <MarkdownViewer content={'before<script>window.__xss = 1</script>after and <b>bold</b>'} />
    );
    expect(container.querySelectorAll('script')).toHaveLength(0);
    expect(container.querySelector('b')?.textContent).toBe('bold');
  });

  it('renders math via KaTeX in preview mode', () => {
    const { container } = render(<MarkdownViewer content='inline $x + y = z$ done' />);
    expect(container.querySelectorAll('.katex')).toHaveLength(1);
  });

  it('continues rendering local image markdown inline', async () => {
    const filePath = '/Users/demo/Desktop/chart.jpg';
    vi.mocked(ipcBridge.fs.getImageBase64.invoke).mockResolvedValue('data:image/jpeg;base64,abc123');

    render(<MarkdownViewer content={`![image](${filePath})`} file_path='/Users/demo/Desktop/test.md' />);

    await waitFor(() => {
      expect(screen.getByRole('img', { name: 'image' })).toHaveAttribute('src', 'data:image/jpeg;base64,abc123');
    });
    expect(previewMocks.openPreview).not.toHaveBeenCalled();
  });
});
