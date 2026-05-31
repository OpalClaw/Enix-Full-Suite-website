// =============================================================================
// Airtable sync — create-vs-update via stored record id
// =============================================================================
// One-way mirror: a row with no stored record id POSTs (create); a row whose
// metadata.airtable_record_id is set PATCHes that record (update). We stub the
// global fetch so the real service code path (URL + method) is exercised.
// =============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/services/settings.js", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    getAirtableConfig: vi.fn(async () => ({
      api_key: "patXXX",
      base_id: "appXXX",
      jobs_table_id: "tblJobs",
      estimates_table_id: "tblEst",
      materials_table_id: "tblMat",
      enabled: true,
    })),
  };
});

let airtable: typeof import("../../src/services/airtable.js");
const fetchMock = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  airtable = await import("../../src/services/airtable.js");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function okJson(id: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ id }),
    text: async () => JSON.stringify({ id }),
  } as Response;
}

const baseJob = {
  id: "job-1",
  job_number: "J-100",
  customer_name: "Acme",
  status: "approved",
  contract_value: "1000",
};

describe("airtable.syncJob", () => {
  it("POSTs a new record when no airtable_record_id is stored", async () => {
    fetchMock.mockResolvedValueOnce(okJson("recNEW123"));
    const recordId = await airtable.syncJob({ ...baseJob, metadata: {} });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.airtable.com/v0/appXXX/tblJobs");
    expect(init.method).toBe("POST");
    expect(recordId).toBe("recNEW123");
  });

  it("PATCHes the stored record id when present", async () => {
    fetchMock.mockResolvedValueOnce(okJson("recOLD999"));
    const recordId = await airtable.syncJob({
      ...baseJob,
      metadata: { airtable_record_id: "recOLD999" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.airtable.com/v0/appXXX/tblJobs/recOLD999");
    expect(init.method).toBe("PATCH");
    expect(recordId).toBe("recOLD999");
  });
});
