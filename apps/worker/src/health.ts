import { unlink, writeFile } from "node:fs/promises";

import type { ConnectionOptions, Worker } from "bullmq";
import Redis from "ioredis";
import type pino from "pino";

export const WORKER_HEALTH_FILE = "/tmp/worker-healthy";
export const WORKER_HEALTH_INTERVAL_MS = 15_000;
export const WORKER_HEALTH_MAX_AGE_MS = 60_000;
const PING_TIMEOUT_MS = 5_000;

/** True when a heartbeat file mtime is fresh enough for the Docker healthcheck. */
export function isHealthTimestampFresh(
  mtimeMs: number,
  nowMs = Date.now(),
  maxAgeMs = WORKER_HEALTH_MAX_AGE_MS,
): boolean {
  return Number.isFinite(mtimeMs) && nowMs - mtimeMs < maxAgeMs;
}

async function pingWithTimeout(redis: Redis): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Valkey ping timed out")), PING_TIMEOUT_MS);
  });
  return Promise.race([redis.ping(), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Periodically verifies Valkey connectivity and active BullMQ workers, touching
 * `/tmp/worker-healthy` on success. Docker's healthcheck reads this file's
 * modification time so a wedged event loop or lost Valkey connection surfaces as
 * `unhealthy` automatically.
 */
export function startWorkerHealthHeartbeat(
  connection: ConnectionOptions,
  workers: Worker[],
  logger: pino.Logger,
): { stop: () => Promise<void> } {
  const redis = new Redis({
    ...connection,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: PING_TIMEOUT_MS,
    retryStrategy: (attempt) => Math.min(attempt * 1_000, 10_000),
  });
  redis.on("error", (error) => {
    logger.warn({ err: error }, "worker healthcheck Valkey error");
  });

  let stopped = false;
  let inFlight = false;

  const beat = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const allRunning = workers.every((w) => w.isRunning());
      if (!allRunning) return;
      const pong = await pingWithTimeout(redis);
      if (pong === "PONG" && !stopped) {
        await writeFile(WORKER_HEALTH_FILE, `${new Date().toISOString()}\n`);
      }
    } catch (error) {
      logger.warn({ err: error }, "worker healthcheck heartbeat failed");
    } finally {
      inFlight = false;
    }
  };

  redis.on("ready", () => {
    void beat();
  });
  const interval = setInterval(() => {
    void beat();
  }, WORKER_HEALTH_INTERVAL_MS);
  interval.unref();

  return {
    stop: async () => {
      stopped = true;
      clearInterval(interval);
      await unlink(WORKER_HEALTH_FILE).catch(() => {});
      redis.disconnect();
    },
  };
}
