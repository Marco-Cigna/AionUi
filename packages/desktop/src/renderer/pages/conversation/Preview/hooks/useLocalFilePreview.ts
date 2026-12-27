/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { localFileRef, projectFileRef } from '@/common/types/chatFile';
import { Message } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import { downloadFileFromRef } from '@/renderer/utils/file/download';
import { tryOpenExternalFile } from '@/renderer/utils/ui/externalOpen';
import type { LocalFileLinkReference } from '@/renderer/components/Markdown/markdownUtils';
import { getContentTypeByExtension } from '@/renderer/pages/conversation/Preview/fileUtils';
import { usePreviewContext } from '@/renderer/pages/conversation/Preview/context/PreviewContext';
import { resolvePreviewPayload, upgradeFileRef } from '@/renderer/utils/file/previewPayload';
import { getCurrentProject } from '@/renderer/pages/conversation/explorer/currentProjectStore';
import { useCallback } from 'react';

const getFileNameFromPath = (file_path: string): string => {
  const normalized = file_path.replace(/\\/g, '/');
  return normalized.split('/').pop() || file_path;
};

const getPreviewLanguage = (file_name: string): string => {
  const dotIndex = file_name.lastIndexOf('.');
  return dotIndex >= 0 ? file_name.slice(dotIndex + 1).toLowerCase() : '';
};

export const useLocalFilePreview = (workspace?: string) => {
  const { openPreview } = usePreviewContext();
  const { t } = useTranslation();

  return useCallback(
    async (file_path: string, reference?: LocalFileLinkReference) => {
      const fileName = getFileNameFromPath(file_path);
      const contentType = getContentTypeByExtension(fileName);
      // Project documents already carry their root. For relative links from chat,
      // upgrade the workspace itself, never the target (a symlink may point to a
      // different attached folder). Core checks owner and realpath at read time.
      let source = reference?.projectEntryId
        ? projectFileRef(reference.projectEntryId, file_path)
        : localFileRef(file_path);
      if (reference?.workspaceLink) {
        const { root, relativePath } = reference.workspaceLink;
        const project = getCurrentProject();
        const entry = await upgradeFileRef(localFileRef(root), project);
        if (entry.kind !== 'project' || entry.relative_path !== '' || project !== getCurrentProject()) {
          Message.error(t('messages.openLinkFailed'));
          return;
        }
        source = projectFileRef(entry.pe_id, relativePath);
      }
      if (source.kind === 'project' && reference?.line == null && /\.zip$/i.test(fileName)) {
        try {
          await downloadFileFromRef(source, fileName);
        } catch {
          Message.error(t('messages.downloadFailed'));
        }
        return;
      }
      if (reference?.line == null && (await tryOpenExternalFile(source))) return;
      const fileRef = await upgradeFileRef(source, getCurrentProject());
      const absolutePath = source.kind === 'project' ? undefined : file_path;

      try {
        // Shared gate: applies the size ceiling, reads content only when the file
        // is within it, and returns the mtime used as the save-time If-Match. It
        // throws when the file is missing, which is the existence pre-check this
        // entry point has always relied on.
        const payload = await resolvePreviewPayload(fileRef, contentType);

        openPreview(
          payload.content,
          contentType,
          {
            title: fileName,
            file_name: fileName,
            fileRef,
            file_path: absolutePath,
            workspace,
            language: getPreviewLanguage(fileName),
            targetLine: reference?.line,
            targetColumn: reference?.column,
            // An oversized file is read-only: no content was read, so there is
            // nothing to edit and no partial content that could be written back.
            editable: contentType === 'markdown' || contentType === 'image' || payload.oversized ? false : undefined,
            oversized: payload.oversized,
            sizeBytes: payload.sizeBytes,
            thresholdBytes: payload.thresholdBytes,
            lastModified: payload.lastModified,
          },
          { replace: true }
        );
      } catch {
        openPreview(
          '',
          contentType,
          {
            title: fileName,
            file_name: fileName,
            fileRef,
            file_path: absolutePath,
            workspace,
            language: getPreviewLanguage(fileName),
            targetLine: reference?.line,
            targetColumn: reference?.column,
            editable: false,
            missingFile: true,
          },
          { replace: true }
        );
      }
    },
    [openPreview, workspace, t]
  );
};
