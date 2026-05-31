// =============================================================================
// Airtable fire-and-forget sync helpers
// =============================================================================
// Thin wrappers used by jobs/estimates/materialOrders routes. Each runs the
// one-way Airtable mirror AFTER the DB write, persists the returned Airtable
// record id back onto the row's metadata jsonb (for update-vs-create), and
// NEVER throws into the request path — a sync failure is logged and swallowed.
// =============================================================================
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import * as airtable from "./airtable.js";
import { logger } from "./../utils/logger.js";

function mergedMetadata(
  current: Record<string, unknown> | null | undefined,
  recordId: string,
): Record<string, unknown> {
  return { ...(current ?? {}), airtable_record_id: recordId };
}

export function syncJobFireAndForget(job: airtable.JobLike): void {
  airtable
    .syncJob(job)
    .then((recordId) =>
      db
        .update(schema.jobs)
        .set({ metadata: mergedMetadata(job.metadata, recordId) })
        .where(eq(schema.jobs.id, job.id)),
    )
    .catch((e) => logger.warn({ err: (e as Error).message, id: job.id }, "airtable job sync failed"));
}

export function syncEstimateFireAndForget(est: airtable.EstimateLike): void {
  airtable
    .syncEstimate(est)
    .then((recordId) =>
      db
        .update(schema.estimates)
        .set({ metadata: mergedMetadata(est.metadata, recordId) })
        .where(eq(schema.estimates.id, est.id)),
    )
    .catch((e) =>
      logger.warn({ err: (e as Error).message, id: est.id }, "airtable estimate sync failed"),
    );
}
