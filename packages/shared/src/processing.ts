import { isBrowserRenderableImage } from "./media";

/** Media processing pipeline vocabulary. */

export const MEDIA_QUEUE = "media";

export interface MediaProcessJob {
  treeId: string;
  mediaId: string;
}

export const DERIVATIVE_KINDS = ["thumb", "preview", "pdf_page", "video_thumb"] as const;
export type DerivativeKind = (typeof DERIVATIVE_KINDS)[number];

/** Long-edge pixel size for grid thumbnails (thumb_512.webp). */
export const THUMB_SIZE = 512;

/** Long-edge pixel size for full-size lightbox previews (preview_2048.webp). */
export const PREVIEW_SIZE = 2048;

/** Cap on PDF page preview thumbnails; the rest stays readable via the original and OCR. */
export const MAX_PDF_PREVIEW_PAGES = 20;

/**
 * True when an image should get a 2048px WebP preview derivative: either the
 * original format isn't universally renderable in browsers (HEIC/HEIF/TIFF),
 * or either dimension exceeds PREVIEW_SIZE.
 */
export function needsImagePreview(
  mimeType: string,
  width: number | undefined,
  height: number | undefined,
): boolean {
  return (
    !isBrowserRenderableImage(mimeType) ||
    (width ?? 0) > PREVIEW_SIZE ||
    (height ?? 0) > PREVIEW_SIZE
  );
}
