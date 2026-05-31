import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  // Redact common sensitive fields anywhere in the payload tree
  redact: {
    paths: [
      "password", "*.password",
      "password_hash", "*.password_hash",
      "authorization", "*.authorization",
      "cookie", "*.cookie",
      "set-cookie", "*.set-cookie",
      "token", "*.token",
      "refresh_token", "*.refresh_token",
      "api_key", "*.api_key",
      "client_secret", "*.client_secret",
      "private_key", "*.private_key",
      "webhook_secret", "*.webhook_secret",
      "secret", "*.secret",
      "access_token", "*.access_token",
      "auth_token", "*.auth_token",
      "account_sid", "*.account_sid",
      "access_key_id", "*.access_key_id",
      "secret_access_key", "*.secret_access_key",
    ],
    censor: "[REDACTED]",
  },
  base: { service: "enix-api" },
});
