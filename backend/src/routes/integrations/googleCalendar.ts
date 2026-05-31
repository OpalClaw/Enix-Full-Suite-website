// =============================================================================
// Google Calendar push-notification webhook  (mounted at
// /api/integrations/google-calendar)
// =============================================================================
// Google Calendar push notifications (https://developers.google.com/calendar/
// api/guides/push) are NOT HMAC-signed. Instead, the channel is created with a
// caller-chosen `token`, which Google echoes back in the `X-Goog-Channel-Token`
// header on every notification. We verify that token (constant-time) against
// the configured webhook_token — this is the documented mechanism, so we do
// NOT use the generic HMAC webhook helper here.
//
// Notifications carry no body (just headers). On a "sync"/"exists" state we
// reconcile recently-updated events back to our appointment rows via the
// extendedProperties.private.enix_appointment_id mapping.
// =============================================================================
import { Router } from "express";
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import { webhookLimiter } from "../../middleware/rateLimits.js";
import { getGoogleCalendarConfig } from "../../services/settings.js";
import * as gcal from "../../services/googleCalendar.js";
import { logger } from "../../utils/logger.js";

const router = Router();

function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

router.post("/", webhookLimiter, async (req, res, next) => {
  try {
    const cfg = await getGoogleCalendarConfig();
    // If a webhook_token is configured, it MUST match. If none is configured,
    // the integration is not set up for push — reject to avoid open ingestion.
    const presented = req.header("x-goog-channel-token") ?? "";
    if (!cfg.webhook_token || !constantTimeEqual(presented, cfg.webhook_token)) {
      logger.warn("google calendar webhook token mismatch");
      return res.status(401).json({ error: "unauthorized" });
    }

    const state = req.header("x-goog-resource-state") ?? "";
    // The initial "sync" message just confirms the channel; ack it.
    if (state === "sync") {
      return res.status(200).json({ received: true, sync: true });
    }

    // Reconcile events updated in the last 10 minutes back to appointments.
    const since = new Date(Date.now() - 10 * 60_000);
    let reconciled = 0;
    try {
      const events = await gcal.listUpdatedSince(since);
      for (const ev of events) {
        const apptId = ev.extendedProperties?.private?.enix_appointment_id;
        if (!apptId) continue;
        if (ev.status === "cancelled") {
          // Event deleted in Google → clear the link (do not delete the appt).
          await db
            .update(schema.appointments)
            .set({ google_event_id: null, updated_at: new Date() })
            .where(eq(schema.appointments.id, apptId));
          reconciled++;
          continue;
        }
        const start = ev.start?.dateTime ?? ev.start?.date;
        if (start) {
          await db
            .update(schema.appointments)
            .set({ scheduled_at: new Date(start), updated_at: new Date() })
            .where(eq(schema.appointments.id, apptId));
          reconciled++;
        }
      }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, "google calendar reconcile failed");
    }

    res.status(200).json({ received: true, reconciled });
  } catch (e) {
    next(e);
  }
});

export default router;
