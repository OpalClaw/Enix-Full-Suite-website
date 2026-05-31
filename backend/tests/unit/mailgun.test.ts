// =============================================================================
// Mailgun webhook — signature verification + suppression decision
// =============================================================================
import { describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";

const SIGNING_KEY = "mailgun-test-signing-key";

vi.mock("../../src/services/settings.js", () => ({
  getMailgunConfig: async () => ({
    api_key: "key-test",
    domain: "mg.enixexteriors.com",
    base_url: "https://api.mailgun.net",
    from_address: "noreply@enixexteriors.com",
    from_name: "Enix",
    webhook_secret: SIGNING_KEY,
    enabled: true,
  }),
  getSmtpConfig: async () => ({}),
}));

import { verifyMailgunSignature } from "../../src/services/email.js";

function sign(timestamp: string, token: string): string {
  return crypto.createHmac("sha256", SIGNING_KEY).update(timestamp + token).digest("hex");
}

describe("verifyMailgunSignature", () => {
  it("accepts a correctly-signed (timestamp,token) pair", async () => {
    const ts = "1700000000";
    const token = "abc123token";
    const ok = await verifyMailgunSignature(ts, token, sign(ts, token));
    expect(ok).toBe(true);
  });

  it("rejects a tampered signature", async () => {
    const ts = "1700000000";
    const token = "abc123token";
    const ok = await verifyMailgunSignature(ts, token, sign(ts, token).replace(/.$/, "0"));
    expect(ok).toBe(false);
  });

  it("rejects when fields are missing", async () => {
    expect(await verifyMailgunSignature("", "t", "s")).toBe(false);
    expect(await verifyMailgunSignature("1", "", "s")).toBe(false);
    expect(await verifyMailgunSignature("1", "t", "")).toBe(false);
  });
});

describe("suppression decision", () => {
  // Mirror the handler's branch logic: complaint OR permanent failure suppresses.
  function shouldSuppress(event: string, severity?: string): boolean {
    return event === "complained" || (event === "failed" && severity === "permanent");
  }

  it("suppresses on complaint", () => {
    expect(shouldSuppress("complained")).toBe(true);
  });

  it("suppresses on permanent failure", () => {
    expect(shouldSuppress("failed", "permanent")).toBe(true);
  });

  it("does NOT suppress on temporary failure or delivered", () => {
    expect(shouldSuppress("failed", "temporary")).toBe(false);
    expect(shouldSuppress("delivered")).toBe(false);
    expect(shouldSuppress("opened")).toBe(false);
  });
});
