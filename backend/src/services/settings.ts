// =============================================================================
// App settings service
// =============================================================================
// Single source of truth for integration credentials + company config.
// Reads from `app_settings` table; falls back to environment variables for
// bootstrap (so a Postgres-only deploy still works before the admin populates
// Settings). Sensitive fields are masked on read for non-admin requesters.
// =============================================================================

import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { encryptField, decryptField, isEncrypted } from "../utils/crypto.js";

export type SettingValue = Record<string, unknown>;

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

/**
 * Recursively transform secret-named string fields with `fn`. Used to encrypt
 * before write and decrypt after read. Non-secret fields and non-strings pass
 * through untouched. Nested objects are recursed; arrays are left as-is (no
 * secret fields are stored inside arrays in any integration config).
 */
function transformSecrets(value: SettingValue, fn: (v: string) => string): SettingValue {
  const out: SettingValue = {};
  for (const [k, v] of Object.entries(value ?? {})) {
    if (SECRET_FIELDS.has(k) && typeof v === "string" && v.length > 0) {
      out[k] = fn(v);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = transformSecrets(v as SettingValue, fn);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function encryptSecrets(value: SettingValue): SettingValue {
  // Idempotent: never double-encrypt an already-encrypted value.
  return transformSecrets(value, (v) => (isEncrypted(v) ? v : encryptField(v)));
}

function decryptSecrets(value: SettingValue): SettingValue {
  return transformSecrets(value, (v) => decryptField(v));
}

export async function getSetting(key: string): Promise<SettingValue | null> {
  const [row] = await db
    .select()
    .from(schema.app_settings)
    .where(eq(schema.app_settings.key, key))
    .limit(1);
  if (!row) return null;
  // Service-facing reads always get plaintext secrets.
  return decryptSecrets(row.value as SettingValue);
}

export async function getSettingOrEnv<T>(
  key: string,
  envFallback: Partial<T> = {} as Partial<T>,
): Promise<T> {
  const dbValue = (await getSetting(key)) ?? {};
  return { ...envFallback, ...(dbValue as object) } as T;
}

export async function listSettings(includeSecrets: boolean): Promise<
  Array<{ key: string; value: SettingValue; is_secret: boolean; description: string | null; updated_at: Date }>
> {
  const rows = await db.select().from(schema.app_settings);
  return rows.map((row) => {
    // Decrypt first so the admin path sees real values and the masked path
    // masks the true plaintext (not the ciphertext envelope).
    const decrypted = decryptSecrets(row.value as SettingValue);
    return {
      key: row.key,
      value: includeSecrets ? decrypted : maskValue(decrypted),
      is_secret: row.is_secret,
      description: row.description,
      updated_at: row.updated_at,
    };
  });
}

export async function upsertSetting(
  key: string,
  value: SettingValue,
  updatedBy: string | null,
): Promise<{ key: string; value: SettingValue; updated_at: Date }> {
  // Read existing as plaintext so the merge operates on real values, then
  // encrypt the merged result before persisting.
  const existing = await getSetting(key);
  // Merge so secret fields are preserved when omitted from the patch
  const merged = existing ? { ...existing, ...value } : value;
  const encrypted = encryptSecrets(merged);

  const [row] = await db
    .insert(schema.app_settings)
    .values({
      key,
      value: encrypted,
      updated_by: updatedBy,
      updated_at: new Date(),
    })
    .onConflictDoUpdate({
      target: schema.app_settings.key,
      set: { value: encrypted, updated_by: updatedBy, updated_at: new Date() },
    })
    .returning();
  // Return plaintext to the caller (route masks for non-admins separately).
  return { key: row.key, value: decryptSecrets(row.value as SettingValue), updated_at: row.updated_at };
}

export function maskValue(value: SettingValue): SettingValue {
  const out: SettingValue = {};
  for (const [k, v] of Object.entries(value ?? {})) {
    if (SECRET_FIELDS.has(k) && typeof v === "string" && v.length > 0) {
      out[k] = `••••${v.slice(-4)}`;
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = maskValue(v as SettingValue);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Typed accessors per-integration
// ---------------------------------------------------------------------------
export interface TwilioConfig {
  account_sid: string;
  auth_token: string;
  from_number: string;
  status_callback_url?: string;
  enabled?: boolean;
}

export async function getTwilioConfig(): Promise<TwilioConfig> {
  return getSettingOrEnv<TwilioConfig>("integration.twilio", {
    account_sid: process.env.TWILIO_ACCOUNT_SID ?? "",
    auth_token: process.env.TWILIO_AUTH_TOKEN ?? "",
    from_number: process.env.TWILIO_FROM_NUMBER ?? "",
    status_callback_url: process.env.TWILIO_STATUS_CALLBACK_URL,
    enabled: !!process.env.TWILIO_ACCOUNT_SID,
  });
}

export interface DocumensoConfig {
  api_key: string;
  api_base: string;
  webhook_secret?: string;
  enabled?: boolean;
}

export async function getDocumensoConfig(): Promise<DocumensoConfig> {
  return getSettingOrEnv<DocumensoConfig>("integration.documenso", {
    api_key: process.env.DOCUMENSO_API_KEY ?? "",
    api_base: process.env.DOCUMENSO_API_BASE ?? "https://app.documenso.com/api/v2",
    webhook_secret: process.env.DOCUMENSO_WEBHOOK_SECRET,
    enabled: false,
  });
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from_address: string;
  from_name: string;
  enabled?: boolean;
}

export async function getSmtpConfig(): Promise<SmtpConfig> {
  return getSettingOrEnv<SmtpConfig>("integration.smtp", {
    host: process.env.SMTP_HOST ?? "",
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    user: process.env.SMTP_USER ?? "",
    password: process.env.SMTP_PASSWORD ?? "",
    from_address: process.env.SMTP_FROM_ADDRESS ?? "",
    from_name: process.env.SMTP_FROM_NAME ?? "Enix Exteriors",
    enabled: !!process.env.SMTP_HOST,
  });
}

export interface MailgunConfig {
  api_key: string;
  domain: string;
  base_url: string;
  from_address: string;
  from_name: string;
  webhook_secret?: string;
  enabled?: boolean;
}

export async function getMailgunConfig(): Promise<MailgunConfig> {
  return getSettingOrEnv<MailgunConfig>("integration.mailgun", {
    api_key: process.env.MAILGUN_API_KEY ?? "",
    domain: process.env.MAILGUN_DOMAIN ?? "",
    base_url: process.env.MAILGUN_BASE_URL ?? "https://api.mailgun.net",
    from_address: process.env.MAILGUN_FROM_ADDRESS ?? "",
    from_name: process.env.MAILGUN_FROM_NAME ?? "Enix Exteriors",
    webhook_secret: process.env.MAILGUN_WEBHOOK_SECRET,
    enabled: !!process.env.MAILGUN_API_KEY,
  });
}

export interface EagleViewConfig {
  client_id: string;
  client_secret: string;
  api_base: string;
  enabled?: boolean;
}
export async function getEagleViewConfig(): Promise<EagleViewConfig> {
  return getSettingOrEnv<EagleViewConfig>("integration.eagleview", {
    client_id: process.env.EAGLEVIEW_CLIENT_ID ?? "",
    client_secret: process.env.EAGLEVIEW_CLIENT_SECRET ?? "",
    api_base: process.env.EAGLEVIEW_API_BASE ?? "https://webservices.eagleview.com/",
    enabled: !!process.env.EAGLEVIEW_CLIENT_ID,
  });
}

export interface QuickbooksConfig {
  client_id: string;
  client_secret: string;
  realm_id: string;
  refresh_token: string;
  environment: "sandbox" | "production";
  enabled?: boolean;
}
export async function getQuickbooksConfig(): Promise<QuickbooksConfig> {
  return getSettingOrEnv<QuickbooksConfig>("integration.quickbooks", {
    client_id: process.env.QUICKBOOKS_CLIENT_ID ?? "",
    client_secret: process.env.QUICKBOOKS_CLIENT_SECRET ?? "",
    realm_id: process.env.QUICKBOOKS_REALM_ID ?? "",
    refresh_token: process.env.QUICKBOOKS_REFRESH_TOKEN ?? "",
    environment: (process.env.QUICKBOOKS_ENV as "sandbox" | "production") ?? "sandbox",
    enabled: !!process.env.QUICKBOOKS_CLIENT_ID,
  });
}

export interface AbcSupplyConfig {
  api_key: string;
  account_number: string;
  api_base: string;
  enabled?: boolean;
}
export async function getAbcSupplyConfig(): Promise<AbcSupplyConfig> {
  return getSettingOrEnv<AbcSupplyConfig>("integration.abc_supply", {
    api_key: process.env.ABC_SUPPLY_API_KEY ?? "",
    account_number: process.env.ABC_SUPPLY_ACCOUNT_NUMBER ?? "",
    api_base: process.env.ABC_SUPPLY_API_BASE ?? "https://api.abcsupply.com/v1/",
    enabled: !!process.env.ABC_SUPPLY_API_KEY,
  });
}

export interface PosthogConfig {
  api_key: string;
  host: string;
  enabled?: boolean;
}
export async function getPosthogConfig(): Promise<PosthogConfig> {
  return getSettingOrEnv<PosthogConfig>("integration.posthog", {
    api_key: process.env.POSTHOG_API_KEY ?? "",
    host: process.env.POSTHOG_HOST ?? "https://us.i.posthog.com",
    enabled: !!process.env.POSTHOG_API_KEY,
  });
}

export interface StorageConfig {
  account_id: string;
  access_key_id: string;
  secret_access_key: string;
  bucket_name: string;
  enabled?: boolean;
}
export async function getStorageConfig(): Promise<StorageConfig> {
  return getSettingOrEnv<StorageConfig>("integration.storage", {
    account_id: process.env.R2_ACCOUNT_ID ?? "",
    access_key_id: process.env.R2_ACCESS_KEY_ID ?? "",
    secret_access_key: process.env.R2_SECRET_ACCESS_KEY ?? "",
    bucket_name: process.env.R2_BUCKET_NAME ?? "",
    enabled: !!process.env.R2_ACCOUNT_ID,
  });
}

export interface GoogleCalendarConfig {
  service_account_email: string;
  private_key: string;
  calendar_id: string;
  webhook_token?: string;
  enabled?: boolean;
}

export async function getGoogleCalendarConfig(): Promise<GoogleCalendarConfig> {
  return getSettingOrEnv<GoogleCalendarConfig>("integration.google_calendar", {
    service_account_email: process.env.GOOGLE_CALENDAR_SA_EMAIL ?? "",
    private_key: process.env.GOOGLE_CALENDAR_PRIVATE_KEY ?? "",
    calendar_id: process.env.GOOGLE_CALENDAR_ID ?? "primary",
    webhook_token: process.env.GOOGLE_CALENDAR_WEBHOOK_TOKEN,
    enabled: !!process.env.GOOGLE_CALENDAR_SA_EMAIL,
  });
}

export interface AirtableConfig {
  api_key: string;
  base_id: string;
  jobs_table_id: string;
  estimates_table_id: string;
  materials_table_id: string;
  enabled?: boolean;
}

export async function getAirtableConfig(): Promise<AirtableConfig> {
  return getSettingOrEnv<AirtableConfig>("integration.airtable", {
    api_key: process.env.AIRTABLE_API_KEY ?? "",
    base_id: process.env.AIRTABLE_BASE_ID ?? "",
    jobs_table_id: process.env.AIRTABLE_JOBS_TABLE_ID ?? "",
    estimates_table_id: process.env.AIRTABLE_ESTIMATES_TABLE_ID ?? "",
    materials_table_id: process.env.AIRTABLE_MATERIALS_TABLE_ID ?? "",
    enabled: !!process.env.AIRTABLE_API_KEY,
  });
}
