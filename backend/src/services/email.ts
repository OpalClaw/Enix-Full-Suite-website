// =============================================================================
// Email transport — Mailgun REST (primary) with SMTP fallback
// =============================================================================
// Primary path is Mailgun's HTTP API. If Mailgun is not configured (no api_key)
// the service transparently falls back to the legacy nodemailer SMTP transport
// so existing deploys keep working. The exported SendEmailArgs interface and
// sendEmail()/ping() signatures are PRESERVED — callers (auth.ts, contracts,
// invites, notifications) are unchanged.
//
// NOTE (recorded per build prompt): Mailgun has no permanent free tier — the
// Flex trial is 100 emails/day for 30 days, after which a card is required.
// Operator chose Mailgun knowingly.
//
// Every outbound call uses an AbortSignal timeout so a Mailgun outage cannot
// hang an Enix request.
// =============================================================================

import nodemailer, { Transporter } from "nodemailer";
import { getSmtpConfig, getMailgunConfig } from "./settings.js";
import { ServiceUnavailable } from "../utils/errors.js";
import { logger } from "../utils/logger.js";

const SEND_TIMEOUT_MS = 10_000;
const PING_TIMEOUT_MS = 5_000;

export interface SendEmailArgs {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
  cc?: string[];
}

// ---------------------------------------------------------------------------
// SMTP fallback (legacy)
// ---------------------------------------------------------------------------
let cachedSmtp: { transporter: Transporter; fromAddress: string; fromName: string } | null = null;
let smtpCacheTime = 0;
const SMTP_CACHE_TTL_MS = 60_000;

async function getSmtpTransport(): Promise<{
  transporter: Transporter;
  fromAddress: string;
  fromName: string;
}> {
  if (cachedSmtp && Date.now() - smtpCacheTime < SMTP_CACHE_TTL_MS) return cachedSmtp;
  const cfg = await getSmtpConfig();
  if (!cfg.host || !cfg.user || !cfg.password || !cfg.from_address) {
    throw ServiceUnavailable("Email is not configured. Add Mailgun or SMTP credentials in Settings → Email.");
  }
  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.password },
  });
  cachedSmtp = { transporter, fromAddress: cfg.from_address, fromName: cfg.from_name };
  smtpCacheTime = Date.now();
  return cachedSmtp;
}

async function sendViaSmtp(args: SendEmailArgs): Promise<{ messageId: string }> {
  const { transporter, fromAddress, fromName } = await getSmtpTransport();
  const info = await transporter.sendMail({
    from: `"${fromName}" <${fromAddress}>`,
    to: args.to,
    subject: args.subject,
    html: args.html,
    text: args.text,
    replyTo: args.replyTo,
    cc: args.cc,
  });
  logger.info({ messageId: info.messageId, to: args.to }, "email sent (smtp fallback)");
  return { messageId: info.messageId };
}

// ---------------------------------------------------------------------------
// Mailgun REST (primary)
// ---------------------------------------------------------------------------
function withTimeout(ms: number): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, cancel: () => clearTimeout(t) };
}

function basicAuth(apiKey: string): string {
  return "Basic " + Buffer.from(`api:${apiKey}`).toString("base64");
}

async function sendViaMailgun(
  args: SendEmailArgs,
  cfg: Awaited<ReturnType<typeof getMailgunConfig>>,
): Promise<{ messageId: string }> {
  const base = cfg.base_url.replace(/\/+$/, "");
  const url = `${base}/v3/${encodeURIComponent(cfg.domain)}/messages`;

  const form = new URLSearchParams();
  form.set("from", `${cfg.from_name} <${cfg.from_address}>`);
  form.set("to", args.to);
  form.set("subject", args.subject);
  if (args.html) form.set("html", args.html);
  if (args.text) form.set("text", args.text);
  if (args.replyTo) form.set("h:Reply-To", args.replyTo);
  for (const cc of args.cc ?? []) form.append("cc", cc);

  const timer = withTimeout(SEND_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: basicAuth(cfg.api_key),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: timer.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw ServiceUnavailable(`Mailgun send failed: HTTP ${res.status} ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as { id?: string; message?: string };
    const messageId = (json.id ?? "").replace(/^<|>$/g, "");
    logger.info({ messageId, to: args.to }, "email sent (mailgun)");
    return { messageId };
  } finally {
    timer.cancel();
  }
}

// ---------------------------------------------------------------------------
// Public API (preserved signatures)
// ---------------------------------------------------------------------------
export async function sendEmail(args: SendEmailArgs): Promise<{ messageId: string }> {
  const mg = await getMailgunConfig();
  if (mg.enabled && mg.api_key && mg.domain && mg.from_address) {
    return sendViaMailgun(args, mg);
  }
  logger.warn("mailgun not configured; using deprecated SMTP fallback");
  return sendViaSmtp(args);
}

export async function ping(): Promise<{ ok: boolean; error?: string }> {
  const mg = await getMailgunConfig();
  if (mg.enabled && mg.api_key && mg.domain) {
    const base = mg.base_url.replace(/\/+$/, "");
    const timer = withTimeout(PING_TIMEOUT_MS);
    try {
      const res = await fetch(`${base}/v3/domains/${encodeURIComponent(mg.domain)}`, {
        method: "GET",
        headers: { Authorization: basicAuth(mg.api_key) },
        signal: timer.signal,
      });
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    } finally {
      timer.cancel();
    }
  }
  // Fall back to verifying SMTP if that's the active transport.
  try {
    const { transporter } = await getSmtpTransport();
    await transporter.verify();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Verify a Mailgun webhook signature: HMAC-SHA256 of (timestamp + token) using
 * the webhook signing key, constant-time compared against the provided
 * signature. Exposed for the Mailgun webhook route.
 */
export async function verifyMailgunSignature(
  timestamp: string,
  token: string,
  signature: string,
): Promise<boolean> {
  const cfg = await getMailgunConfig();
  const key = cfg.webhook_secret;
  if (!key || !timestamp || !token || !signature) return false;
  const { createHmac, timingSafeEqual } = await import("node:crypto");
  const expected = createHmac("sha256", key).update(timestamp + token).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
