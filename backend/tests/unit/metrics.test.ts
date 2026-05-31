// =============================================================================
// /metrics endpoint — exposition format + access gate
// =============================================================================
// Boundary: a valid bearer token returns 200 + Prometheus text; a missing or
// wrong token from a non-private IP returns 401. We exercise the real Express
// app with a forwarded public IP so the loopback allowance does not apply.
// =============================================================================
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";

const TOKEN = "test-metrics-token-0123456789abcdef";

let app: import("express").Express;

beforeAll(async () => {
  process.env.METRICS_BEARER_TOKEN = TOKEN;
  process.env.JWT_ACCESS_SECRET ||= "test-access-secret-aaaaaaaaaaaaaaaaaaaa";
  process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret-bbbbbbbbbbbbbbbbbbbb";
  // trust proxy is enabled in index.ts, so X-Forwarded-For sets req.ip.
  ({ app } = await import("../../src/index.js"));
});

afterAll(() => {
  delete process.env.METRICS_BEARER_TOKEN;
});

describe("/metrics access gate", () => {
  it("returns 200 + Prometheus exposition with a valid bearer token", async () => {
    const res = await request(app)
      .get("/metrics")
      .set("X-Forwarded-For", "203.0.113.10")
      .set("Authorization", `Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    // Default + custom series should be present.
    expect(res.text).toContain("http_requests_total");
    expect(res.text).toMatch(/enix_process_cpu_user_seconds_total|process_cpu_user_seconds_total/);
  });

  it("returns 401 for a public IP with no token", async () => {
    const res = await request(app)
      .get("/metrics")
      .set("X-Forwarded-For", "203.0.113.10");
    expect(res.status).toBe(401);
  });

  it("returns 401 for a public IP with a wrong token", async () => {
    const res = await request(app)
      .get("/metrics")
      .set("X-Forwarded-For", "203.0.113.10")
      .set("Authorization", "Bearer not-the-right-token");
    expect(res.status).toBe(401);
  });
});
