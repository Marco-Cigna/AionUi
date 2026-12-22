/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import { configService } from '@/common/config/configService';
import { chatFileRefPath, type ChatFileRef } from '@/common/types/chatFile';
import { isElectronDesktop } from '@/renderer/utils/platform';

/** WebUI must never launch applications on the backend host. */
export const prefersExternalOpen = (): boolean =>
  isElectronDesktop() && configService.get('system.openExternally') !== false;

/** File types supported by AionCore's restricted preview opener. */
export const isExternalPreviewPath = (path: string): boolean =>
  /\.(?:png|html?)$/i.test(path) && !path.includes('\0') && !/[\r\n]/.test(path);

/** Check the actual file reference, never the link label or preview title. */
export const isExternalPreviewFile = (file: ChatFileRef): boolean => {
  const path = chatFileRefPath(file);
  if (file.kind !== 'project' && !/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path)) return false;
  return isExternalPreviewPath(path);
};

/** Only call in response to a user click. Leave the usual preview as the fallback. */
export const tryOpenExternalFile = async (file: ChatFileRef): Promise<boolean> => {
  if (!isExternalPreviewFile(file) || !prefersExternalOpen()) return false;
  try {
    await ipcBridge.fs.openPreviewFile.invoke({ file });
    return true;
  } catch {
    return false;
  }
};
