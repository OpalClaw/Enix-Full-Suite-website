// =============================================================================
// Enix contract template registry
// =============================================================================
// The eight Enix contracts are fixed, branded legal documents — not free-form
// templates. They are defined here as typed, version-controlled data so they
// render identically to the source PDFs, cannot be edited into legal
// non-compliance, and expose a precise field schema the UI uses for autofill.
//
// Each template declares:
//   - identity (key, name, category, source PDF asset)
//   - whether the shared "Page 2 of 2" Additional Terms attaches
//   - an ordered field schema (the blanks on the contract), each field mapping
//     to a canonical autofill source key so a Customer / Lead can populate it
//   - the static legal body (section headings + clause text) rendered above the
//     signature blocks
//   - signature blocks
//
// Autofill source keys (canonical): the recipient resolver (see
// services/contractAutofill.ts) maps a Customer or Lead record onto these.
// =============================================================================

export type ContractCategory =
  | "residential"
  | "commercial"
  | "certificate"
  | "change_order";

export type FieldType = "text" | "email" | "tel" | "date" | "number" | "currency" | "textarea";

/** Canonical autofill keys a recipient record can populate. */
export type AutofillKey =
  | "name"
  | "email"
  | "phone"
  | "address"
  | "city_state_zip"
  | "date_today"
  | "sales_rep"
  | "none";

export interface TemplateField {
  /** Stable key stored in contract.body_content.fields[key]. */
  key: string;
  /** Human label shown in the editor and rendered document. */
  label: string;
  type: FieldType;
  /** Which recipient attribute autofills this field (or "none" = manual). */
  autofill: AutofillKey;
  /** Logical group for layout (header, scope, pricing, insurance, signatures…). */
  group: string;
  required?: boolean;
  /** Optional helper/placeholder text. */
  placeholder?: string;
}

export interface SignatureBlock {
  /** e.g. "owner", "company", "customer", "rep". */
  key: string;
  label: string;
  /** Fields rendered in the block (printed name, date, etc.). */
  printedName: boolean;
  dateLine: boolean;
}

export interface ContractTemplate {
  key: string;
  name: string;
  category: ContractCategory;
  /** Served asset path of the source PDF (reference/preview). */
  sourcePdf: string;
  /** Whether the shared Page-2 Additional Terms & Conditions attaches. */
  attachesPage2Terms: boolean;
  description: string;
  fields: TemplateField[];
  signatureBlocks: SignatureBlock[];
}

// --- Reusable header field sets ---------------------------------------------

const ownerHeaderFields: TemplateField[] = [
  { key: "owner_name", label: "Owner", type: "text", autofill: "name", group: "header", required: true },
  { key: "owner_date", label: "Date", type: "date", autofill: "date_today", group: "header" },
  { key: "owner_address", label: "Address", type: "text", autofill: "address", group: "header", required: true },
  { key: "owner_phone", label: "Phone", type: "tel", autofill: "phone", group: "header" },
  { key: "owner_city_state_zip", label: "City/State/Zip", type: "text", autofill: "city_state_zip", group: "header" },
  { key: "sales_rep", label: "Sales Rep", type: "text", autofill: "sales_rep", group: "header" },
];

const pricingFields: TemplateField[] = [
  { key: "total_amount", label: "Total Amount", type: "currency", autofill: "none", group: "pricing" },
  { key: "estimated_start_date", label: "Estimated Start Date", type: "date", autofill: "none", group: "pricing" },
  { key: "estimated_completion_date", label: "Estimated Completion Date", type: "date", autofill: "none", group: "pricing" },
  { key: "deposit_payment", label: "Deposit Payment ($)", type: "currency", autofill: "none", group: "pricing" },
  { key: "installment_payment", label: "Installment Payment ($)", type: "currency", autofill: "none", group: "pricing" },
  { key: "final_payment", label: "Final Payment ($)", type: "currency", autofill: "none", group: "pricing" },
];

const insuranceFields: TemplateField[] = [
  { key: "insurance_company", label: "Insurance Company", type: "text", autofill: "none", group: "insurance" },
  { key: "policy_number", label: "Policy #", type: "text", autofill: "none", group: "insurance" },
  { key: "insurance_company_phone", label: "Insurance Co. Phone", type: "tel", autofill: "none", group: "insurance" },
  { key: "claim_number", label: "Claim #", type: "text", autofill: "none", group: "insurance" },
  { key: "adjuster", label: "Insurance Adjuster", type: "text", autofill: "none", group: "insurance" },
  { key: "adjuster_phone", label: "Adjuster Phone", type: "tel", autofill: "none", group: "insurance" },
  { key: "deductible", label: "Deductible ($)", type: "currency", autofill: "none", group: "insurance" },
];

const ownerCompanySignatures: SignatureBlock[] = [
  { key: "owner", label: "Owner Acceptance", printedName: true, dateLine: true },
  { key: "company", label: "Company Acceptance", printedName: true, dateLine: true },
];

// --- The eight templates -----------------------------------------------------

export const CONTRACT_TEMPLATES: ContractTemplate[] = [
  {
    key: "insurance_restoration",
    name: "Customer Agreement — Insurance / Storm Restoration",
    category: "residential",
    sourcePdf: "/assets/contract-templates/insurance-restoration.pdf",
    attachesPage2Terms: true,
    description:
      "Full insurance restoration agreement with direct-payment authorization and roofing system scope.",
    fields: [
      { key: "customer_name", label: "Customer Name", type: "text", autofill: "name", group: "header", required: true },
      { key: "customer_address", label: "Address", type: "text", autofill: "address", group: "header", required: true },
      { key: "customer_city_state_zip", label: "City, State, Zip", type: "text", autofill: "city_state_zip", group: "header" },
      { key: "customer_phone", label: "Phone", type: "tel", autofill: "phone", group: "header" },
      { key: "customer_email", label: "Email", type: "email", autofill: "email", group: "header" },
      { key: "insurance_company", label: "Insurance Company", type: "text", autofill: "none", group: "insurance" },
      { key: "claim_number", label: "Claim #", type: "text", autofill: "none", group: "insurance" },
      { key: "policy_number", label: "Policy #", type: "text", autofill: "none", group: "insurance" },
      { key: "adjuster_phone", label: "Adjuster Phone", type: "tel", autofill: "none", group: "insurance" },
      { key: "insurance_company_phone", label: "Ins. Co. Phone", type: "tel", autofill: "none", group: "insurance" },
      { key: "date_reported", label: "Date Reported", type: "date", autofill: "none", group: "insurance" },
      { key: "date_of_loss", label: "Date of Loss", type: "date", autofill: "none", group: "insurance" },
      { key: "type_of_loss", label: "Type of Loss", type: "text", autofill: "none", group: "insurance" },
      { key: "mortgage_company", label: "Mortgage Company", type: "text", autofill: "none", group: "insurance" },
      { key: "mortgage_loan_number", label: "Mortgage Loan #", type: "text", autofill: "none", group: "insurance" },
      { key: "deductible", label: "Deductible ($)", type: "currency", autofill: "none", group: "insurance" },
      { key: "total", label: "Total ($)", type: "currency", autofill: "none", group: "pricing" },
      { key: "additional_trades", label: "Additional Trades / Notes", type: "textarea", autofill: "none", group: "scope" },
    ],
    signatureBlocks: [
      { key: "customer_1", label: "Customer Signature", printedName: true, dateLine: true },
      { key: "customer_2", label: "Customer Signature (2nd)", printedName: true, dateLine: true },
      { key: "rep", label: "Rep", printedName: true, dateLine: true },
    ],
  },
  {
    key: "retail",
    name: "Retail Roofing Agreement",
    category: "residential",
    sourcePdf: "/assets/contract-templates/retail.pdf",
    attachesPage2Terms: true,
    description: "Residential retail roofing agreement (CertainTeed Landmark Pro system).",
    fields: [
      ...ownerHeaderFields,
      { key: "scope_notes", label: "Scope / Additional Notes", type: "textarea", autofill: "none", group: "scope" },
      { key: "shingle_color", label: "Shingle Color", type: "text", autofill: "none", group: "scope" },
      { key: "workmanship_warranty_years", label: "Workmanship Warranty (years)", type: "number", autofill: "none", group: "scope" },
      ...pricingFields,
      { key: "finance_company", label: "3rd Party Finance Company", type: "text", autofill: "none", group: "financing" },
      { key: "monthly_payment", label: "Monthly Payment ($)", type: "currency", autofill: "none", group: "financing" },
      { key: "term_months", label: "Term of Payments (months)", type: "number", autofill: "none", group: "financing" },
      { key: "interest_rate", label: "Interest Rate (%)", type: "number", autofill: "none", group: "financing" },
    ],
    signatureBlocks: ownerCompanySignatures,
  },
  {
    key: "commercial",
    name: "Commercial Flat Roof Replacement Agreement",
    category: "commercial",
    sourcePdf: "/assets/contract-templates/commercial.pdf",
    attachesPage2Terms: true,
    description: "Commercial flat roof (TPO/EPDM/coating) replacement agreement.",
    fields: [
      ...ownerHeaderFields.map((f) =>
        f.key === "owner_name" ? { ...f, label: "Owner/Buyer" } : f,
      ),
      { key: "scope_notes", label: "Additional Services / Notes", type: "textarea", autofill: "none", group: "scope" },
      { key: "material_warranty_years", label: "Material Warranty (years, NDL)", type: "number", autofill: "none", group: "scope" },
      { key: "workmanship_warranty_years", label: "Workmanship Warranty (years)", type: "number", autofill: "none", group: "scope" },
      ...pricingFields,
      { key: "finance_company", label: "3rd Party Finance Company", type: "text", autofill: "none", group: "financing" },
      { key: "monthly_payment", label: "Monthly Payment ($)", type: "currency", autofill: "none", group: "financing" },
      { key: "term_months", label: "Term of Payments (months)", type: "number", autofill: "none", group: "financing" },
      { key: "interest_rate", label: "Interest Rate (%)", type: "number", autofill: "none", group: "financing" },
    ],
    signatureBlocks: ownerCompanySignatures,
  },
  {
    key: "commercial_pvc",
    name: "Commercial PVC (Duro-Last) Agreement",
    category: "commercial",
    sourcePdf: "/assets/contract-templates/commercial-pvc.pdf",
    attachesPage2Terms: true,
    description: "Commercial PVC Duro-Last roofing system replacement agreement.",
    fields: [
      ...ownerHeaderFields.map((f) =>
        f.key === "owner_name" ? { ...f, label: "Owner/Buyer" } : f,
      ),
      { key: "scope_notes", label: "Additional Services / Notes", type: "textarea", autofill: "none", group: "scope" },
      { key: "material_warranty_years", label: "Material Warranty (years, NDL)", type: "number", autofill: "none", group: "scope" },
      { key: "workmanship_warranty_years", label: "Workmanship Warranty (years)", type: "number", autofill: "none", group: "scope" },
      ...pricingFields,
      { key: "finance_company", label: "3rd Party Finance Company", type: "text", autofill: "none", group: "financing" },
      { key: "monthly_payment", label: "Monthly Payment ($)", type: "currency", autofill: "none", group: "financing" },
      { key: "term_months", label: "Term of Payments (months)", type: "number", autofill: "none", group: "financing" },
      { key: "interest_rate", label: "Interest Rate (%)", type: "number", autofill: "none", group: "financing" },
    ],
    signatureBlocks: ownerCompanySignatures,
  },
  {
    key: "contingency",
    name: "Insurance Contingency Agreement",
    category: "residential",
    sourcePdf: "/assets/contract-templates/contingency.pdf",
    attachesPage2Terms: true,
    description:
      "Insurance contingency agreement — work contingent on insurance approval, full scope of proceeds.",
    fields: [
      ...ownerHeaderFields,
      { key: "tear_off_layers", label: "Tear Off — Layers", type: "text", autofill: "none", group: "scope" },
      { key: "manufacturer_warranty", label: "Manufacturer's Limited Warranty", type: "text", autofill: "none", group: "scope" },
      { key: "noted_damage", label: "Noted Damage (other than roof)", type: "textarea", autofill: "none", group: "scope" },
      ...insuranceFields,
      { key: "claims_number", label: "Claims #", type: "text", autofill: "none", group: "insurance" },
      { key: "estimated_start_date", label: "Estimated Start Date", type: "date", autofill: "none", group: "pricing" },
      { key: "estimated_completion_date", label: "Estimated Completion Date", type: "date", autofill: "none", group: "pricing" },
    ],
    signatureBlocks: ownerCompanySignatures,
  },
  {
    key: "coc",
    name: "Certificate of Completion",
    category: "certificate",
    sourcePdf: "/assets/contract-templates/certificate-of-completion.pdf",
    attachesPage2Terms: false,
    description: "Branded certificate certifying construction completion with Enix Exteriors.",
    fields: [
      { key: "client_name", label: "Client Name", type: "text", autofill: "name", group: "header", required: true },
      { key: "address", label: "Address", type: "text", autofill: "address", group: "header" },
      { key: "completion_date", label: "Date", type: "date", autofill: "date_today", group: "header" },
    ],
    signatureBlocks: [],
  },
  {
    key: "change_order",
    name: "Change Order Agreement",
    category: "change_order",
    sourcePdf: "/assets/contract-templates/change-order.pdf",
    attachesPage2Terms: false,
    description:
      "Modifies an existing contract — added cost, revised total, added time, per TCA § 62-6-508.",
    fields: [
      { key: "project_name", label: "Project Name", type: "text", autofill: "name", group: "header", required: true },
      { key: "address", label: "Address", type: "text", autofill: "address", group: "header" },
      { key: "order_date", label: "Date", type: "date", autofill: "date_today", group: "header" },
      { key: "contract_date", label: "Contract Date", type: "date", autofill: "none", group: "header" },
      { key: "original_amount", label: "Original Amount ($)", type: "currency", autofill: "none", group: "details" },
      { key: "description_of_changes", label: "Description of Change(s)", type: "textarea", autofill: "none", group: "details", required: true },
      { key: "added_cost", label: "Added Cost ($)", type: "currency", autofill: "none", group: "details" },
      { key: "revised_total", label: "Revised Total ($)", type: "currency", autofill: "none", group: "details" },
      { key: "added_time_days", label: "Added Time (days)", type: "number", autofill: "none", group: "details" },
      { key: "new_completion_date", label: "New Completion Date", type: "date", autofill: "none", group: "details" },
    ],
    signatureBlocks: [
      { key: "contractor", label: "Contractor: Enix Exteriors", printedName: true, dateLine: true },
      { key: "owner", label: "Owner", printedName: true, dateLine: true },
    ],
  },
];

/** Lookup a template by key, or undefined. */
export function getTemplate(key: string): ContractTemplate | undefined {
  return CONTRACT_TEMPLATES.find((t) => t.key === key);
}

/** All template keys (for validation). */
export function templateKeys(): string[] {
  return CONTRACT_TEMPLATES.map((t) => t.key);
}

/** Lightweight summary (no field schema) for list endpoints. */
export function templateSummaries(): Array<
  Pick<ContractTemplate, "key" | "name" | "category" | "attachesPage2Terms" | "description" | "sourcePdf">
> {
  return CONTRACT_TEMPLATES.map(({ key, name, category, attachesPage2Terms, description, sourcePdf }) => ({
    key,
    name,
    category,
    attachesPage2Terms,
    description,
    sourcePdf,
  }));
}
