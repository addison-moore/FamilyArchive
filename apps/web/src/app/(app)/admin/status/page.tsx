import { getSessionUser } from "@familyarchive/auth";
import { formatBytes } from "@familyarchive/shared";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { AppHeader, PageBody } from "@/components/app-header";
import { Card, FormError, subtleButtonClass } from "@/components/form";
import { Alert, Badge, PageHeader } from "@/components/ui";
import { formerActorLabel, listInstanceAuditEntries } from "@/lib/audit";
import { getSystemStatus } from "@/lib/system-status";

import { retryFailedQueueJobsAction, retrySingleJobAction } from "./actions";

const ERROR_MESSAGES = new Map([
  ["unknown_queue", "Unknown job queue."],
  ["unknown_job", "That failed job is no longer in the queue."],
  ["retry_failed", "Could not reach Valkey to retry jobs right now."],
]);

export default async function SystemStatusPage({
  searchParams,
}: {
  searchParams: Promise<{ retried?: string; queue?: string; error?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/login?callbackUrl=/admin/status");
  if (user.role !== "owner") notFound();

  const { retried, queue: retriedQueue, error } = await searchParams;
  const [status, instanceEvents] = await Promise.all([
    getSystemStatus(),
    listInstanceAuditEntries(20).catch(() => []),
  ]);
  const retriedCount = retried !== undefined ? Number(retried) : null;

  return (
    <>
      <AppHeader />
      <PageBody>
        <div className="mx-auto max-w-4xl space-y-6">
          <PageHeader
            title="System status"
            description="Live health of the database, job queue, background worker, and storage on this server."
            actions={
              <Link href="/admin/status" className={`${subtleButtonClass} no-underline`}>
                Refresh
              </Link>
            }
          />

          <FormError message={ERROR_MESSAGES.get(error ?? "")} />
          {retriedCount !== null && Number.isFinite(retriedCount) && (
            <Alert tone="success">
              Re-queued {retriedCount} {retriedCount === 1 ? "job" : "jobs"}
              {retriedQueue ? ` in ${retriedQueue}` : ""}.
            </Alert>
          )}

          {/* Core service health cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-archive-700">PostgreSQL</h2>
                <Badge tone={status.database.ok ? "success" : "danger"}>
                  {status.database.ok ? "Healthy" : "Unreachable"}
                </Badge>
              </div>
              <p className="mt-2 text-lg font-semibold">
                {status.database.ok ? `${status.database.latencyMs ?? 0} ms` : "Connection failed"}
              </p>
              {status.database.error && (
                <p className="mt-1 truncate text-xs text-danger" title={status.database.error}>
                  {status.database.error}
                </p>
              )}
            </Card>

            <Card>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-archive-700">Valkey</h2>
                <Badge tone={status.valkey.ok ? "success" : "danger"}>
                  {status.valkey.ok ? "Healthy" : "Unreachable"}
                </Badge>
              </div>
              <p className="mt-2 text-lg font-semibold">
                {status.valkey.ok ? `${status.valkey.latencyMs ?? 0} ms` : "Connection failed"}
              </p>
              {status.valkey.error && (
                <p className="mt-1 truncate text-xs text-danger" title={status.valkey.error}>
                  {status.valkey.error}
                </p>
              )}
            </Card>

            <Card>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-archive-700">Background worker</h2>
                <Badge
                  tone={
                    !status.valkey.ok
                      ? "neutral"
                      : status.queueSummary.workerActive
                        ? "success"
                        : "warn"
                  }
                >
                  {!status.valkey.ok
                    ? "Unknown"
                    : status.queueSummary.workerActive
                      ? "Connected"
                      : "No workers"}
                </Badge>
              </div>
              <p className="mt-2 text-lg font-semibold">
                {status.valkey.ok
                  ? `${status.queueSummary.connectedQueueCount} / ${status.queues.length} queues`
                  : "—"}
              </p>
              <p className="mt-1 text-xs text-archive-700">
                {status.queueSummary.totalActive} active · {status.queueSummary.totalWaiting}{" "}
                waiting
              </p>
            </Card>

            <Card>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-archive-700">Media storage</h2>
                <Badge
                  tone={
                    status.storage?.percent !== null &&
                    status.storage?.percent !== undefined &&
                    status.storage.percent >= 100
                      ? "danger"
                      : status.storage?.percent !== null &&
                          status.storage?.percent !== undefined &&
                          status.storage.percent >= 90
                        ? "warn"
                        : "neutral"
                  }
                >
                  {status.config.storageDriver === "s3" ? "S3" : "Local"}
                </Badge>
              </div>
              <p className="mt-2 text-lg font-semibold">
                {status.storage ? formatBytes(status.storage.usedBytes) : "—"}
              </p>
              <p className="mt-1 text-xs text-archive-700">
                {status.storage
                  ? status.storage.quotaBytes
                    ? `${status.storage.percent ?? 0}% of ${formatBytes(status.storage.quotaBytes)} · ${status.storage.mediaCount} files`
                    : `No quota · ${status.storage.mediaCount} files`
                  : "Unavailable"}
              </p>
            </Card>
          </div>

          {status.valkey.ok && !status.queueSummary.workerActive && (
            <Alert tone="warn">
              No background worker connections were detected in Valkey. Uploads, OCR, face
              detection, and exports will remain queued until the worker container is running.
            </Alert>
          )}

          {/* Job queues table */}
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Background queues</h2>
            {!status.valkey.ok ? (
              <Card>
                <p className="text-sm text-archive-700">
                  Queue metrics are unavailable while Valkey cannot be reached.
                </p>
              </Card>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-archive-100 bg-surface shadow-sm">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-archive-100 text-xs text-archive-700">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Queue</th>
                      <th className="px-3 py-2.5 text-right font-medium">Workers</th>
                      <th className="px-3 py-2.5 text-right font-medium">Active</th>
                      <th className="px-3 py-2.5 text-right font-medium">Waiting</th>
                      <th className="px-3 py-2.5 text-right font-medium">Delayed</th>
                      <th className="px-3 py-2.5 text-right font-medium">Failed</th>
                      <th className="px-3 py-2.5 text-right font-medium">Completed</th>
                      <th className="px-4 py-2.5 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-archive-100">
                    {status.queues.map((queue) => (
                      <tr key={queue.name}>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-archive-900">{queue.label}</div>
                          <div className="font-mono text-xs text-archive-700">{queue.name}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {queue.workers === null ? (
                            <span className="text-archive-700">—</span>
                          ) : queue.workers > 0 ? (
                            <Badge tone="success">{queue.workers}</Badge>
                          ) : (
                            <Badge tone="warn">0</Badge>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{queue.active}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{queue.waiting}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{queue.delayed}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {queue.failed > 0 ? (
                            <Badge tone="danger">{queue.failed}</Badge>
                          ) : (
                            <span className="text-archive-700">0</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right text-archive-700 tabular-nums">
                          {queue.completed}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {queue.failed > 0 ? (
                            <form action={retryFailedQueueJobsAction}>
                              <input type="hidden" name="queueName" value={queue.name} />
                              <button type="submit" className={subtleButtonClass}>
                                Retry failed
                              </button>
                            </form>
                          ) : (
                            <span className="text-xs text-archive-700">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Recent failed jobs */}
          {status.recentFailed.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">
                Recent failed jobs ({status.recentFailed.length})
              </h2>
              <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
                {status.recentFailed.map((job) => (
                  <li
                    key={`${job.queueName}:${job.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <Badge tone="danger">{job.queueLabel}</Badge>
                        <span className="font-mono text-xs text-archive-700">
                          {job.name} #{job.id}
                        </span>
                        <span className="text-xs text-archive-700">
                          · {job.attemptsMade} {job.attemptsMade === 1 ? "attempt" : "attempts"}
                        </span>
                        {job.timestamp > 0 && (
                          <span className="text-xs text-archive-700">
                            ·{" "}
                            {new Date(job.timestamp).toLocaleString("en-US", {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-danger [overflow-wrap:anywhere]">
                        {job.failedReason}
                      </p>
                    </div>
                    <form action={retrySingleJobAction}>
                      <input type="hidden" name="queueName" value={job.queueName} />
                      <input type="hidden" name="jobId" value={job.id} />
                      <button type="submit" className={subtleButtonClass}>
                        Retry
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Server configuration overview */}
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Server settings</h2>
            <Card>
              <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <dt className="font-medium">Outbound email (SMTP)</dt>
                  <dd className="text-archive-700">
                    {status.config.smtpConfigured ? "Configured" : "Not configured"}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">AI OCR cleanup</dt>
                  <dd className="text-archive-700">
                    {status.config.aiProvider ?? "Not configured"}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">OCR languages / page cap</dt>
                  <dd className="text-archive-700">
                    {status.config.ocrLanguages} ·{" "}
                    {status.config.ocrMaxPages === 0
                      ? "unlimited pages"
                      : `${status.config.ocrMaxPages} pages max`}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Upload limit</dt>
                  <dd className="text-archive-700">{status.config.maxUploadMb} MB per file</dd>
                </div>
                <div>
                  <dt className="font-medium">Audit log retention</dt>
                  <dd className="text-archive-700">
                    {status.config.auditRetentionDays === 0
                      ? "Keep forever"
                      : `${status.config.auditRetentionDays} days`}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Storage breakdown</dt>
                  <dd className="text-archive-700">
                    {status.storage
                      ? `${formatBytes(status.storage.originalBytes)} originals · ${formatBytes(status.storage.derivativeBytes)} previews`
                      : "Unavailable"}
                  </dd>
                </div>
              </dl>
            </Card>
          </section>

          {instanceEvents.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Recent instance events</h2>
              <div className="rounded-xl border border-archive-100 bg-surface shadow-sm">
                <table className="block w-full text-sm sm:table">
                  <thead className="hidden sm:table-header-group">
                    <tr className="border-b border-archive-100 text-left text-xs text-archive-700">
                      <th className="px-4 py-2.5 font-medium">When</th>
                      <th className="px-4 py-2.5 font-medium">Who</th>
                      <th className="px-4 py-2.5 font-medium">Action</th>
                      <th className="px-4 py-2.5 font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="block divide-y divide-archive-100 sm:table-row-group">
                    {instanceEvents.map((entry) => (
                      <tr
                        key={entry.log.id}
                        className="block space-y-1 px-4 py-3 sm:table-row sm:p-0"
                      >
                        <td className="block text-archive-700 sm:table-cell sm:px-4 sm:py-2.5 sm:whitespace-nowrap">
                          {entry.log.createdAt.toLocaleString("en-US", {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </td>
                        <td className="block sm:table-cell sm:px-4 sm:py-2.5 sm:whitespace-nowrap">
                          {entry.actorName ??
                            entry.actorEmail ??
                            formerActorLabel(entry.log.metadata) ??
                            "system"}
                        </td>
                        <td className="block sm:table-cell sm:px-4 sm:py-2.5 sm:whitespace-nowrap">
                          <code className="rounded bg-archive-100 px-1.5 py-0.5 text-xs">
                            {entry.log.action}
                          </code>
                        </td>
                        <td className="block sm:table-cell sm:px-4 sm:py-2.5">
                          {entry.log.summary}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      </PageBody>
    </>
  );
}
