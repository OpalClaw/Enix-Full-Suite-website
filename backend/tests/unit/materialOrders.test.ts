// =============================================================================
// Material order route — financial safety gate
// =============================================================================
// Boundary cases (Phase 7 spec):
//   • confirm endpoint rejects estimator + office roles (403)
//   • draft endpoint NEVER invokes abcSupply.placeOrder (spy asserts 0 calls)
//   • draft resolves measurements via job -> estimate -> eagleview report
//
// abcSupply is mocked so the suite never hits the partner API. A real job +
// estimate + eagleview_reports + measurement_data row is seeded in the test DB.
// =============================================================================
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const placeOrderSpy = vi.fn(async () => ({ order_id: "ABC-TEST-1", status: "confirmed" }));
const listCatalogSpy = vi.fn(async () => [
  { sku: "SHG-1", name: "Shingles", category: "shingles", unit: "bundle", unit_cost: 35 },
]);
const getPricingSpy = vi.fn(async () => ({ "SHG-1": 35 }));

vi.mock("../../src/services/abcSupply.js", () => ({
  placeOrder: placeOrderSpy,
  listCatalog: listCatalogSpy,
  getPricing: getPricingSpy,
  ping: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../../src/services/email.js", () => ({
  sendEmail: vi.fn(async () => ({ messageId: "test" })),
}));

let app: import("express").Express;
let signAccess: (claims: Record<string, unknown>) => string;
let db: typeof import("../../src/db/index.js").db;
let schema: typeof import("../../src/db/index.js").schema;

const TENANT = "11111111-1111-1111-1111-111111111111";
let jobId = "";

function bearer(role: string) {
  return `Bearer ${signAccess({
    sub: "00000000-0000-0000-0000-0000000000aa",
    email: `${role}@example.com`,
    role,
    tenant_id: TENANT,
  })}`;
}

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_ACCESS_SECRET ||= "test-access-secret-at-least-32-chars-long-xx";
  process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret-at-least-32-chars-long-x";
  process.env.CORS_ORIGINS ||= "https://app.example.com";

  ({ app } = await import("../../src/index.js"));
  ({ signAccess } = await import("../../src/auth/tokens.js"));
  ({ db, schema } = await import("../../src/db/index.js"));

  // Seed a tenant so FK constraints on customers/jobs are satisfied.
  await db
    .insert(schema.tenants)
    .values({ id: TENANT, slug: `t-${Date.now()}`, name: "Test Tenant" })
    .onConflictDoNothing();

  // Seed: job -> estimate(job_id) -> eagleview_reports(estimate_id) + measurement_data.
  const [job] = await db
    .insert(schema.jobs)
    .values({
      tenant_id: TENANT,
      job_number: `T-${Date.now()}`,
      customer_id: (
        await db
          .insert(schema.customers)
          .values({ tenant_id: TENANT, name: "Test Cust", property_type: "residential" })
          .returning({ id: schema.customers.id })
      )[0].id,
      customer_name: "Test Cust",
      customer_email: "cust@example.com",
    })
    .returning({ id: schema.jobs.id });
  jobId = job.id;

  const [est] = await db
    .insert(schema.estimates)
    .values({ job_id: jobId, estimate_number: `E-${Date.now()}`, status: "draft" })
    .returning({ id: schema.estimates.id });

  await db
    .insert(schema.eagleview_reports)
    .values({ estimate_id: est.id, report_id: "EV-1", status: "complete", report_data: {} });

  await db.insert(schema.measurement_data).values({
    estimate_id: est.id,
    total_roof_squares: "25",
    ridge_length_lf: "40",
    hip_length_lf: "20",
    valley_length_lf: "30",
    eave_length_lf: "120",
    rake_length_lf: "80",
    flashing_length_lf: "25",
    step_flashing_lf: "15",
  });
});

afterAll(async () => {
  // Clean up seeded rows (cascade handles estimates/reports/measurements/materials).
  if (jobId) await db.delete(schema.jobs).where(eq(schema.jobs.id, jobId));
});

describe("POST /api/jobs/:jobId/material-order/confirm — role gate", () => {
  it("rejects the estimator role with 403", async () => {
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post(`/api/jobs/${jobId}/material-order/confirm`)
      .set("Authorization", bearer("estimator"))
      .send({ line_items: [{ sku: "SHG-1", qty: 1 }] });
    expect(res.status).toBe(403);
    expect(placeOrderSpy).not.toHaveBeenCalled();
  });

  it("rejects the office role with 403", async () => {
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post(`/api/jobs/${jobId}/material-order/confirm`)
      .set("Authorization", bearer("office"))
      .send({ line_items: [{ sku: "SHG-1", qty: 1 }] });
    expect(res.status).toBe(403);
    expect(placeOrderSpy).not.toHaveBeenCalled();
  });
});

describe("POST /api/jobs/:jobId/material-order/draft — never orders", () => {
  it("builds a draft without ever invoking placeOrder", async () => {
    placeOrderSpy.mockClear();
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post(`/api/jobs/${jobId}/material-order/draft`)
      .set("Authorization", bearer("estimator"));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe("draft");
    expect(res.body.line_items.length).toBeGreaterThan(0);
    // The financial safety gate: a draft must NEVER place an order.
    expect(placeOrderSpy).not.toHaveBeenCalled();
  });
});

describe("POST /api/jobs/:jobId/material-order/confirm — manager places order", () => {
  it("allows manager and calls placeOrder exactly once", async () => {
    placeOrderSpy.mockClear();
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post(`/api/jobs/${jobId}/material-order/confirm`)
      .set("Authorization", bearer("manager"))
      .send({ line_items: [{ sku: "SHG-1", qty: 5 }] });
    expect(res.status).toBe(201);
    expect(res.body.order_id).toBe("ABC-TEST-1");
    expect(placeOrderSpy).toHaveBeenCalledTimes(1);
  });
});
