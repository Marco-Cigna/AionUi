/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { InsideFileLink } from '@/renderer/components/media/ExternalFileButton';
import { useOptionalPreviewContext } from '@/renderer/pages/conversation/Preview/context/PreviewContext';
import { openExternalUrl } from '@/renderer/utils/platform';
import { isExternalPreviewPath, prefersExternalOpen } from '@/renderer/utils/ui/externalOpen';
import { parseHttpUrl } from '@/renderer/utils/url';
import LocalFileLink from './LocalFileLink';
import { resolveLocalFileLinkReference, type LocalFileLinkReference } from './markdownUtils';

type MarkdownLinkProps = React.AnchorHTMLAttributes<HTMLAnchorElement> & {
  baseDir?: string;
  resolveProjectLink?: (path: string) => LocalFileLinkReference;
  onLocalFileLink?: (path: string, reference?: LocalFileLinkReference) => void | Promise<void>;
};

/** Resolve relative output links against the workspace or document, never the app URL. */
const resolveFileLink = (
  href: string,
  baseDir?: string,
  resolveProjectLink?: MarkdownLinkProps['resolveProjectLink']
) => {
  const absolute = resolveLocalFileLinkReference(href);
  if (absolute || !isExternalPreviewPath(href)) return absolute;
  if (/^[\\/]|[:?#]|%(?:2f|5c|3a)/i.test(href)) return null;
  if (resolveProjectLink) {
    try {
      return resolveProjectLink(decodeURIComponent(href));
    } catch {
      return null;
    }
  }
  if (!baseDir) return null;
  return resolveLocalFileLinkReference(`${baseDir.replace(/[\\/]+$/, '')}/${href.replace(/^\.\//, '')}`);
};

/** Shared link behaviour for chat messages and Markdown documents. */
export const MarkdownLink = ({
  baseDir,
  resolveProjectLink,
  onLocalFileLink,
  href = '',
  children,
  ...props
}: MarkdownLinkProps) => {
  const { t } = useTranslation();
  const preview = useOptionalPreviewContext();
  const reference = resolveFileLink(href, onLocalFileLink ? baseDir : undefined, resolveProjectLink);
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
