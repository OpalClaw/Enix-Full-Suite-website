// =============================================================================
// Integration-health endpoint — aggregation, gating, fault tolerance
// =============================================================================
// Verifies:
//   • admin/manager required (401 anon, 403 wrong role)
//   • Promise.allSettled never lets one failing/slow ping break the response
//   • a rejecting ping is reported as down, not thrown
//   • the response carries one entry per registered integration
// =============================================================================

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Mock every integration service ping so no real upstream is contacted.
const okPing = () => Promise.resolve({ ok: true });
const downPing = () => Promise.resolve({ ok: false, error: "not configured" });
const throwPing = () => Promise.reject(new Error("boom"));

vi.mock("../../src/services/documenso.js", () => ({ ping: okPing }));
vi.mock("../../src/services/email.js", () => ({ ping: okPing }));
vi.mock("../../src/services/storage.js", () => ({ ping: downPing }));
vi.mock("../../src/services/googleCalendar.js", () => ({ ping: okPing }));
vi.mock("../../src/services/airtable.js", () => ({ ping: throwPing }));
vi.mock("../../src/services/eagleview.js", () => ({ ping: okPing }));
vi.mock("../../src/services/abcSupply.js", () => ({ ping: downPing }));
vi.mock("../../src/services/quickbooks.js", () => ({ ping: okPing }));
vi.mock("../../src/services/twilio.js", () => ({ ping: okPing }));

let app: import("express").Express;
let request: typeof import("supertest");
let signAccess: (claims: Record<string, unknown>) => string;

function bearer(role: string) {
  return `Bearer ${signAccess({
    sub: "00000000-0000-0000-0000-0000000000aa",
    email: "user@example.com",
    role,
    tenant_id: "11111111-1111-1111-1111-111111111111",
  })}`;
}

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_ACCESS_SECRET ||= "test-access-secret-at-least-32-chars-long-xx";
  process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret-at-least-32-chars-long-x";
  process.env.CORS_ORIGINS ||= "https://app.example.com";
  request = (await import("supertest")).default;
  ({ app } = await import("../../src/index.js"));
  ({ signAccess } = await import("../../src/auth/tokens.js"));
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe("GET /api/settings/status/integrations", () => {
  it("requires authentication", async () => {
    const res = await request(app).get("/api/settings/status/integrations");
    expect(res.status).toBe(401);
  });

  it("rejects non-admin/manager roles", async () => {
    const res = await request(app)
      .get("/api/settings/status/integrations")
      .set("Authorization", bearer("estimator"));
    expect(res.status).toBe(403);
  });

  it("aggregates every integration without throwing on a failing ping", async () => {
    const res = await request(app)
      .get("/api/settings/status/integrations")
      .set("Authorization", bearer("admin"));

    expect(res.status).toBe(200);
    const body = res.body as Record<string, { ok: boolean; error?: string }>;

    // One entry per registered integration.
    for (const name of [
      "documenso",
      "mailgun",
      "storage",
      "google_calendar",
      "airtable",
      "posthog",
      "eagleview",
      "abc_supply",
      "quickbooks",
      "twilio",
    ]) {
      expect(body).toHaveProperty(name);
      expect(typeof body[name].ok).toBe("boolean");
    }

    // ok pings up, down pings reported down, a rejecting ping is "ping threw".
    expect(body.documenso.ok).toBe(true);
    expect(body.storage.ok).toBe(false);
    expect(body.airtable.ok).toBe(false);
    expect(body.airtable.error).toBe("ping threw");
  });
});
