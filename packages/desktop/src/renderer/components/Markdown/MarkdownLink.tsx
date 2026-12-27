/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatFileRef } from '@/common/types/chatFile';
import { InsideFileLink } from '@/renderer/components/media/ExternalFileButton';
import { useOptionalPreviewContext } from '@/renderer/pages/conversation/Preview/context/PreviewContext';
import { openExternalUrl } from '@/renderer/utils/platform';
import { isExternalPreviewPath, prefersExternalOpen } from '@/renderer/utils/ui/externalOpen';
import { parseHttpUrl } from '@/renderer/utils/url';
import LocalFileLink from './LocalFileLink';
import { resolveLocalFileLinkReference, type LocalFileLinkReference } from './markdownUtils';

type MarkdownLinkProps = React.AnchorHTMLAttributes<HTMLAnchorElement> & {
  baseDir?: string;
  workspace?: string;
  projectDocument?: Extract<ChatFileRef, { kind: 'project' }>;
  onLocalFileLink?: (path: string, reference?: LocalFileLinkReference) => void | Promise<void>;
};

/** Resolve one local output without opening files or treating it as an app URL.
 * Return null for normal URLs, undefined for unsafe or unresolvable relative outputs. */
const resolveFileLink = (
  href: string,
  baseDir?: string,
  workspace?: string,
  projectDocument?: MarkdownLinkProps['projectDocument']
): LocalFileLinkReference | null | undefined => {
  if (/^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(href)) return resolveLocalFileLinkReference(href);
  const documentLink = /\.(?:md|markdown|mdown|mkd|zip)$/i.test(href);
  if (!documentLink && !isExternalPreviewPath(href)) return null;
  if (/%(?:2f|5c)/i.test(href)) return undefined;
  let path: string;
  try {
    path = decodeURIComponent(href).replace(/\\/g, '/');
  } catch {
    return undefined;
  }
  if (path.startsWith('/') || path.includes('\0') || /[:?#\r\n]/.test(path)) return undefined;

  const base = baseDir?.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = workspace?.replace(/\\/g, '/').replace(/\/+$/, '') ?? base;
  let parts: string[];
  if (projectDocument) {
    parts = projectDocument.relative_path.replace(/\\/g, '/').split('/').slice(0, -1);
  } else {
    if (base == null || root == null || (base !== root && !base.startsWith(`${root}/`))) return undefined;
    parts = base.slice(root.length).split('/').filter(Boolean);
  }
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return undefined;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const relativePath = parts.join('/');
  if (projectDocument) return { filePath: relativePath, projectEntryId: projectDocument.pe_id, rawReference: path };
  if (root == null) return undefined;
  const filePath = `${root}/${relativePath}`;
  const rootPath = /^[A-Za-z]:$/.test(root) ? root + '/' : root || '/';
  return {
    filePath,
    rawReference: filePath,
    ...(documentLink && { workspaceLink: { root: rootPath, relativePath } }),
  };
};

/** Shared link behaviour for chat messages and Markdown documents. */
export const MarkdownLink = ({
  baseDir,
  workspace,
  projectDocument,
  onLocalFileLink,
  href = '',
  children,
  ...props
}: MarkdownLinkProps) => {
  const { t } = useTranslation();
  const preview = useOptionalPreviewContext();
  const reference = resolveFileLink(href, onLocalFileLink ? baseDir : undefined, workspace, projectDocument);
  if (reference === undefined) return <span>{children}</span>;
  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!href) return;
    const url = event.currentTarget.href;
    const httpUrl = parseHttpUrl(url);
    if (httpUrl && preview && !prefersExternalOpen()) {
      preview.openBrowserTab(httpUrl);
      return;
    }
    openExternalUrl(url).catch((error: unknown) => {
      if (httpUrl && preview) preview.openBrowserTab(httpUrl);
      else console.error(t('messages.openLinkFailed'), error);
    });
  };
  return (
    <InsideFileLink.Provider value>
      {reference ? (
        <LocalFileLink reference={reference} onOpen={onLocalFileLink}>
          {children}
        </LocalFileLink>
      ) : (
        <a {...props} href={href} target='_blank' rel='noreferrer' onClick={handleClick}>
          {children}
        </a>
      )}
    </InsideFileLink.Provider>
  );
};
