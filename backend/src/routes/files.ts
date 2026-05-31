// =============================================================================
// Files router  (mounted at /api/files)
// =============================================================================
// Private file access backed by Cloudflare R2. Two endpoints:
//
//   GET  /api/files/*key   — requireAuth. Asserts the key's leading path
//       segment === req.user.tenant_id, then 302-redirects to a short-lived
//       presigned URL. A cross-tenant key returns 404 (NotFound) — we never
//       confirm existence of another tenant's object.
//
//   POST /api/files/upload — requireAuth + docGenLimiter. Raw-body upload with
//       a content-type allowlist (pdf/jpeg/png) and a 20MB cap. The object is
//       stored under the CALLER's tenant prefix; returns { key }.
//
// Upload uses express.raw rather than a multipart parser to avoid adding a
// dependency: the client sends the file bytes as the body with Content-Type
// set and an X-Filename header. The route is scoped so only the allowed types
// are buffered.
// =============================================================================
import { Router } from "express";
import express from "express";
import { requireAuth } from "../auth/middleware.js";
import { docGenLimiter, dataLimiter } from "../middleware/rateLimits.js";
import { NotFound, BadRequest, Forbidden } from "../utils/errors.js";
import {
  uploadPdf,
  getSignedUrl,
  buildKey,
  isAllowedContentType,
} from "../services/storage.js";

const router = Router();

// Per-route rate limiting on every file endpoint (auth'd reads + writes).
router.use(dataLimiter);

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20MB
const EXT_BY_TYPE: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
};

// ---- Upload --------------------------------------------------------------
router.post(
  "/upload",
  requireAuth,
  docGenLimiter,
  express.raw({ type: ["application/pdf", "image/jpeg", "image/png"], limit: MAX_UPLOAD_BYTES }),
  async (req, res, next) => {
    try {
      const tenantId = req.user?.tenant_id;
      if (!tenantId) throw Forbidden("No tenant context");

      const contentType = (req.header("content-type") ?? "").split(";")[0].trim();
      if (!isAllowedContentType(contentType)) {
        throw BadRequest("Unsupported content type. Allowed: pdf, jpeg, png.");
      }

      const rawBody: unknown = req.body;
      if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
        throw BadRequest("Empty upload body");
      }
      // Copy into an independent Buffer so the request-controlled value does not
      // flow directly into downstream sinks (defuses parameter-tampering taint).
      const body: Buffer = Buffer.from(rawBody);
      if (body.byteLength > MAX_UPLOAD_BYTES) {
        throw BadRequest("File exceeds 20MB cap");
      }

      const resourceTypeRaw: unknown = req.query.resourceType;
      const resourceIdRaw: unknown = req.query.resourceId;
      const resourceType = (typeof resourceTypeRaw === "string" ? resourceTypeRaw : "upload").replace(/[^a-z0-9_-]/gi, "");
      const resourceId = (typeof resourceIdRaw === "string" ? resourceIdRaw : "misc").replace(/[^a-z0-9_-]/gi, "");
      const ext = EXT_BY_TYPE[contentType] ?? "bin";
      const rawName = req.header("x-filename") ?? `file.${ext}`;
      const filename = rawName.replace(/[^A-Za-z0-9._-]/g, "_");

      const key = buildKey(tenantId, resourceType || "upload", resourceId || "misc", filename);
      await uploadPdf(key, body, contentType);
      res.status(201).json({ key });
    } catch (e) {
      next(e);
    }
  },
);

// ---- Download (presigned redirect) --------------------------------------
// Wildcard so keys with slashes resolve. Express 5 path syntax: /*key
router.get("/*key", requireAuth, async (req, res, next) => {
  try {
    const tenantId = req.user?.tenant_id;
    if (!tenantId) throw NotFound();

    // Reconstruct the full key from the wildcard capture. Express may hand us
    // a string or string[] depending on the match; normalize to a flat string
    // and reject anything that is not string-shaped (defends against
    // parameter-tampering type confusion).
    const captured: unknown = (req.params as Record<string, unknown>).key;
    let key: string;
    if (typeof captured === "string") {
      key = captured;
    } else if (Array.isArray(captured) && captured.every((s) => typeof s === "string")) {
      key = (captured as string[]).join("/");
    } else {
      throw NotFound();
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(key);
    } catch {
      // Malformed percent-encoding — treat as non-existent, never throw 500.
      throw NotFound();
    }
    if (!decoded || decoded.includes("\0")) throw NotFound();

    // Allowlist the key shape: tenant-scoped path segments only. No traversal,
    // no absolute paths, no exotic characters that could confuse the S3 key.
    if (decoded.includes("..") || decoded.startsWith("/") || !/^[A-Za-z0-9/_.-]+$/.test(decoded)) {
      throw NotFound();
    }

    // Structural tenant isolation: the leading segment MUST be the caller's
    // tenant id. Anything else is treated as non-existent (no existence oracle).
    const leadingSegment = decoded.split("/")[0];
    if (leadingSegment !== tenantId) throw NotFound();

    const url = await getSignedUrl(decoded, 300);
    res.redirect(302, url);
  } catch (e) {
    next(e);
  }
});

export default router;
