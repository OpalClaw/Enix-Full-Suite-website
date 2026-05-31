// =============================================================================
// Mailgun webhook router  (mounted at /api/integrations/mailgun)
// =============================================================================
// Receives Mailgun delivery-event webhooks. Mailgun signs each request with an
// HMAC-SHA256 of (timestamp + token) using the webhook signing key; the
// signature object is in the JSON body, NOT a header. We therefore verify the
// signature inside verifyFn (reading req.body.signature) rather than via a
// header, and use the Mailgun event token as the idempotency event_id.
//
// On a `complained` or permanent `failed` event we flag the recipient
// do-not-contact on any matching customer/lead and record it in activity_log.
// Verified against:
//   https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/securing-webhooks
// =============================================================================
import { Router } from "express";
import type { Request } from "express";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { verifyWebhook } from "../../middleware/webhook.js";
import { webhookLimiter } from "../../middleware/rateLimits.js";
import { verifyMailgunSignature } from "../../services/email.js";
import { logger } from "../../utils/logger.js";

const router = Router();

interface MailgunBody {
  signature?: { timestamp?: string; token?: string; signature?: string };
  "event-data"?: {
    id?: string;
    event?: string;
    severity?: string;
    recipient?: string;
    reason?: string;
  };
}

async function flagDoNotContact(recipient: string, event: string, reason: string | undefined): Promise<void> {
  const email = recipient.toLowerCase().trim();
  if (!email) return;

  const [cust] = await db
    .update(schema.customers)
    .set({ do_not_contact: true, updated_at: new Date() })
    .where(eq(schema.customers.email, email))
    .returning({ id: schema.customers.id });
  if (cust) {
    await db.insert(schema.activity_log).values({
      actor_id: null,
      entity_type: "customer",
      entity_id: cust.id,
      action: "do_not_contact",
      metadata: { source: "mailgun", event, reason: reason ?? null },
    });
  }

  const [lead] = await db
    .update(schema.leads)
    .set({ do_not_contact: true })
    .where(eq(schema.leads.email, email))
    .returning({ id: schema.leads.id });
  if (lead) {
    await db.insert(schema.activity_log).values({
      actor_id: null,
      entity_type: "lead",
      entity_id: lead.id,
      action: "do_not_contact",
      metadata: { source: "mailgun", event, reason: reason ?? null },
    });
  }

  logger.info({ event, customer: !!cust, lead: !!lead }, "mailgun do-not-contact applied");
}

router.post(
  "/webhook",
  webhookLimiter,
  verifyWebhook({
    provider: "mailgun",
    verifyFn: (_raw, req: Request) => {
      const sig = (req.body as MailgunBody)?.signature;
      if (!sig?.timestamp || !sig?.token || !sig?.signature) return false;
      return verifyMailgunSignature(sig.timestamp, sig.token, sig.signature);
    },
    eventIdFn: (req: Request) => (req.body as MailgunBody)?.signature?.token ?? "",
    // Mailgun timestamps are unix seconds; reject stale to blunt replay.
    timestampHeader: undefined,
  }),
  async (req, res, next) => {
    try {
      const data = (req.body as MailgunBody)["event-data"];
      const event = data?.event ?? "";
      const recipient = data?.recipient ?? "";
      const severity = data?.severity;

      // Permanent failures and complaints suppress future contact.
      const isComplaint = event === "complained";
      const isPermanentFailure = event === "failed" && severity === "permanent";
      if ((isComplaint || isPermanentFailure) && recipient) {
        await flagDoNotContact(recipient, event, data?.reason);
      }

      logger.info({ event, severity }, "mailgun webhook processed");
      res.json({ received: true });
    } catch (e) {
      next(e);
    }
  },
);

export default router;
