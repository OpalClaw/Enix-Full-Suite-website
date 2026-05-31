// =============================================================================
// Webhook verification middleware — security boundary
// =============================================================================
// Boundary cases (per Phase 3 spec):
//   • valid signature + fresh timestamp → passes to next()
//   • forged signature                  → 401
//   • missing raw body                  → 400
//   • expired timestamp                 → 401
//   • duplicate event_id                → 200 no-op {duplicate:true}
//
// We drive the middleware directly with mocked req/res rather than spinning up
// the full app, and stub the DB idempotency insert so the test is hermetic.
// =============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import type { Request, Response } from "express";

// --- Mock the db module the middleware imports for idempotency ---
const executeMock = vi.fn();
vi.mock("../../src/db/index.js", () => ({
  db: { execute: (...args: unknown[]) => executeMock(...args) },
}));

import { verifyWebhook, timingSafeCompare } from "../../src/middleware/webhook.js";

const SECRET = "test-webhook-secret";

function sign(body: Buffer): string {
  return crypto.createHmac("sha256", SECRET).update(body).digest("hex");
}

function mockRes() {
  const res = {} as Response & { _status?: number; _json?: unknown };
  res.status = vi.fn().mockImplementation((code: number) => {
    (res as { _status?: number })._status = code;
    return res;
  }) as unknown as Response["status"];
  res.json = vi.fn().mockImplementation((payload: unknown) => {
    (res as { _json?: unknown })._json = payload;
    return res;
  }) as unknown as Response["json"];
  return res;
}

function mockReq(rawBody: Buffer | undefined, headers: Record<string, string> = {}): Request {
  return {
    rawBody,
    header: (name: string) => headers[name.toLowerCase()],
    headers,
  } as unknown as Request;
}

const verifyFn = (raw: Buffer, req: Request) => {
  const provided = req.header("x-signature") ?? "";
  return timingSafeCompare(provided, sign(raw));
};
const eventIdFn = (req: Request) => req.header("x-event-id") ?? "";

beforeEach(() => {
  executeMock.mockReset();
  // Default: first insert succeeds (rowCount 1 = first time seen).
  executeMock.mockResolvedValue({ rowCount: 1, rows: [{ id: "evt-row" }] });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("verifyWebhook", () => {
  it("passes a valid signature + fresh timestamp to next()", async () => {
    const body = Buffer.from(JSON.stringify({ hello: "world" }));
    const ts = Math.floor(Date.now() / 1000).toString();
    const req = mockReq(body, {
      "x-signature": sign(body),
      "x-event-id": "evt-1",
      "x-timestamp": ts,
    });
    const res = mockRes();
    const next = vi.fn();

    const mw = verifyWebhook({
      provider: "test",
      verifyFn,
      eventIdFn,
      timestampHeader: "x-timestamp",
    });
    await mw(req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect((res as { _status?: number })._status).toBeUndefined();
    expect(req.webhookEventId).toBe("evt-1");
  });

  it("rejects a forged signature with 401", async () => {
    const body = Buffer.from(JSON.stringify({ hello: "world" }));
    const req = mockReq(body, { "x-signature": "deadbeef", "x-event-id": "evt-2" });
    const res = mockRes();
    const next = vi.fn();

    const mw = verifyWebhook({ provider: "test", verifyFn, eventIdFn });
    await mw(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect((res as { _status?: number })._status).toBe(401);
    expect(executeMock).not.toHaveBeenCalled();
  });

  it("rejects a missing raw body with 400", async () => {
    const req = mockReq(undefined, { "x-signature": "x" });
    const res = mockRes();
    const next = vi.fn();

    const mw = verifyWebhook({ provider: "test", verifyFn, eventIdFn });
    await mw(req, res, next);

    expect((res as { _status?: number })._status).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects an expired timestamp with 401", async () => {
    const body = Buffer.from(JSON.stringify({ a: 1 }));
    const oldTs = (Math.floor(Date.now() / 1000) - 10_000).toString();
    const req = mockReq(body, {
      "x-signature": sign(body),
      "x-event-id": "evt-3",
      "x-timestamp": oldTs,
    });
    const res = mockRes();
    const next = vi.fn();

    const mw = verifyWebhook({
      provider: "test",
      verifyFn,
      eventIdFn,
      timestampHeader: "x-timestamp",
      maxAgeSeconds: 300,
    });
    await mw(req, res, next);

    expect((res as { _status?: number })._status).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("treats a duplicate event_id as a 200 no-op", async () => {
    // Simulate ON CONFLICT DO NOTHING → no row inserted.
    executeMock.mockResolvedValue({ rowCount: 0, rows: [] });
    const body = Buffer.from(JSON.stringify({ a: 1 }));
    const req = mockReq(body, { "x-signature": sign(body), "x-event-id": "evt-dup" });
    const res = mockRes();
    const next = vi.fn();

    const mw = verifyWebhook({ provider: "test", verifyFn, eventIdFn });
    await mw(req, res, next);

    expect((res as { _status?: number })._status).toBe(200);
    expect((res as { _json?: { duplicate?: boolean } })._json).toMatchObject({ duplicate: true });
    expect(next).not.toHaveBeenCalled();
  });

  it("fails open on idempotency when webhook_events table is missing (pre-0005)", async () => {
    executeMock.mockRejectedValue(Object.assign(new Error("undefined_table"), { code: "42P01" }));
    const body = Buffer.from(JSON.stringify({ a: 1 }));
    const req = mockReq(body, { "x-signature": sign(body), "x-event-id": "evt-4" });
    const res = mockRes();
    const next = vi.fn();

    const mw = verifyWebhook({ provider: "test", verifyFn, eventIdFn });
    await mw(req, res, next);

    expect(next).toHaveBeenCalledOnce();
  });
});
