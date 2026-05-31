// =============================================================================
// Google Calendar integration (two-way appointment sync)
// =============================================================================
// Service-account JWT auth with domain-wide delegation. The service account
// impersonates the calendar owner (calendar_id) so events appear on the real
// business calendar. Every event we create carries
// extendedProperties.private = { enix_appointment_id, enix_job_id } so the
// inbound webhook can map a Google event back to our appointment row.
//
// All write methods are best-effort from the caller's perspective: the route
// layer fires them after the DB write and never lets a calendar failure roll
// back the appointment (the appointment is the source of truth).
//
// Verified against:
//   https://developers.google.com/calendar/api/v3/reference/events
//   https://developers.google.com/calendar/api/guides/push
// =============================================================================
import { google, type calendar_v3 } from "googleapis";
import { getGoogleCalendarConfig } from "./settings.js";
import { ServiceUnavailable } from "../utils/errors.js";
import { logger } from "../utils/logger.js";

const SCOPES = ["https://www.googleapis.com/auth/calendar"];

let cached: { client: calendar_v3.Calendar; calendarId: string } | null = null;
let cacheKey = "";

async function getClient(): Promise<{ client: calendar_v3.Calendar; calendarId: string }> {
  const cfg = await getGoogleCalendarConfig();
  if (!cfg.enabled || !cfg.service_account_email || !cfg.private_key || !cfg.calendar_id) {
    throw ServiceUnavailable(
      "Google Calendar is not configured. Add a service account in Settings → Integrations.",
    );
  }
  const key = `${cfg.service_account_email}:${cfg.calendar_id}`;
  if (cached && cacheKey === key) return cached;

  // Private keys are commonly stored with literal "\n" — normalize to real newlines.
  const privateKey = cfg.private_key.replace(/\\n/g, "\n");
  const auth = new google.auth.JWT({
    email: cfg.service_account_email,
    key: privateKey,
    scopes: SCOPES,
    // Domain-wide delegation: impersonate the calendar owner.
    subject: cfg.calendar_id.includes("@") ? cfg.calendar_id : undefined,
  });
  const client = google.calendar({ version: "v3", auth });
  cached = { client, calendarId: cfg.calendar_id };
  cacheKey = key;
  return cached;
}

export interface AppointmentEventInput {
  appointmentId: string;
  jobId?: string | null;
  title: string;
  description?: string;
  location?: string;
  startsAt: Date;
  durationMinutes: number;
}

function toEvent(input: AppointmentEventInput): calendar_v3.Schema$Event {
  const end = new Date(input.startsAt.getTime() + input.durationMinutes * 60_000);
  return {
    summary: input.title,
    description: input.description,
    location: input.location,
    start: { dateTime: input.startsAt.toISOString() },
    end: { dateTime: end.toISOString() },
    extendedProperties: {
      private: {
        enix_appointment_id: input.appointmentId,
        ...(input.jobId ? { enix_job_id: input.jobId } : {}),
      },
    },
  };
}

export async function createEvent(input: AppointmentEventInput): Promise<string | null> {
  const { client, calendarId } = await getClient();
  const res = await client.events.insert({
    calendarId,
    requestBody: toEvent(input),
  });
  const id = res.data.id ?? null;
  logger.info({ appointmentId: input.appointmentId, eventId: id }, "google calendar event created");
  return id;
}

export async function updateEvent(
  eventId: string,
  input: AppointmentEventInput,
): Promise<void> {
  const { client, calendarId } = await getClient();
  await client.events.update({ calendarId, eventId, requestBody: toEvent(input) });
  logger.info({ appointmentId: input.appointmentId, eventId }, "google calendar event updated");
}

export async function deleteEvent(eventId: string): Promise<void> {
  const { client, calendarId } = await getClient();
  try {
    await client.events.delete({ calendarId, eventId });
    logger.info({ eventId }, "google calendar event deleted");
  } catch (e) {
    // A 404/410 (already gone) is not an error for our purposes.
    const code = (e as { code?: number }).code;
    if (code === 404 || code === 410) return;
    throw e;
  }
}

/** Fetch a single event (used by the inbound webhook to reconcile state). */
export async function getEvent(eventId: string): Promise<calendar_v3.Schema$Event | null> {
  const { client, calendarId } = await getClient();
  try {
    const res = await client.events.get({ calendarId, eventId });
    return res.data;
  } catch (e) {
    const code = (e as { code?: number }).code;
    if (code === 404 || code === 410) return null;
    throw e;
  }
}

/** List recently-updated events (webhook reconciliation; bounded window). */
export async function listUpdatedSince(updatedMin: Date): Promise<calendar_v3.Schema$Event[]> {
  const { client, calendarId } = await getClient();
  const res = await client.events.list({
    calendarId,
    updatedMin: updatedMin.toISOString(),
    showDeleted: true,
    singleEvents: true,
    maxResults: 250,
  });
  return res.data.items ?? [];
}

export async function ping(): Promise<{ ok: boolean; error?: string }> {
  try {
    const cfg = await getGoogleCalendarConfig();
    if (!cfg.enabled) return { ok: false, error: "not configured" };
    const { client, calendarId } = await getClient();
    await client.events.list({ calendarId, maxResults: 1 });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
