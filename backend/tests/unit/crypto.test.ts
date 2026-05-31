// =============================================================================
// Secret-at-rest encryption tests (AES-256-GCM)
// =============================================================================
// Security boundary: round-trip integrity, tamper detection, legacy passthrough,
// key-length enforcement, and IV uniqueness.
// =============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";

const VALID_KEY = crypto.randomBytes(32).toString("base64");

async function freshModule() {
  // Reset the module registry so crypto.ts re-resolves its cached key per case.
  vi.resetModules();
  return import("../../src/utils/crypto.js");
}

describe("crypto — encrypt/decrypt round-trip", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "test";
    process.env.SETTINGS_ENCRYPTION_KEY = VALID_KEY;
  });
  afterEach(() => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
  });

  it("round-trips arbitrary strings", async () => {
    const { encryptField, decryptField } = await freshModule();
    for (const plain of ["", "short", "a".repeat(5000), "ünïçødé 🔐 \n\t multi", "{json:1}"]) {
      const enc = encryptField(plain);
      expect(enc.startsWith("v1:")).toBe(true);
      expect(enc).not.toContain(plain.length > 0 ? plain : "\u0000never");
      expect(decryptField(enc)).toBe(plain);
    }
  });

  it("produces a different ciphertext each call (unique IV) but same plaintext", async () => {
    const { encryptField, decryptField } = await freshModule();
    const a = encryptField("repeatable-secret");
    const b = encryptField("repeatable-secret");
    expect(a).not.toBe(b);
    expect(decryptField(a)).toBe("repeatable-secret");
    expect(decryptField(b)).toBe("repeatable-secret");
  });

  it("throws when the ciphertext is tampered (GCM auth tag fails)", async () => {
    const { encryptField, decryptField } = await freshModule();
    const enc = encryptField("tamper-me");
    const parts = enc.slice(3).split(":");
    // Flip a byte in the ciphertext segment.
    const data = Buffer.from(parts[2], "base64");
    data[0] ^= 0xff;
    const forged = "v1:" + parts[0] + ":" + parts[1] + ":" + data.toString("base64");
    expect(() => decryptField(forged)).toThrow();
  });

  it("throws when the auth tag is tampered", async () => {
    const { encryptField, decryptField } = await freshModule();
    const enc = encryptField("tag-tamper");
    const parts = enc.slice(3).split(":");
    const tag = Buffer.from(parts[1], "base64");
    tag[0] ^= 0xff;
    const forged = "v1:" + parts[0] + ":" + tag.toString("base64") + ":" + parts[2];
    expect(() => decryptField(forged)).toThrow();
  });

  it("passes through legacy (non-v1) plaintext unchanged", async () => {
    const { decryptField } = await freshModule();
    expect(decryptField("plain-legacy-token")).toBe("plain-legacy-token");
    expect(decryptField("")).toBe("");
  });

  it("rejects malformed envelopes", async () => {
    const { decryptField } = await freshModule();
    expect(() => decryptField("v1:onlyonepart")).toThrow();
    expect(() => decryptField("v1:a:b")).toThrow();
  });
});

describe("crypto — key validation", () => {
  afterEach(() => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    process.env.NODE_ENV = "test";
  });

  it("rejects a wrong-length key", async () => {
    process.env.NODE_ENV = "test";
    process.env.SETTINGS_ENCRYPTION_KEY = Buffer.from("too-short").toString("base64");
    const { getEncryptionKey } = await freshModule();
    expect(() => getEncryptionKey()).toThrow(/32 bytes/);
  });

  it("fails fast in production when the key is absent", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    const { getEncryptionKey } = await freshModule();
    expect(() => getEncryptionKey()).toThrow(/required in production/);
    process.env.NODE_ENV = "test";
  });

  it("accepts a valid 32-byte base64 key", async () => {
    process.env.NODE_ENV = "production";
    process.env.SETTINGS_ENCRYPTION_KEY = VALID_KEY;
    const { getEncryptionKey } = await freshModule();
    expect(getEncryptionKey().length).toBe(32);
    process.env.NODE_ENV = "test";
  });
});
