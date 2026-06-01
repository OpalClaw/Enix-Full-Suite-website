// =============================================================================
// Contract autofill resolver
// =============================================================================
// Maps a recipient record (Customer or Lead) onto the canonical autofill keys
// declared by the template field schema, then projects those onto each
// template field. The frontend can also do this client-side, but resolving it
// server-side keeps the mapping authoritative and testable and lets the create
// endpoint accept a recipient reference instead of pre-expanded values.
// =============================================================================

import type { AutofillKey, ContractTemplate } from "../contracts/templates.js";

export type RecipientType = "customer" | "lead" | "manual";

/** Minimal shape we read from a Customer row. */
export interface CustomerLike {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  property_address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

/** Minimal shape we read from a Lead row. */
export interface LeadLike {
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

/** The canonical autofill values resolved from a recipient. */
export type AutofillValues = Partial<Record<AutofillKey, string>>;

function cityStateZip(city?: string | null, state?: string | null, zip?: string | null): string {
  const left = [city, state].filter(Boolean).join(", ");
  return [left, zip].filter(Boolean).join(" ").trim();
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Resolve canonical autofill values from a Customer record. */
export function autofillFromCustomer(c: CustomerLike): AutofillValues {
  return {
    name: c.name ?? "",
    email: c.email ?? "",
    phone: c.phone ?? "",
    address: c.property_address ?? "",
    city_state_zip: cityStateZip(c.city, c.state, c.zip),
    date_today: todayIso(),
  };
}

/** Resolve canonical autofill values from a Lead record. */
export function autofillFromLead(l: LeadLike): AutofillValues {
  const name = [l.first_name, l.last_name].filter(Boolean).join(" ").trim();
  return {
    name,
    email: l.email ?? "",
    phone: l.phone ?? "",
    address: l.address ?? "",
    city_state_zip: cityStateZip(l.city, l.state, l.zip),
    date_today: todayIso(),
  };
}

/**
 * Project resolved autofill values onto a template's field schema, returning a
 * { fieldKey: value } map for every field whose `autofill` source has a value.
 * Fields with autofill="none" are omitted (manual entry). Never overwrites with
 * empty strings — only fills fields that have a resolved value.
 */
export function projectFields(
  template: ContractTemplate,
  values: AutofillValues,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of template.fields) {
    if (field.autofill === "none") continue;
    const v = values[field.autofill];
    if (v != null && v !== "") out[field.key] = v;
  }
  return out;
}
