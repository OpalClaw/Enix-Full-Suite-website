// =============================================================================
// Google Calendar webhook — token gate + sync ack
// =============================================================================
// Boundary: a push with the wrong (or missing) X-Goog-Channel-Token is rejected
// 401; the initial "sync" state with the right token is acked 200 without
// touching the calendar API.
// =============================================================================
import { beforeAll, describe, expect, it, vi } from "vitest";

const listUpdatedSpy = vi.fn(async () => []);
vi.mock("../../src/services/googleCalendar.js", () => ({
  listUpdatedSince: listUpdatedSpy,
  createEvent: vi.fn(async () => "evt-1"),
  updateEvent: vi.fn(async () => {}),
  deleteEvent: vi.fn(async () => {}),
  getEvent: vi.fn(async () => null),
  ping: vi.fn(async () => ({ ok: true })),
}));

// Force a known webhook token regardless of DB state.
vi.mock("../../src/services/settings.js", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    getGoogleCalendarConfig: vi.fn(async () => ({
      service_account_email: "sa@proj.iam.gserviceaccount.com",
      private_key: "k",
      calendar_id: "primary",
      webhook_token: "secret-token-123",
      enabled: true,
    })),
  };
});

let app: import("express").Express;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_ACCESS_SECRET ||= "test-access-secret-at-least-32-chars-long-xx";
  process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret-at-least-32-chars-long-x";
  process.env.CORS_ORIGINS ||= "https://app.example.com";
  ({ app } = await import("../../src/index.js"));
});

describe("POST /api/integrations/google-calendar — token gate", () => {
  it("rejects a missing token with 401", async () => {
    const request = (await import("supertest")).default;
    const res = await request(app).post("/api/integrations/google-calendar");
    expect(res.status).toBe(401);
    expect(listUpdatedSpy).not.toHaveBeenCalled();
  });

  it("rejects a wrong token with 401", async () => {
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post("/api/integrations/google-calendar")
      .set("X-Goog-Channel-Token", "wrong");
    expect(res.status).toBe(401);
    expect(listUpdatedSpy).not.toHaveBeenCalled();
  });

  it("acks the initial sync message without reconciling", async () => {
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post("/api/integrations/google-calendar")
      .set("X-Goog-Channel-Token", "secret-token-123")
      .set("X-Goog-Resource-State", "sync");
    expect(res.status).toBe(200);
    expect(res.body.sync).toBe(true);
    expect(listUpdatedSpy).not.toHaveBeenCalled();
  });

  it("reconciles on a non-sync notification with a valid token", async () => {
    listUpdatedSpy.mockClear();
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post("/api/integrations/google-calendar")
      .set("X-Goog-Channel-Token", "secret-token-123")
      .set("X-Goog-Resource-State", "exists");
    expect(res.status).toBe(200);
    expect(listUpdatedSpy).toHaveBeenCalledTimes(1);
  });
});
