/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ChatFileRef } from '@/common/types/chatFile';
import { useConfig } from '@/renderer/hooks/config/useConfig';
import { isElectronDesktop } from '@/renderer/utils/platform';
import { isExternalPreviewFile, tryOpenExternalFile } from '@/renderer/utils/ui/externalOpen';
import { Button, Message } from '@arco-design/web-react';
import React, { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';

/** Linked images follow their enclosing link instead of opening two targets. */
export const InsideFileLink = createContext(false);

/** Add an accessible system-open action to local images and attachment chips. */
export const ExternalFileButton = ({
  file,
  children,
}: {
  file: ChatFileRef;
  children: React.ReactNode | ((external: boolean) => React.ReactNode);
}) => {
  const [preference] = useConfig('system.openExternally');
  const insideLink = useContext(InsideFileLink);
  const { t } = useTranslation();
  const enabled = !insideLink && preference !== false && isExternalPreviewFile(file) && isElectronDesktop();
  const content = typeof children === 'function' ? children(enabled) : children;
  if (!enabled) return <>{content}</>;
  return (
    <Button
      type='text'
      className='!p-0 !h-auto !max-w-full !border-0 !bg-transparent'
      title={t('preview.openInSystemApp')}
      onClick={async (event) => {
        event.stopPropagation();
        if (!(await tryOpenExternalFile(file))) Message.error(t('preview.openInSystemFailed'));
      }}
    >
      {content}
    </Button>
  );
};
