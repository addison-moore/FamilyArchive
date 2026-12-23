"use server";

import { requireOwner } from "@familyarchive/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { isKnownQueueName, retryFailedJob, retryFailedQueueJobs } from "@/lib/system-status";

/** Retry all failed jobs in one queue (instance owner only). */
export async function retryFailedQueueJobsAction(formData: FormData): Promise<void> {
  await requireOwner();
  const queueName = String(formData.get("queueName") ?? "").trim();
  if (!isKnownQueueName(queueName)) {
    redirect("/admin/status?error=unknown_queue");
  }

  let count = 0;
  try {
    count = await retryFailedQueueJobs(queueName);
  } catch {
    redirect("/admin/status?error=retry_failed");
  }
  revalidatePath("/admin/status");
  redirect(`/admin/status?retried=${count}&queue=${encodeURIComponent(queueName)}`);
}

/** Retry a single failed job by ID (instance owner only). */
export async function retrySingleJobAction(formData: FormData): Promise<void> {
  await requireOwner();
  const queueName = String(formData.get("queueName") ?? "").trim();
  const jobId = String(formData.get("jobId") ?? "").trim();
  if (!isKnownQueueName(queueName) || !jobId) {
    redirect("/admin/status?error=unknown_job");
  }

  try {
    const ok = await retryFailedJob(queueName, jobId);
    revalidatePath("/admin/status");
    if (!ok) redirect("/admin/status?error=unknown_job");
  } catch {
    redirect("/admin/status?error=retry_failed");
  }
  redirect(`/admin/status?retried=1&queue=${encodeURIComponent(queueName)}`);
}
