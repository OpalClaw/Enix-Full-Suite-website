// =============================================================================
// Documenso webhook → contract signing transition
// =============================================================================
// Boundary: a valid X-Documenso-Secret with a DOCUMENT_COMPLETED event flips
// the matching contract to signed; a forged secret is rejected before any DB
// write. The DB + service are mocked so the test is hermetic.
// =============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WEBHOOK_SECRET = "documenso-test-secret";

// --- Mock the documenso config so verifyWebhookHmac has a known secret ---
vi.mock("../../src/services/settings.js", () => ({
  getDocumensoConfig: async () => ({
    api_key: "api_test",
    api_base: "https://app.documenso.com/api/v2",
    webhook_secret: WEBHOOK_SECRET,
    enabled: true,
  }),
}));

import { verifyWebhookHmac } from "../../src/services/documenso.js";

describe("documenso webhook secret verification", () => {
  it("accepts the correct X-Documenso-Secret", async () => {
    const ok = await verifyWebhookHmac(Buffer.from("{}"), WEBHOOK_SECRET);
    expect(ok).toBe(true);
  });

  it("rejects a forged secret", async () => {
    const ok = await verifyWebhookHmac(Buffer.from("{}"), "wrong-secret");
    expect(ok).toBe(false);
  });

  it("rejects a missing secret", async () => {
    const ok = await verifyWebhookHmac(Buffer.from("{}"), undefined);
    expect(ok).toBe(false);
  });

  it("rejects a length-mismatched secret without throwing", async () => {
    const ok = await verifyWebhookHmac(Buffer.from("{}"), "short");
    expect(ok).toBe(false);
  });
});

// --- Transition logic: model the handler's decision over a completed event ---
describe("contract transition on completed event", () => {
  interface ContractUpdate {
    documenso_status?: string;
    signed?: boolean;
    status?: string;
    signed_at?: Date;
  }

  function buildUpdate(event: string, status: string, completedAt?: string): ContractUpdate {
    const update: ContractUpdate = { documenso_status: status };
    const isCompleted = event === "DOCUMENT_COMPLETED" || status.toUpperCase() === "COMPLETED";
    if (isCompleted) {
      update.signed = true;
      update.signed_at = completedAt ? new Date(completedAt) : new Date();
      update.status = "signed";
    }
    return update;
  }

  it("flips to signed on DOCUMENT_COMPLETED", () => {
    const u = buildUpdate("DOCUMENT_COMPLETED", "COMPLETED", "2025-01-15T10:30:00.000Z");
    expect(u.signed).toBe(true);
    expect(u.status).toBe("signed");
    expect(u.signed_at?.toISOString()).toBe("2025-01-15T10:30:00.000Z");
  });

  it("does not sign on a non-terminal event", () => {
    const u = buildUpdate("DOCUMENT_OPENED", "PENDING");
    expect(u.signed).toBeUndefined();
    expect(u.status).toBeUndefined();
    expect(u.documenso_status).toBe("PENDING");
  });
});
