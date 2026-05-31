// =============================================================================
// Documenso integration service (self-hostable e-signature, AGPL server)
// =============================================================================
// Integrated over Documenso's public REST API v2 — NO AGPL code is vendored, so
// this adds no copyleft dependency to Enix. Verified against the official docs:
//   https://docs.documenso.com/developers/public-api  (v2, 2025)
//
// Key facts baked in (do not "fix" without re-checking the docs):
//   - Base URL: https://app.documenso.com/api/v2 (self-hosted: instance URL).
//   - Auth header: `Authorization: <api_token>` — the RAW token (api_...),
//     with NO "Bearer " prefix.
//   - Create + recipients + fields in ONE call: POST /envelope/create
//     (multipart/form-data: `payload` JSON part + `files` PDF part).
//   - Field positions are PERCENTAGES (0-100) of the page, not absolute points.
//   - Send: POST /envelope/{id}/distribute (DRAFT -> PENDING).
//   - Status: GET /envelope/{id}.
//   - Webhooks are verified by a shared secret echoed in the
//     `X-Documenso-Secret` header (constant-time compare) — Documenso does
//     NOT HMAC-sign the body.
//
// Every outbound call has an AbortSignal timeout so a Documenso outage can
// never hang an Enix request or crash the process.
// =============================================================================

import { timingSafeEqual } from "node:crypto";
import { logger } from "../utils/logger.js";
import { getDocumensoConfig } from "./settings.js";
import { BadRequest, ServiceUnavailable } from "../utils/errors.js";

const NORMAL_TIMEOUT_MS = 10_000;
const PING_TIMEOUT_MS = 5_000;

function authHeaders(apiKey: string): Record<string, string> {
  // Documenso expects the raw token in Authorization (no "Bearer " prefix).
  return { Authorization: apiKey };
}

async function requireConfig() {
  const cfg = await getDocumensoConfig();
  if (!cfg.enabled || !cfg.api_key) {
    throw ServiceUnavailable(
      "Documenso is not configured. Set api_key and enable the integration in Settings.",
    );
  }
  return cfg;
}

function withTimeout(ms: number): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, cancel: () => clearTimeout(t) };
}

// ---------------------------------------------------------------------------
// Field placement
// ---------------------------------------------------------------------------
// The contract PDF is a 612x792 (US Letter) page. The visible
// "Customer signature: ____ / Date: ____" lines are drawn by contracts.ts at
// known y-offsets; these percentage coordinates line the Documenso SIGNATURE
// and DATE fields up with those lines. Signer 0 = customer, signer 1 = business.
interface FieldSpec {
  type: "SIGNATURE" | "DATE" | "NAME";
  page: number;
  positionX: number; // % from left
  positionY: number; // % from top
  width: number; // % of page width
  height: number; // % of page height
}

function fieldsForSigner(index: number): FieldSpec[] {
  // Customer block sits at PDF y≈160 (≈79% from top); business block ≈100 (≈87%).
  const yTopPct = index === 0 ? 78 : 87;
  return [
    { type: "SIGNATURE", page: 1, positionX: 33, positionY: yTopPct, width: 25, height: 4 },
    { type: "DATE", page: 1, positionX: 66, positionY: yTopPct, width: 20, height: 3 },
  ];
}

export interface SendEnvelopeArgs {
  documentBase64: string; // base64 PDF
  documentName: string;
  emailSubject: string;
  emailMessage?: string;
  signers: Array<{ email: string; name: string; clientUserId?: string; recipientId?: string }>;
  ccs?: Array<{ email: string; name: string }>;
  webhookUrl?: string;
}

/**
 * Create a Documenso envelope from a base64 PDF, attach recipients + signature/
 * date fields by coordinate, and distribute it for signing in one flow.
 * Returns the Documenso envelope id and its post-distribute status.
 *
 * Signature preserved from the previous e-sign service so callers are
 * unchanged apart from the import path.
 */
export async function sendEnvelope(
  args: SendEnvelopeArgs,
): Promise<{ envelopeId: string; status: string }> {
  if (!args.documentBase64) throw BadRequest("documentBase64 required");
  if (!args.signers?.length) throw BadRequest("at least one signer required");

  const cfg = await requireConfig();
  const base = cfg.api_base.replace(/\/+$/, "");

  const recipients = [
    ...args.signers.map((s, i) => ({
      email: s.email,
      name: s.name,
      role: "SIGNER" as const,
      fields: fieldsForSigner(i).map((f) => ({ identifier: 0, ...f })),
    })),
    ...(args.ccs ?? []).map((c) => ({
      email: c.email,
      name: c.name,
      role: "CC" as const,
      fields: [] as Array<Record<string, unknown>>,
    })),
  ];

  const payload = {
    type: "DOCUMENT",
    title: args.documentName,
    // Documenso uses the title/subject on the signing email; pass the subject
    // and message through the meta where supported.
    meta: {
      subject: args.emailSubject,
      message: args.emailMessage ?? "",
    },
    recipients,
  };

  // ---- 1. Create the envelope (multipart) ----
  const form = new FormData();
  form.append("payload", JSON.stringify(payload));
  const pdfBuffer = Buffer.from(args.documentBase64, "base64");
  form.append(
    "files",
    new Blob([pdfBuffer], { type: "application/pdf" }),
    args.documentName.endsWith(".pdf") ? args.documentName : `${args.documentName}.pdf`,
  );

  const createTimer = withTimeout(NORMAL_TIMEOUT_MS);
  let envelopeId: string;
  try {
    const res = await fetch(`${base}/envelope/create`, {
      method: "POST",
      headers: authHeaders(cfg.api_key),
      body: form,
      signal: createTimer.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw ServiceUnavailable(`Documenso create failed: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as { id?: string | number };
    if (json.id === undefined || json.id === null) {
      throw ServiceUnavailable("Documenso create returned no envelope id");
    }
    envelopeId = String(json.id);
  } finally {
    createTimer.cancel();
  }

  // ---- 2. Distribute (DRAFT -> PENDING) ----
  const distTimer = withTimeout(NORMAL_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/envelope/${encodeURIComponent(envelopeId)}/distribute`, {
      method: "POST",
      headers: { ...authHeaders(cfg.api_key), "Content-Type": "application/json" },
      signal: distTimer.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw ServiceUnavailable(`Documenso distribute failed: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
  } finally {
    distTimer.cancel();
  }

  logger.info({ envelopeId }, "documenso envelope created + distributed");
  return { envelopeId, status: "PENDING" };
}

export async function getEnvelopeStatus(envelopeId: string): Promise<{
  envelopeId: string;
  status: string;
  completedDateTime?: string;
}> {
  const cfg = await requireConfig();
  const base = cfg.api_base.replace(/\/+$/, "");
  const timer = withTimeout(NORMAL_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/envelope/${encodeURIComponent(envelopeId)}`, {
      method: "GET",
      headers: authHeaders(cfg.api_key),
      signal: timer.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw ServiceUnavailable(`Documenso status failed: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      id?: string | number;
      status?: string;
      completedAt?: string;
    };
    return {
      envelopeId: json.id !== undefined ? String(json.id) : envelopeId,
      status: json.status ?? "unknown",
      completedDateTime: json.completedAt,
    };
  } finally {
    timer.cancel();
  }
}

/**
 * Verify a Documenso webhook. Documenso echoes the configured secret verbatim
 * in the `X-Documenso-Secret` header (it does NOT HMAC-sign the body). We
 * constant-time compare it against the stored webhook_secret. The rawBody
 * argument is accepted for signature-parity with other providers but unused.
 */
export async function verifyWebhookHmac(
  _rawBody: Buffer,
  signature: string | undefined,
): Promise<boolean> {
  if (!signature) return false;
  const cfg = await getDocumensoConfig();
  if (!cfg.webhook_secret) return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(cfg.webhook_secret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function ping(): Promise<{ ok: boolean; error?: string }> {
  try {
    const cfg = await getDocumensoConfig();
    if (!cfg.enabled || !cfg.api_key) return { ok: false, error: "not configured" };
    const base = cfg.api_base.replace(/\/+$/, "");
    const timer = withTimeout(PING_TIMEOUT_MS);
    try {
      const res = await fetch(`${base}/envelope?perPage=1`, {
        method: "GET",
        headers: authHeaders(cfg.api_key),
        signal: timer.signal,
      });
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } finally {
      timer.cancel();
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
