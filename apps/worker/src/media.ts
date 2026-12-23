import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import {
  getDb,
  isForeignKeyViolation,
  mediaDerivatives,
  mediaItems,
  mergeMediaMetadata,
  recomputeInstanceUsage,
} from "@familyarchive/db";
import { derivativeKey, mediaPrefix } from "@familyarchive/media";
import {
  FACES_QUEUE,
  isFaceDetectionEligible,
  isOcrEligible,
  MAX_PDF_PREVIEW_PAGES,
  MEDIA_QUEUE,
  needsImagePreview,
  OCR_QUEUE,
  PREVIEW_SIZE,
  THUMB_SIZE,
  type FaceDetectJob,
  type DerivativeKind,
  type MediaProcessJob,
  type OcrJob,
  type ProcessingStatus,
} from "@familyarchive/shared";
import { Queue, Worker, type ConnectionOptions, type Job } from "bullmq";
import { and, eq, isNull } from "drizzle-orm";
import sharp from "sharp";
import type pino from "pino";

import { EXEC_LIMITS } from "./exec-limits";
import { extractImageExif, parseExifBuffer, type ExifMetadata } from "./exif";
import { isHeifMime, readableImagePath } from "./image-input";
import { storageDriverFor } from "./storage";

const execFileAsync = promisify(execFile);

interface DerivativeOutput {
  kind: DerivativeKind;
  page: number;
  fileName: string;
  localPath: string;
  width?: number;
  height?: number;
}

async function makeThumb(
  sourcePath: string,
  outPath: string,
  autoRotate = true,
): Promise<DerivativeOutput> {
  let image = sharp(sourcePath, { failOn: "error" });
  if (autoRotate) image = image.rotate(); // respect EXIF orientation (skip for already-oriented HEIF)
  const result = await image
    .resize(THUMB_SIZE, THUMB_SIZE, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(outPath);
  return {
    kind: "thumb",
    page: 0,
    fileName: "thumb_512.webp",
    localPath: outPath,
    width: result.width,
    height: result.height,
  };
}

async function makePreview(
  sourcePath: string,
  outPath: string,
  autoRotate = true,
): Promise<DerivativeOutput> {
  let image = sharp(sourcePath, { failOn: "error" });
  if (autoRotate) image = image.rotate(); // match face-detection orientation so relative face boxes align
  const result = await image
    .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 86 })
    .toFile(outPath);
  return {
    kind: "preview",
    page: 0,
    fileName: "preview_2048.webp",
    localPath: outPath,
    width: result.width,
    height: result.height,
  };
}

async function processImage(
  sourcePath: string,
  mimeType: string,
  workDir: string,
): Promise<{ outputs: DerivativeOutput[]; exif: ExifMetadata | null }> {
  const readable = await readableImagePath(sourcePath, mimeType, workDir);
  const autoRotate = !isHeifMime(mimeType);
  const meta = await sharp(readable, { failOn: "error" }).metadata();
  // Read EXIF from the already-opened metadata first; if HEIC conversion
  // stripped EXIF, fall back to reading the original file header.
  const exif =
    (meta.exif && meta.exif.length > 0 ? parseExifBuffer(meta.exif) : null) ??
    (readable !== sourcePath ? await extractImageExif(sourcePath) : null);
  const outputs: DerivativeOutput[] = [
    await makeThumb(readable, path.join(workDir, "thumb_512.webp"), autoRotate),
  ];
  if (needsImagePreview(mimeType, meta.width, meta.height)) {
    outputs.push(await makePreview(readable, path.join(workDir, "preview_2048.webp"), autoRotate));
  }
  return { outputs, exif };
}

/**
 * ffmpeg probes its input, so given the choice it would treat an uploaded
 * playlist as HLS and go after whatever the playlist names. Naming the demuxer
 * from the stored type and allowing only the file protocol leaves it reading
 * exactly one local file, however the bytes present themselves.
 */
const VIDEO_DEMUXERS: Record<string, string> = {
  "video/mp4": "mov",
  "video/quicktime": "mov",
  "video/webm": "matroska",
};

async function processVideo(
  sourcePath: string,
  mimeType: string,
  workDir: string,
): Promise<DerivativeOutput[]> {
  const demuxer = VIDEO_DEMUXERS[mimeType];
  if (!demuxer) throw new Error(`No video demuxer for ${mimeType}`);
  const framePath = path.join(workDir, "frame.png");
  const input = ["-nostdin", "-y", "-protocol_whitelist", "file", "-f", demuxer];
  // Grab a frame ~1s in (falls back to the first frame on very short clips).
  await execFileAsync(
    "ffmpeg",
    [...input, "-ss", "1", "-i", sourcePath, "-frames:v", "1", framePath],
    EXEC_LIMITS,
  ).catch(async (seekError: Error) => {
    // Report both attempts: when the retry fails for the same underlying reason,
    // its message alone is usually the less informative of the two.
    await execFileAsync(
      "ffmpeg",
      [...input, "-i", sourcePath, "-frames:v", "1", framePath],
      EXEC_LIMITS,
    ).catch((firstFrameError: Error) => {
      throw new Error(
        `ffmpeg could not extract a frame (seek: ${seekError.message}; first frame: ${firstFrameError.message})`,
        { cause: firstFrameError },
      );
    });
  });

  const videoThumbPath = path.join(workDir, "video_thumb.webp");
  const full = await sharp(framePath).webp({ quality: 80 }).toFile(videoThumbPath);
  const thumb = await makeThumb(framePath, path.join(workDir, "thumb_512.webp"));
  return [
    {
      kind: "video_thumb",
      page: 0,
      fileName: "video_thumb.webp",
      localPath: videoThumbPath,
      width: full.width,
      height: full.height,
    },
    thumb,
  ];
}

async function processPdf(
  sourcePath: string,
  workDir: string,
  job: Job<MediaProcessJob>,
): Promise<DerivativeOutput[]> {
  // pdftoppm writes page-NNN.png files; -r 110 keeps previews readable but light.
  await execFileAsync(
    "pdftoppm",
    [
      "-png",
      "-r",
      "110",
      "-l",
      String(MAX_PDF_PREVIEW_PAGES),
      sourcePath,
      path.join(workDir, "page"),
    ],
    EXEC_LIMITS,
  );
  const pageFiles = (await readdir(workDir)).filter((name) => /^page-\d+\.png$/.test(name)).sort();
  if (pageFiles.length === 0) throw new Error("PDF produced no page previews");

  const outputs: DerivativeOutput[] = [];
  for (const [index, name] of pageFiles.entries()) {
    const page = index + 1;
    const fileName = `pdf_page_${String(page).padStart(3, "0")}.webp`;
    const outPath = path.join(workDir, fileName);
    const result = await sharp(path.join(workDir, name)).webp({ quality: 78 }).toFile(outPath);
    outputs.push({
      kind: "pdf_page",
      page,
      fileName,
      localPath: outPath,
      width: result.width,
      height: result.height,
    });
    await job.updateProgress(Math.round((page / pageFiles.length) * 90));
  }
  outputs.push(
    await makeThumb(path.join(workDir, pageFiles[0]!), path.join(workDir, "thumb_512.webp")),
  );
  return outputs;
}

async function setStatus(mediaId: string, status: ProcessingStatus, error?: string): Promise<void> {
  await getDb()
    .update(mediaItems)
    .set({
      processingStatus: status,
      metadata: mergeMediaMetadata("processing", {
        error: error ?? null,
        updatedAt: new Date().toISOString(),
      }),
      updatedAt: new Date(),
    })
    .where(eq(mediaItems.id, mediaId));
}

async function processMedia(
  job: Job<MediaProcessJob>,
  logger: pino.Logger,
  ocrQueue: Queue<OcrJob>,
  facesQueue: Queue<FaceDetectJob>,
): Promise<void> {
  const { mediaId, treeId } = job.data;
  const db = getDb();
  const rows = await db.select().from(mediaItems).where(eq(mediaItems.id, mediaId)).limit(1);
  const media = rows[0];
  if (!media || media.treeId !== treeId || media.deletedAt || !media.storageKey) {
    logger.warn({ mediaId }, "media missing or deleted — skipping");
    return;
  }

  await setStatus(mediaId, "processing");
  const driver = storageDriverFor(media.storageDriver === "s3" ? "s3" : "local");
  const workDir = await mkdtemp(path.join(os.tmpdir(), "familyarchive-"));

  try {
    // Bring the original local for the external tools.
    const sourcePath = path.join(workDir, "original");
    const object = await driver.getStream(media.storageKey);
    await pipeline(object.stream, createWriteStream(sourcePath));

    // Chosen from the MIME type, not the media type: the media type is a label
    // people can change (a PDF filed as a document is still a PDF).
    let outputs: DerivativeOutput[] = [];
    let exif: ExifMetadata | null = null;
    if (media.mimeType.startsWith("image/")) {
      const processed = await processImage(sourcePath, media.mimeType, workDir);
      outputs = processed.outputs;
      exif = processed.exif;
    } else if (media.mimeType.startsWith("video/")) {
      outputs = await processVideo(sourcePath, media.mimeType, workDir);
    } else if (media.mimeType === "application/pdf") {
      outputs = await processPdf(sourcePath, workDir, job);
    } // audio: no derivatives

    try {
      for (const output of outputs) {
        const key = derivativeKey(treeId, mediaId, output.fileName);
        await driver.putStream(key, createReadStream(output.localPath), { overwrite: true });
        const size = (await stat(output.localPath)).size;
        await db
          .insert(mediaDerivatives)
          .values({
            mediaId,
            kind: output.kind,
            page: output.page,
            storageDriver: media.storageDriver,
            storageKey: key,
            mimeType: "image/webp",
            fileSize: size,
            width: output.width,
            height: output.height,
          })
          .onConflictDoUpdate({
            target: [mediaDerivatives.mediaId, mediaDerivatives.kind, mediaDerivatives.page],
            set: {
              storageDriver: media.storageDriver,
              storageKey: key,
              fileSize: size,
              width: output.width,
              height: output.height,
              createdAt: new Date(),
            },
          });
      }
    } catch (error) {
      // The item was permanently removed while this job ran. The file just stored has
      // no row to belong to, so nothing would ever find it or count it.
      if (!isForeignKeyViolation(error)) throw error;
      await driver.deletePrefix(mediaPrefix(treeId, mediaId));
      logger.info({ mediaId }, "media removed during processing, stored files cleaned up");
      return;
    }

    if (exif) {
      await db
        .update(mediaItems)
        .set({
          metadata: mergeMediaMetadata("exif", {
            capturedAt: exif.capturedAt,
            make: exif.make,
            model: exif.model,
          }),
          updatedAt: new Date(),
        })
        .where(eq(mediaItems.id, mediaId));
      // Prefill the capture date only when every date part is still blank so
      // manual edits (even saved while processing ran) are never overwritten.
      if (exif.date) {
        await db
          .update(mediaItems)
          .set({
            dateYear: exif.date.year,
            dateMonth: exif.date.month,
            dateDay: exif.date.day,
            dateApprox: false,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(mediaItems.id, mediaId),
              isNull(mediaItems.dateYear),
              isNull(mediaItems.dateMonth),
              isNull(mediaItems.dateDay),
            ),
          );
      }
    }

    await setStatus(mediaId, "processed");
    // Fold the new derivatives into the instance storage counter.
    await recomputeInstanceUsage();
    logger.info({ mediaId, derivatives: outputs.length }, "media processed");

    // Documents and PDFs continue into OCR.
    if (isOcrEligible(media.mediaType)) {
      await ocrQueue.add("ocr", { treeId, mediaId });
    }
    // Photos continue into face detection.
    if (isFaceDetectionEligible(media.mediaType, media.mimeType)) {
      await facesQueue.add("detect", { treeId, mediaId });
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export function startMediaWorker(connection: ConnectionOptions, logger: pino.Logger): Worker {
  const ocrQueue = new Queue<OcrJob>(OCR_QUEUE, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: 200,
      removeOnFail: 500,
    },
  });
  const facesQueue = new Queue<FaceDetectJob>(FACES_QUEUE, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: 200,
      removeOnFail: 500,
    },
  });
  const worker = new Worker<MediaProcessJob>(
    MEDIA_QUEUE,
    (job) => processMedia(job, logger, ocrQueue, facesQueue),
    { connection },
  );

  worker.on("failed", (job, error) => {
    logger.error({ jobId: job?.id, mediaId: job?.data.mediaId, err: error }, "media job failed");
    if (!job) return;
    const exhausted = job.attemptsMade >= (job.opts.attempts ?? 1);
    void setStatus(job.data.mediaId, exhausted ? "failed" : "retrying", error.message).catch(
      (statusError) => logger.error({ err: statusError }, "failed to record status"),
    );
  });

  return worker;
}
