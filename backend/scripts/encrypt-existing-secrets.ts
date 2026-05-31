// =============================================================================
// One-shot backfill: encrypt existing plaintext secrets in app_settings
// =============================================================================
// Loads every app_settings row, encrypts any SECRET_FIELDS value that is not
// already "v1:"-prefixed, and writes it back. Idempotent — already-encrypted
// values are skipped, so it is safe to run multiple times. Run AFTER deploying
// the Phase 1 settings.ts changes and with SETTINGS_ENCRYPTION_KEY in the env.
//
//   DATABASE_URL=... SETTINGS_ENCRYPTION_KEY=... npx tsx scripts/encrypt-existing-secrets.ts
// =============================================================================

import "dotenv/config";
import pg from "pg";
import { encryptField, isEncrypted } from "../src/utils/crypto.js";
import { logger } from "../src/utils/logger.js";

const SECRET_FIELDS = new Set([
  "auth_token",
  "access_token",
  "refresh_token",
  "client_secret",
  "private_key",
  "password",
  "webhook_secret",
  "api_key",
  "secret",
  "access_key_id",
  "secret_access_key",
]);

type Json = Record<string, unknown>;

interface BackfillCounters {
  rowsScanned: number;
  rowsRewritten: number;
  fieldsEncrypted: number;
  fieldsAlreadyEncrypted: number;
}

/**
 * Recursively encrypt secret-named string fields that are not already in the
 * versioned envelope. Returns the (possibly) new object and whether anything
 * changed, mutating the counters in place.
 */
function encryptSecretsDeep(value: Json, counters: BackfillCounters): { value: Json; changed: boolean } {
  let changed = false;
  const out: Json = {};
  for (const [k, v] of Object.entries(value ?? {})) {
    if (SECRET_FIELDS.has(k) && typeof v === "string" && v.length > 0) {
      if (isEncrypted(v)) {
        counters.fieldsAlreadyEncrypted += 1;
        out[k] = v;
      } else {
        out[k] = encryptField(v);
        counters.fieldsEncrypted += 1;
        changed = true;
      }
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      const nested = encryptSecretsDeep(v as Json, counters);
      out[k] = nested.value;
      if (nested.changed) changed = true;
    } else {
      out[k] = v;
    }
  }
  return { value: out, changed };
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required");

  const pool = new pg.Pool({ connectionString });
  const counters: BackfillCounters = {
    rowsScanned: 0,
    rowsRewritten: 0,
    fieldsEncrypted: 0,
    fieldsAlreadyEncrypted: 0,
  };

  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ key: string; value: Json }>(
      "SELECT key, value FROM app_settings",
    );
    for (const row of rows) {
      counters.rowsScanned += 1;
      const { value: encrypted, changed } = encryptSecretsDeep(row.value ?? {}, counters);
      if (changed) {
        await client.query("UPDATE app_settings SET value = $1, updated_at = now() WHERE key = $2", [
          encrypted,
          row.key,
        ]);
        counters.rowsRewritten += 1;
        logger.info({ key: row.key }, "backfill: row re-encrypted");
      }
    }
  } finally {
    client.release();
    await pool.end();
  }

  logger.info(counters, "backfill complete");
  // Human-readable summary to stdout.
  process.stdout.write(
    `\nEncrypt-existing-secrets summary:\n` +
      `  rows scanned:            ${counters.rowsScanned}\n` +
      `  rows rewritten:          ${counters.rowsRewritten}\n` +
      `  fields newly encrypted:  ${counters.fieldsEncrypted}\n` +
      `  fields already encrypted:${counters.fieldsAlreadyEncrypted}\n`,
  );
}

main().catch((e) => {
  logger.error({ err: e }, "backfill failed");
  process.exit(1);
});
