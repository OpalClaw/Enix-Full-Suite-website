// =============================================================================
// /api/contracts template endpoints — list, autofill, create-from-template, edit
// =============================================================================

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";

const TENANT = "33333333-3333-4333-8333-333333333333";

let app: import("express").Express;
let signAccess: (claims: Record<string, unknown>) => string;
let db: typeof import("../../src/db/index.js")["db"];
let schema: typeof import("../../src/db/index.js")["schema"];
let customerId = "";
let contractId = "";

function authHeader(role = "manager") {
  const token = signAccess({
    sub: "44444444-4444-4444-8444-444444444444",
    email: "mgr@example.com",
    role,
    tenant_id: TENANT,
  });
  return `Bearer ${token}`;
}

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.CORS_ORIGINS = "https://app.example.com";
  ({ app } = await import("../../src/index.js"));
  ({ signAccess } = await import("../../src/auth/tokens.js"));
  ({ db, schema } = await import("../../src/db/index.js"));

  await db
    .insert(schema.tenants)
    .values({ id: TENANT, slug: `t-${Date.now()}`, name: "T" })
    .onConflictDoNothing();

  const [c] = await db
    .insert(schema.customers)
    .values({
      tenant_id: TENANT,
      name: "Autofill Customer",
      email: "auto@example.com",
      phone: "865-555-0199",
      property_address: "100 Test Ln",
      city: "Knoxville",
      state: "TN",
      zip: "37909",
    })
    .returning({ id: schema.customers.id });
  customerId = c.id;
});

afterAll(async () => {
  if (contractId) await db.delete(schema.contracts).where(eq(schema.contracts.id, contractId));
  if (customerId) await db.delete(schema.customers).where(eq(schema.customers.id, customerId));
});

describe("contract template endpoints", () => {
  it("lists the seven templates", async () => {
    const res = await request(app)
      .get("/api/contracts/templates")
      .set("Authorization", authHeader());
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(7);
  });

  it("requires auth", async () => {
    const res = await request(app).get("/api/contracts/templates");
    expect(res.status).toBe(401);
  });

  it("returns full field schema for a template", async () => {
    const res = await request(app)
      .get("/api/contracts/templates/retail")
      .set("Authorization", authHeader());
    expect(res.status).toBe(200);
    expect(res.body.key).toBe("retail");
    expect(Array.isArray(res.body.fields)).toBe(true);
  });

  it("resolves autofill values for a customer", async () => {
    const res = await request(app)
      .get(`/api/contracts/templates/retail/autofill/customer/${customerId}`)
      .set("Authorization", authHeader());
    expect(res.status).toBe(200);
    expect(res.body.field_values.owner_name).toBe("Autofill Customer");
    expect(res.body.field_values.owner_city_state_zip).toBe("Knoxville, TN 37909");
  });

  it("creates a contract from a template with customer autofill", async () => {
    const res = await request(app)
      .post("/api/contracts/from-template")
      .set("Authorization", authHeader())
      .send({
        template_key: "retail",
        recipient_type: "customer",
        recipient_id: customerId,
        field_values: { total_amount: "15000" },
        contract_price: 15000,
      });
    expect(res.status).toBe(201);
    contractId = res.body.id;
    expect(res.body.customer_id).toBe(customerId);
    expect(res.body.customer_name).toBe("Autofill Customer");
    expect(res.body.body_content.template_key).toBe("retail");
    // autofilled owner_name + manual total merged
    expect(res.body.body_content.fields.owner_name).toBe("Autofill Customer");
    expect(res.body.body_content.fields.total_amount).toBe("15000");
    expect(res.body.body_content.attaches_page_2_terms).toBe(true);
  });

  it("rejects an unknown template key", async () => {
    const res = await request(app)
      .post("/api/contracts/from-template")
      .set("Authorization", authHeader())
      .send({ template_key: "nope", recipient_type: "manual" });
    expect(res.status).toBe(400);
  });

  it("edits the field values of an existing contract", async () => {
    const res = await request(app)
      .patch(`/api/contracts/${contractId}/fields`)
      .set("Authorization", authHeader())
      .send({ field_values: { owner_phone: "865-555-0200" } });
    expect(res.status).toBe(200);
    expect(res.body.body_content.fields.owner_phone).toBe("865-555-0200");
    // prior fields preserved
    expect(res.body.body_content.fields.owner_name).toBe("Autofill Customer");
  });
});
