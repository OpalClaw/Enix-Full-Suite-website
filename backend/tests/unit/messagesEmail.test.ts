// =============================================================================
// /api/messages/email — auth gate, validation, send + log
// =============================================================================

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const sendEmailMock = vi.fn(async () => ({ messageId: "mg-test-123" }));
vi.mock("../../src/services/email.js", () => ({
  sendEmail: (...args: unknown[]) => sendEmailMock(...args),
  ping: vi.fn(async () => ({ ok: true })),
}));

let app: import("express").Express;
let request: typeof import("supertest");
let signAccess: (claims: Record<string, unknown>) => string;
let db: typeof import("../../src/db/index.js")["db"];
let schema: typeof import("../../src/db/index.js")["schema"];
const insertedIds: string[] = [];

function bearer(role: string) {
  return `Bearer ${signAccess({
    sub: "00000000-0000-0000-0000-0000000000aa",
    email: "agent@enix.test",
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
  ({ db, schema } = await import("../../src/db/index.js"));

  // Seed the acting user so messages.sender_id FK is satisfied.
  await db
    .insert(schema.users)
    .values({
      id: "00000000-0000-0000-0000-0000000000aa",
      email: `agent-${Date.now()}@enix.test`,
      password_hash: "x",
      full_name: "Test Agent",
      role: "manager",
    })
    .onConflictDoNothing();
});

afterAll(async () => {
  for (const id of insertedIds) {
    await db.delete(schema.messages).where(eq(schema.messages.id, id));
  }
  await db.delete(schema.users).where(eq(schema.users.id, "00000000-0000-0000-0000-0000000000aa"));
  sendEmailMock.mockReset();
});

describe("POST /api/messages/email", () => {
  it("requires authentication", async () => {
    const res = await request(app)
      .post("/api/messages/email")
      .send({ to: "c@x.com", subject: "Hi", body: "Body" });
    expect(res.status).toBe(401);
  });

  it("rejects an invalid recipient", async () => {
    const res = await request(app)
      .post("/api/messages/email")
      .set("Authorization", bearer("manager"))
      .send({ to: "not-an-email", subject: "Hi", body: "Body" });
    expect(res.status).toBe(400);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("sends and logs an outbound email message", async () => {
    const res = await request(app)
      .post("/api/messages/email")
      .set("Authorization", bearer("manager"))
      .send({ to: "customer@example.com", subject: "Roof update", body: "Crew arrives 8am <b>tomorrow</b>." });

    expect(res.status).toBe(201);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);

    const arg = sendEmailMock.mock.calls[0][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
    expect(arg.to).toBe("customer@example.com");
    expect(arg.subject).toBe("Roof update");
    // body HTML-escaped (no raw tag injection), plaintext preserved
    expect(arg.html).toContain("&lt;b&gt;tomorrow&lt;/b&gt;");
    expect(arg.text).toContain("<b>tomorrow</b>");

    const body = res.body as { id: string; channel: string; direction: string; recipient_email: string };
    expect(body.channel).toBe("email");
    expect(body.direction).toBe("outbound");
    expect(body.recipient_email).toBe("customer@example.com");
    insertedIds.push(body.id);
  });
});
