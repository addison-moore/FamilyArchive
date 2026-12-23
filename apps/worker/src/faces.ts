import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import { getDb, mediaFaces, mediaItems, mergeMediaMetadata } from "@familyarchive/db";
import {
  FACES_QUEUE,
  isFaceDetectionEligible,
  type FaceDetectJob,
  type TextJobStatus,
} from "@familyarchive/shared";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import { and, eq, isNull } from "drizzle-orm";
import sharp from "sharp";
import type pino from "pino";

import { EXEC_LIMITS } from "./exec-limits";
import { filterFreshDetections } from "./face-boxes";
import { isHeifMime, readableImagePath } from "./image-input";
import { storageDriverFor } from "./storage";

const execFileAsync = promisify(execFile);
const SCRIPT_PATH = fileURLToPath(new URL("../scripts/detect_faces.py", import.meta.url));
const DETECTION_VERSION = "mediapipe-blazeface-1.2";

interface DetectedBox {
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number | null;
}

async function setFacesState(
  mediaId: string,
  state: { status: TextJobStatus; error?: string | null; count?: number },
): Promise<void> {
  await getDb()
    .update(mediaItems)
    .set({
      metadata: mergeMediaMetadata("faces", { ...state, updatedAt: new Date().toISOString() }),
      updatedAt: new Date(),
    })
    .where(eq(mediaItems.id, mediaId));
}

/**
 * Face detection job: normalize the image with sharp, run the
 * MediaPipe Python script, and replace unassigned auto-detected boxes.
 * Person-assigned and manual boxes always survive a re-run.
 */
async function detectFaces(job: Job<FaceDetectJob>, logger: pino.Logger): Promise<void> {
  const { mediaId, treeId } = job.data;
  const db = getDb();
  const rows = await db.select().from(mediaItems).where(eq(mediaItems.id, mediaId)).limit(1);
  const media = rows[0];
  if (!media || media.treeId !== treeId || media.deletedAt || !media.storageKey) {
    logger.warn({ mediaId }, "faces: media missing or deleted — skipping");
    return;
  }
  if (!isFaceDetectionEligible(media.mediaType, media.mimeType)) {
    logger.info({ mediaId, mediaType: media.mediaType }, "faces: not eligible");
    return;
  }

  await setFacesState(mediaId, { status: "running", error: null });
  const driver = storageDriverFor(media.storageDriver === "s3" ? "s3" : "local");
  const workDir = await mkdtemp(path.join(os.tmpdir(), "familyarchive-faces-"));

  try {
    const sourcePath = path.join(workDir, "original");
    const object = await driver.getStream(media.storageKey);
    await pipeline(object.stream, createWriteStream(sourcePath));

    // Normalized PNG input: oriented upright, bounded size; coordinates stay
    // valid for the displayed image because they are relative. Skip `.rotate()`
    // on libheif-converted HEIC/HEIF files whose pixels are already oriented.
    const detectPath = path.join(workDir, "detect.png");
    let detectImage = sharp(await readableImagePath(sourcePath, media.mimeType, workDir), {
      failOn: "error",
    });
    if (!isHeifMime(media.mimeType)) detectImage = detectImage.rotate();
    await detectImage
      .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
      .png()
      .toFile(detectPath);

    const { stdout } = await execFileAsync("python3", [SCRIPT_PATH, detectPath], EXEC_LIMITS);
    const boxes = JSON.parse(stdout) as DetectedBox[];

    await db.transaction(async (tx) => {
      await tx
        .delete(mediaFaces)
        .where(
          and(
            eq(mediaFaces.mediaId, mediaId),
            eq(mediaFaces.detectedBy, "mediapipe"),
            isNull(mediaFaces.personId),
          ),
        );
      const surviving = await tx
        .select({
          x: mediaFaces.x,
          y: mediaFaces.y,
          width: mediaFaces.width,
          height: mediaFaces.height,
        })
        .from(mediaFaces)
        .where(eq(mediaFaces.mediaId, mediaId));
      const fresh = filterFreshDetections(boxes, surviving);
      if (fresh.length > 0) {
        await tx.insert(mediaFaces).values(
          fresh.map((box) => ({
            mediaId,
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            confidence: box.confidence,
            detectedBy: "mediapipe",
            detectionVersion: DETECTION_VERSION,
          })),
        );
      }
    });

    await setFacesState(mediaId, { status: "done", error: null, count: boxes.length });
    logger.info({ mediaId, faces: boxes.length }, "face detection complete");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export function startFacesWorker(connection: ConnectionOptions, logger: pino.Logger): Worker {
  const worker = new Worker<FaceDetectJob>(FACES_QUEUE, (job) => detectFaces(job, logger), {
    connection,
  });
  worker.on("failed", (job, error) => {
    logger.error({ jobId: job?.id, err: error }, "faces job failed");
    if (!job) return;
    const exhausted = job.attemptsMade >= (job.opts.attempts ?? 1);
    void setFacesState(job.data.mediaId, {
      status: exhausted ? "failed" : "queued",
      error: error.message,
    }).catch(() => {});
  });
  return worker;
}
