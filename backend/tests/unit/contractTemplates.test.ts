// =============================================================================
// Contract template registry + autofill — integrity & projection tests
// =============================================================================

import { describe, expect, it } from "vitest";
import {
  CONTRACT_TEMPLATES,
  getTemplate,
  templateKeys,
  templateSummaries,
  type AutofillKey,
} from "../../src/contracts/templates.js";
import {
  autofillFromCustomer,
  autofillFromLead,
  projectFields,
} from "../../src/services/contractAutofill.js";

const VALID_AUTOFILL: AutofillKey[] = [
  "name",
  "email",
  "phone",
  "address",
  "city_state_zip",
  "date_today",
  "sales_rep",
  "none",
];

describe("contract template registry", () => {
  it("contains exactly the seven Enix contracts (Page 2 is a shared attachment, not a contract)", () => {
    expect(CONTRACT_TEMPLATES).toHaveLength(7);
    const keys = templateKeys().sort();
    expect(keys).toEqual(
      [
        "change_order",
        "coc",
        "commercial",
        "commercial_pvc",
        "contingency",
        "insurance_restoration",
        "retail",
      ].sort(),
    );
  });

  it("attaches Page-2 terms to all EXCEPT coc and change_order", () => {
    for (const t of CONTRACT_TEMPLATES) {
      if (t.key === "coc" || t.key === "change_order") {
        expect(t.attachesPage2Terms, t.key).toBe(false);
      } else {
        expect(t.attachesPage2Terms, t.key).toBe(true);
      }
    }
  });

  it("every field has a valid autofill key and a unique key per template", () => {
    for (const t of CONTRACT_TEMPLATES) {
      const seen = new Set<string>();
      for (const f of t.fields) {
        expect(VALID_AUTOFILL, `${t.key}.${f.key}`).toContain(f.autofill);
        expect(seen.has(f.key), `dup ${t.key}.${f.key}`).toBe(false);
        seen.add(f.key);
      }
    }
  });

  it("each template has at least one required field", () => {
    for (const t of CONTRACT_TEMPLATES) {
      expect(t.fields.some((f) => f.required), t.key).toBe(true);
    }
  });

  it("getTemplate resolves known keys and rejects unknown", () => {
    expect(getTemplate("retail")?.name).toMatch(/Retail/);
    expect(getTemplate("does-not-exist")).toBeUndefined();
  });

  it("summaries omit the field schema", () => {
    const s = templateSummaries();
    expect(s).toHaveLength(7);
    expect((s[0] as Record<string, unknown>).fields).toBeUndefined();
  });
});

describe("autofill projection", () => {
  it("maps a customer onto the retail template header fields", () => {
    const tpl = getTemplate("retail")!;
    const values = autofillFromCustomer({
      name: "Jane Roof",
      email: "jane@example.com",
      phone: "865-555-0100",
      property_address: "12 Oak St",
      city: "Knoxville",
      state: "TN",
      zip: "37909",
    });
    const fields = projectFields(tpl, values);
    expect(fields.owner_name).toBe("Jane Roof");
    expect(fields.owner_address).toBe("12 Oak St");
    expect(fields.owner_city_state_zip).toBe("Knoxville, TN 37909");
    expect(fields.owner_phone).toBe("865-555-0100");
    // "none" fields are never autofilled
    expect(fields.total_amount).toBeUndefined();
  });

  it("maps a lead's first+last name onto the name field", () => {
    const tpl = getTemplate("coc")!;
    const values = autofillFromLead({
      first_name: "Sam",
      last_name: "Builder",
      address: "9 Pine Ave",
    });
    const fields = projectFields(tpl, values);
    expect(fields.client_name).toBe("Sam Builder");
    expect(fields.address).toBe("9 Pine Ave");
    // completion_date autofills to today's ISO date
    expect(fields.completion_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("never fills a field when the source value is empty", () => {
    const tpl = getTemplate("retail")!;
    const fields = projectFields(tpl, autofillFromCustomer({ name: "" }));
    expect(fields.owner_name).toBeUndefined();
  });
});
