import { getEnv, smtpConfigured } from "@familyarchive/config";
import { getDb } from "@familyarchive/db";
import {
  AI_QUEUE,
  EMAIL_QUEUE,
  EXPORT_QUEUE,
  FACES_QUEUE,
  MEDIA_QUEUE,
  OCR_QUEUE,
  TREE_CLEANUP_QUEUE,
} from "@familyarchive/shared";
import { sql } from "drizzle-orm";

import { aiConfigured, getSharedQueue } from "@/lib/jobs";
import { quotaState, type QuotaState } from "@/lib/quota";

export interface QueueDefinition {
  name: string;
  label: string;
  category: "core" | "maintenance";
}

export const STATUS_QUEUES: readonly QueueDefinition[] = [
  { name: MEDIA_QUEUE, label: "Media processing", category: "core" },
  { name: OCR_QUEUE, label: "Document OCR", category: "core" },
  { name: AI_QUEUE, label: "AI OCR cleanup", category: "core" },
  { name: FACES_QUEUE, label: "Face detection", category: "core" },
  { name: EXPORT_QUEUE, label: "Archive exports", category: "core" },
  { name: EMAIL_QUEUE, label: "Outbound email", category: "core" },
  { name: TREE_CLEANUP_QUEUE, label: "Archive storage cleanup", category: "maintenance" },
  { name: "audit-cleanup", label: "Audit log retention", category: "maintenance" },
  { name: "export-cleanup", label: "Expired export cleanup", category: "maintenance" },
  { name: "usage-reconcile", label: "Storage reconciliation", category: "maintenance" },
] as const;

const KNOWN_QUEUE_NAMES = new Set(STATUS_QUEUES.map((q) => q.name));

export function isKnownQueueName(name: string): boolean {
  return KNOWN_QUEUE_NAMES.has(name);
}

export function truncateErrorReason(reason: string | undefined, maxLen = 200): string {
  const cleaned = (reason ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Unknown error";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export interface FailedJobEntry {
  queueName: string;
  queueLabel: string;
  id: string;
  name: string;
  attemptsMade: number;
  failedReason: string;
  timestamp: number;
}

export interface QueueStatus {
  name: string;
  label: string;
  category: "core" | "maintenance";
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
  /** Connected BullMQ worker clients for this queue, or null if unsupported/unavailable. */
  workers: number | null;
  recentFailed: FailedJobEntry[];
}

export interface QueueHealthSummary {
  totalWaiting: number;
  totalActive: number;
  totalDelayed: number;
  totalFailed: number;
  connectedQueueCount: number;
  workerActive: boolean;
}

export function summarizeQueueHealth(queues: readonly QueueStatus[]): QueueHealthSummary {
  let totalWaiting = 0;
  let totalActive = 0;
  let totalDelayed = 0;
  let totalFailed = 0;
  let connectedQueueCount = 0;
  for (const queue of queues) {
    totalWaiting += queue.waiting;
    totalActive += queue.active;
    totalDelayed += queue.delayed;
    totalFailed += queue.failed;
    if ((queue.workers ?? 0) > 0) connectedQueueCount++;
  }
  return {
    totalWaiting,
    totalActive,
    totalDelayed,
    totalFailed,
    connectedQueueCount,
    workerActive: connectedQueueCount > 0,
  };
}

export interface DependencyCheck {
  ok: boolean;
  latencyMs: number | null;
  error: string | null;
}

export interface SystemStatusSnapshot {
  checkedAt: Date;
  database: DependencyCheck;
  valkey: DependencyCheck;
  queues: QueueStatus[];
  queueSummary: QueueHealthSummary;
  recentFailed: FailedJobEntry[];
  storage: QuotaState | null;
  config: {
    storageDriver: "local" | "s3";
    smtpConfigured: boolean;
    aiProvider: string | null;
    ocrLanguages: string;
    ocrMaxPages: number;
    auditRetentionDays: number;
    maxUploadMb: number;
  };
}

const STATUS_TIMEOUT_MS = 4_000;

async function withinTimeout<T>(pending: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${label}`)),
      STATUS_TIMEOUT_MS,
    );
  });
  return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
}

async function checkDatabase(): Promise<DependencyCheck> {
  const start = Date.now();
  try {
    await withinTimeout(getDb().execute(sql`select 1`), "PostgreSQL");
    return { ok: true, latencyMs: Date.now() - start, error: null };
  } catch (error) {
    return {
      ok: false,
      latencyMs: null,
      error: truncateErrorReason(error instanceof Error ? error.message : String(error)),
    };
  }
}

async function checkValkey(): Promise<DependencyCheck> {
  const start = Date.now();
  try {
    const queue = getSharedQueue(MEDIA_QUEUE);
    await withinTimeout(queue.waitUntilReady(), "Valkey");
    await withinTimeout(queue.getJobCounts("waiting"), "Valkey");
    return { ok: true, latencyMs: Date.now() - start, error: null };
  } catch (error) {
    return {
      ok: false,
      latencyMs: null,
      error: truncateErrorReason(error instanceof Error ? error.message : String(error)),
    };
  }
}

async function inspectQueue(def: QueueDefinition): Promise<QueueStatus> {
  const queue = getSharedQueue(def.name);
  const [counts, workers, failedJobs] = await Promise.all([
    withinTimeout(
      queue.getJobCounts("waiting", "active", "delayed", "failed", "completed"),
      `queue ${def.name}`,
    ),
    withinTimeout(queue.getWorkersCount(), `workers for ${def.name}`).catch(() => null),
    withinTimeout(queue.getFailed(0, 9), `failed jobs for ${def.name}`).catch(() => []),
  ]);

  const recentFailed: FailedJobEntry[] = failedJobs
    .filter((job): job is NonNullable<typeof job> => Boolean(job?.id))
    .map((job) => ({
      queueName: def.name,
      queueLabel: def.label,
      id: String(job.id),
      name: job.name || def.name,
      attemptsMade: job.attemptsMade ?? 0,
      failedReason: truncateErrorReason(job.failedReason),
      timestamp: job.finishedOn ?? job.timestamp ?? 0,
    }));

  return {
    name: def.name,
    label: def.label,
    category: def.category,
    waiting: counts.waiting ?? 0,
    active: counts.active ?? 0,
    delayed: counts.delayed ?? 0,
    failed: counts.failed ?? 0,
    completed: counts.completed ?? 0,
    workers,
    recentFailed,
  };
}

/** Snapshot of database, Valkey, worker connections, BullMQ queues, and storage for Owner status. */
export async function getSystemStatus(): Promise<SystemStatusSnapshot> {
  const env = getEnv();
  const [database, valkey] = await Promise.all([checkDatabase(), checkValkey()]);

  const [storage, queues] = await Promise.all([
    database.ok ? quotaState().catch(() => null) : Promise.resolve(null),
    valkey.ok
      ? Promise.all(
          STATUS_QUEUES.map((def) =>
            inspectQueue(def).catch((): QueueStatus => ({
              name: def.name,
              label: def.label,
              category: def.category,
              waiting: 0,
              active: 0,
              delayed: 0,
              failed: 0,
              completed: 0,
              workers: null,
              recentFailed: [],
            })),
          ),
        )
      : Promise.resolve([]),
  ]);

  const queueSummary = summarizeQueueHealth(queues);
  const recentFailed = queues
    .flatMap((q) => q.recentFailed)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 20);

  return {
    checkedAt: new Date(),
    database,
    valkey,
    queues,
    queueSummary,
    recentFailed,
    storage,
    config: {
      storageDriver: env.MEDIA_STORAGE_DRIVER,
      smtpConfigured: smtpConfigured(),
      aiProvider: aiConfigured() ? (env.AI_PROVIDER ?? null) : null,
      ocrLanguages: env.OCR_LANGUAGES,
      ocrMaxPages: env.OCR_MAX_PAGES,
      auditRetentionDays: env.AUDIT_RETENTION_DAYS,
      maxUploadMb: env.MEDIA_MAX_UPLOAD_MB,
    },
  };
}

/** Re-queue up to 100 failed jobs in one queue. Returns how many jobs were retried. */
export async function retryFailedQueueJobs(queueName: string): Promise<number> {
  if (!isKnownQueueName(queueName)) return 0;
  const queue = getSharedQueue(queueName);
  const failed = await withinTimeout(queue.getFailed(0, 99), `failed jobs for ${queueName}`);
  let retried = 0;
  for (const job of failed) {
    if (!job) continue;
    try {
      await withinTimeout(job.retry(), `retry ${queueName}`);
      retried++;
    } catch {
      // Job may already have been retried or removed concurrently.
    }
  }
  return retried;
}

/** Re-queue a single failed job by ID. Returns true when the job was retried. */
export async function retryFailedJob(queueName: string, jobId: string): Promise<boolean> {
  if (!isKnownQueueName(queueName) || !jobId) return false;
  const queue = getSharedQueue(queueName);
  const job = await withinTimeout(queue.getJob(jobId), `job ${jobId}`);
  if (!job) return false;
  await withinTimeout(job.retry(), `retry ${jobId}`);
  return true;
}
