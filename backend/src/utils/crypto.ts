// =============================================================================
// Field-level encryption for secrets at rest (AES-256-GCM)
// =============================================================================
// Integration credentials live in the `app_settings` jsonb rows. They were
// previously masked on read but stored in PLAINTEXT. This module encrypts every
// secret field before it is written and decrypts it on the service-facing read
// path, so a database dump never exposes usable credentials.
//
// Format of an encrypted value:
//   "v1:" + base64(iv) + ":" + base64(authTag) + ":" + base64(ciphertext)
//
// The "v1:" prefix is a version marker so a future key rotation can introduce
// "v2:" without breaking existing rows. Values that do NOT start with a known
// version prefix are treated as legacy plaintext and passed through unchanged
// (so the backfill script — and a partially-migrated table — keep working).
//
// Key material: env SETTINGS_ENCRYPTION_KEY, base64-encoded, exactly 32 bytes.
// In production the key is mandatory; absence or wrong length is a fatal boot
// error. Outside production (tests/dev) a deterministic dev key is derived so
// the suite can run without operator setup — that key is NEVER used when
// NODE_ENV === "production".
// =============================================================================

import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32; // AES-256
const IV_BYTES = 12; // GCM standard nonce length
const VERSION_PREFIX = "v1:";

/** Lazily-resolved 32-byte key. Cached after first successful resolution. */
let cachedKey: Buffer | null = null;

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * Resolve and validate the encryption key.
 *
 * Throws (fatal) in production when the key is missing or not exactly 32 bytes.
 * In non-production, falls back to a fixed, clearly-labelled dev key so tests
 * and local development do not require operator setup.
 */
export function getEncryptionKey(): Buffer {
  if (cachedKey) return cachedKey;

  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (raw && raw.length > 0) {
    let decoded: Buffer;
    try {
      decoded = Buffer.from(raw, "base64");
    } catch {
      throw new Error("SETTINGS_ENCRYPTION_KEY is not valid base64");
    }
    if (decoded.length !== KEY_BYTES) {
      throw new Error(
        `SETTINGS_ENCRYPTION_KEY must decode to exactly ${KEY_BYTES} bytes ` +
          `(got ${decoded.length}). Generate one with: openssl rand -base64 32`,
      );
    }
    cachedKey = decoded;
    return cachedKey;
  }

  if (isProduction()) {
    throw new Error(
      "SETTINGS_ENCRYPTION_KEY is required in production. " +
        "Generate one with: openssl rand -base64 32",
    );
  }

  // Non-production deterministic dev key — labelled, never used in prod.
  cachedKey = crypto
    .createHash("sha256")
    .update("enix-non-production-dev-key-do-not-use-in-production")
    .digest();
  return cachedKey;
}

/** Reset the cached key. Test-only helper for exercising key-validation paths. */
export function _resetKeyCacheForTests(): void {
  cachedKey = null;
}

/** True when a stored value is in the versioned encrypted envelope format. */
export function isEncrypted(stored: string): boolean {
  return typeof stored === "string" && stored.startsWith(VERSION_PREFIX);
}

/**
 * Encrypt a plaintext string into the versioned envelope. A fresh random IV is
 * generated per call, so encrypting the same plaintext twice yields different
 * ciphertexts (semantic security).
 */
export function encryptField(plain: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return (
    VERSION_PREFIX +
    iv.toString("base64") +
    ":" +
    authTag.toString("base64") +
    ":" +
    ciphertext.toString("base64")
  );
}

/**
 * Decrypt a stored value. Legacy plaintext (no version prefix) is returned
 * unchanged. A tampered ciphertext or auth tag throws (GCM authentication
 * failure) — callers must treat that as a hard error, never a silent fallback.
 */
export function decryptField(stored: string): string {
  if (!isEncrypted(stored)) return stored; // legacy plaintext passthrough

  const body = stored.slice(VERSION_PREFIX.length);
  const parts = body.split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted value: expected iv:tag:ciphertext");
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(dataB64, "base64");

  if (iv.length !== IV_BYTES) {
    throw new Error(`Malformed encrypted value: IV must be ${IV_BYTES} bytes`);
  }

  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}
