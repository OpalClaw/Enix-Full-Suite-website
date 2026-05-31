// =============================================================================
// Files route — tenant-isolation + upload-guard security boundary
// =============================================================================
// Boundary cases (Phase 6 spec):
//   • a user from tenant A requesting a tenant-B key gets 404 (no file, no leak)
//   • a caller with no tenant context gets 404 on download
//   • an unauthenticated request is rejected (401)
//   • a disallowed content-type upload is rejected (400/415)
//
// storage.ts is mocked so the suite never touches a real R2 bucket. We assert
// the route's authorization decision happens BEFORE any storage call — i.e. a
// cross-tenant download must never invoke getSignedUrl.
// =============================================================================
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const signedUrlMock = vi.fn(async () => "https://signed.example/object?sig=abc");
const uploadMock = vi.fn(async (key: string) => ({ key }));

vi.mock("../../src/services/storage.js", () => ({
  getSignedUrl: signedUrlMock,
  uploadPdf: uploadMock,
  deleteFile: vi.fn(async () => {}),
  ping: vi.fn(async () => ({ ok: true })),
  isAllowedContentType: (ct: string) =>
    ["application/pdf", "image/jpeg", "image/png"].includes(ct),
  buildKey: (t: string, rt: string, ri: string, f: string) => `${t}/${rt}/${ri}/${f}`,
}));

const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";

let app: import("express").Express;
let signAccess: (claims: Record<string, unknown>) => string;

function bearer(tenantId: string | undefined) {
  const token = signAccess({
    sub: "00000000-0000-0000-0000-0000000000aa",
    email: "user@example.com",
    role: "admin",
    tenant_id: tenantId,
  });
  return `Bearer ${token}`;
}

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_ACCESS_SECRET ||= "test-access-secret-at-least-32-chars-long-xx";
  process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret-at-least-32-chars-long-x";
  process.env.CORS_ORIGINS ||= "https://app.example.com";
  ({ app } = await import("../../src/index.js"));
  ({ signAccess } = await import("../../src/auth/tokens.js"));
});

afterAll(() => {
  signedUrlMock.mockReset();
  uploadMock.mockReset();
});

describe("GET /api/files/* — tenant isolation", () => {
  it("returns 401 when unauthenticated", async () => {
    const request = (await import("supertest")).default;
    const res = await request(app).get(`/api/files/${TENANT_A}/contract/abc/doc.pdf`);
    expect(res.status).toBe(401);
    expect(signedUrlMock).not.toHaveBeenCalled();
  });

  it("issues a presigned redirect for the caller's own tenant key", async () => {
    const request = (await import("supertest")).default;
    const res = await request(app)
      .get(`/api/files/${TENANT_A}/contract/abc/doc.pdf`)
      .set("Authorization", bearer(TENANT_A))
      .redirects(0);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain("signed.example");
    expect(signedUrlMock).toHaveBeenCalledTimes(1);
  });

  it("returns 404 (not the file) for a cross-tenant key and never signs it", async () => {
    signedUrlMock.mockClear();
    const request = (await import("supertest")).default;
    const res = await request(app)
      .get(`/api/files/${TENANT_B}/contract/abc/doc.pdf`)
      .set("Authorization", bearer(TENANT_A))
      .redirects(0);
    expect(res.status).toBe(404);
    expect(signedUrlMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the caller has no tenant context", async () => {
    signedUrlMock.mockClear();
    const request = (await import("supertest")).default;
    const res = await request(app)
      .get(`/api/files/${TENANT_A}/contract/abc/doc.pdf`)
      .set("Authorization", bearer(undefined))
      .redirects(0);
    expect(res.status).toBe(404);
    expect(signedUrlMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/files/upload — upload guards", () => {
  it("rejects a disallowed content-type", async () => {
    uploadMock.mockClear();
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post("/api/files/upload")
      .set("Authorization", bearer(TENANT_A))
      .set("Content-Type", "application/zip")
      .send(Buffer.from("not allowed"));
    expect([400, 415]).toContain(res.status);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("stores an allowed PDF under the caller's tenant prefix", async () => {
    uploadMock.mockClear();
    const request = (await import("supertest")).default;
    const res = await request(app)
      .post("/api/files/upload?resourceType=contract&resourceId=abc")
      .set("Authorization", bearer(TENANT_A))
      .set("Content-Type", "application/pdf")
      .set("X-Filename", "my doc.pdf")
      .send(Buffer.from("%PDF-1.4 fake"));
    expect(res.status).toBe(201);
    expect(res.body.key).toMatch(new RegExp(`^${TENANT_A}/contract/abc/`));
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });
});
