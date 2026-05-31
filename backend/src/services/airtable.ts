// =============================================================================
// Airtable integration (one-way ops mirror — Enix is the source of truth)
// =============================================================================
// Pushes a read-only operational mirror of jobs, estimates, and material orders
// into Airtable for ops/dashboards. There is NO write-back into Enix: Airtable
// is downstream only. The Airtable record id is stored on the Enix row's
// `metadata.airtable_record_id` so subsequent syncs update rather than duplicate.
//
// Auth: personal access token (PAT) bearer. Verified against the Airtable Web
// API: https://airtable.com/developers/web/api/introduction
// =============================================================================
import { getAirtableConfig, type AirtableConfig } from "./settings.js";
import { ServiceUnavailable } from "../utils/errors.js";
import { logger } from "../utils/logger.js";

const API_BASE = "https://api.airtable.com/v0";

async function authed(
  cfg: AirtableConfig,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${cfg.api_key}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");
  return fetch(`${API_BASE}/${path}`, { ...init, headers });
}

async function requireConfig(): Promise<AirtableConfig> {
  const cfg = await getAirtableConfig();
  if (!cfg.enabled || !cfg.api_key || !cfg.base_id) {
    throw ServiceUnavailable("Airtable is not configured. Add a PAT in Settings → Integrations.");
  }
  return cfg;
}

export async function createRecord(
  tableId: string,
  fields: Record<string, unknown>,
): Promise<string> {
  const cfg = await requireConfig();
  const res = await authed(cfg, `${cfg.base_id}/${tableId}`, {
    method: "POST",
    body: JSON.stringify({ fields, typecast: true }),
  });
  if (!res.ok) {
    throw new Error(`Airtable createRecord failed (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as { id: string };
  return json.id;
}

export async function updateRecord(
  tableId: string,
  recordId: string,
  fields: Record<string, unknown>,
): Promise<string> {
  const cfg = await requireConfig();
  const res = await authed(cfg, `${cfg.base_id}/${tableId}/${recordId}`, {
    method: "PATCH",
    body: JSON.stringify({ fields, typecast: true }),
  });
  if (!res.ok) {
    throw new Error(`Airtable updateRecord failed (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as { id: string };
  return json.id;
}

export async function listRecords(
  tableId: string,
  maxRecords = 100,
): Promise<Array<{ id: string; fields: Record<string, unknown> }>> {
  const cfg = await requireConfig();
  const res = await authed(cfg, `${cfg.base_id}/${tableId}?maxRecords=${maxRecords}`);
  if (!res.ok) {
    throw new Error(`Airtable listRecords failed (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as { records: Array<{ id: string; fields: Record<string, unknown> }> };
  return json.records ?? [];
}

// ---- High-level upsert helpers (create-or-update via stored record id) ------

interface Syncable {
  metadata?: Record<string, unknown> | null;
}

function existingRecordId(row: Syncable): string | undefined {
  const id = row.metadata?.airtable_record_id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

async function upsert(
  tableId: string,
  row: Syncable,
  fields: Record<string, unknown>,
): Promise<string> {
  const existing = existingRecordId(row);
  return existing ? updateRecord(tableId, existing, fields) : createRecord(tableId, fields);
}

export interface JobLike extends Syncable {
  id: string;
  job_number: string;
  customer_name: string;
  status: string;
  contract_value?: string | number | null;
}

export async function syncJob(job: JobLike): Promise<string> {
  const cfg = await requireConfig();
  return upsert(cfg.jobs_table_id, job, {
    "Job Number": job.job_number,
    Customer: job.customer_name,
    Status: job.status,
    "Contract Value": job.contract_value != null ? Number(job.contract_value) : undefined,
    "Enix ID": job.id,
  });
}

export interface EstimateLike extends Syncable {
  id: string;
  estimate_number: string;
  status: string;
  total?: string | number | null;
  job_id?: string | null;
}

export async function syncEstimate(est: EstimateLike): Promise<string> {
  const cfg = await requireConfig();
  return upsert(cfg.estimates_table_id, est, {
    "Estimate Number": est.estimate_number,
    Status: est.status,
    Total: est.total != null ? Number(est.total) : undefined,
    "Job ID": est.job_id ?? undefined,
    "Enix ID": est.id,
  });
}

export interface MaterialOrderLike extends Syncable {
  id: string;
  job_id: string;
  abc_supply_order_id?: string | null;
  order_status: string;
}

export async function syncMaterialOrder(order: MaterialOrderLike): Promise<string> {
  const cfg = await requireConfig();
  return upsert(cfg.materials_table_id, order, {
    "Job ID": order.job_id,
    "ABC Order ID": order.abc_supply_order_id ?? undefined,
    Status: order.order_status,
    "Enix ID": order.id,
  });
}

export async function ping(): Promise<{ ok: boolean; error?: string }> {
  try {
    const cfg = await getAirtableConfig();
    if (!cfg.enabled || !cfg.base_id || !cfg.jobs_table_id) {
      return { ok: false, error: "not configured" };
    }
    await listRecords(cfg.jobs_table_id, 1);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
