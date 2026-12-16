/**
 * P1 unified job-dispatch seam. Today the durable queue is the existing
 * FileParseJob-backed runner; Artifact/Compute workers can register additional
 * executors later without teaching each API route its own queue semantics.
 */
import { enqueueFileParseJobs } from "@/lib/document-pipeline/job-runner";

export type DispatchableJob =
  | { kind: "document.parse"; userId: string; fileIds: readonly string[] };

export interface DispatchResult {
  accepted: number;
  kind: DispatchableJob["kind"];
}

export async function dispatchJob(job: DispatchableJob): Promise<DispatchResult> {
  switch (job.kind) {
    case "document.parse": {
      const unique = [...new Set(job.fileIds)];
      const accepted = await enqueueFileParseJobs(unique, job.userId);
      return { accepted, kind: job.kind };
    }
    default:
      throw new Error("未知任务类型");
  }
}
