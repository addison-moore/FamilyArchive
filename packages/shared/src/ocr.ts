/** OCR and AI-assist jobs. */

export const OCR_QUEUE = "ocr";

export interface OcrJob {
  treeId: string;
  mediaId: string;
}

export const AI_QUEUE = "ai";

export interface AiCleanupJob {
  treeId: string;
  mediaId: string;
}

/** Media types that get OCR: PDFs and scanned-document images. */
export function isOcrEligible(mediaType: string): boolean {
  return mediaType === "pdf" || mediaType === "document";
}

/** Job state tracked in media metadata.ocr / metadata.ai. */
export type TextJobStatus = "queued" | "running" | "done" | "failed";

/**
 * How many PDF pages OCR should process given the document's page count (if
 * known) and the configured `OCR_MAX_PAGES` limit (`0` = unlimited). Returns
 * `null` only when both the document count and the cap are unbounded.
 */
export function resolveOcrPageCap(totalPages: number | null, maxPages: number): number | null {
  const cap = Number.isInteger(maxPages) && maxPages > 0 ? maxPages : null;
  if (totalPages !== null && totalPages >= 0) {
    return cap !== null ? Math.min(totalPages, cap) : totalPages;
  }
  return cap;
}
