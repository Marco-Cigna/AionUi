/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { TEAM_LOGO_MAX_SOURCE_BYTES, TEAM_LOGO_SIZE_PX } from './teamBranding';

export type LogoImageError = 'not-image' | 'too-large' | 'decode-failed';

export class LogoImageLoadError extends Error {
  constructor(readonly reason: LogoImageError) {
    super(reason);
  }
}

/**
 * Downscale an uploaded image to a square PNG data URL (center-cropped,
 * TEAM_LOGO_SIZE_PX on each side) so a logo costs a few KB of localStorage.
 */
export async function fileToLogoDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new LogoImageLoadError('not-image');
  if (file.size > TEAM_LOGO_MAX_SOURCE_BYTES) throw new LogoImageLoadError('too-large');

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new LogoImageLoadError('decode-failed'));
      element.src = objectUrl;
    });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (side <= 0) throw new LogoImageLoadError('decode-failed');
    const canvas = document.createElement('canvas');
    canvas.width = TEAM_LOGO_SIZE_PX;
    canvas.height = TEAM_LOGO_SIZE_PX;
    const context = canvas.getContext('2d');
    if (!context) throw new LogoImageLoadError('decode-failed');
    context.imageSmoothingQuality = 'high';
    context.drawImage(
      image,
      (image.naturalWidth - side) / 2,
      (image.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      TEAM_LOGO_SIZE_PX,
      TEAM_LOGO_SIZE_PX
    );
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
