# TASK — Enix Contract Templates (selectable + autofill-editable)

**Owner:** Git
**Branch:** `feat/contract-templates`
**Base:** `main` @ 7b7f13b (after #35 squash-merge — verified)

## Goal

Add all 8 Enix contracts to the Contracts page as **selectable** templates that are
**editable via autofill**: user picks a contract → picks a Customer / Lead / "Add new" →
fields autofill from that record (except "Add new" = manual) → user edits → save → send.

## The 8 contracts (verified from uploaded PDFs)

| key | name | category | page-2 T&C? | autofill fields |
|---|---|---|---|---|
| `insurance_restoration` | Customer Agreement (Insurance/Storm) | residential | yes | customer + insurance/claim/policy/adjuster/deductible/mortgage |
| `retail` | Retail Roofing Agreement | residential | yes | owner/addr/city/phone/date/rep |
| `commercial` | Commercial Flat Roof Agreement | commercial | yes | owner/buyer/addr/city/phone/rep |
| `commercial_pvc` | Commercial PVC (Duro-Last) Agreement | commercial | yes | owner/buyer/addr/city/phone/rep |
| `contingency` | Insurance Contingency Agreement | residential | yes | owner/addr/city/phone/rep + insurance |
| `coc` | Certificate of Completion | certificate | NO | client name, address, date |
| `change_order` | Change Order Agreement | change_order | NO | project/addr/date/contract date/amounts |

`page_2_terms` = shared "ADDITIONAL TERMS & CONDITIONS – PAGE 2 OF 2" appended to all
EXCEPT `coc` and `change_order`.

## Plan

- [✓] 0. Verify squash-merge (done), branch, task log
- [✓] 1. Backend: typed template registry (`src/contracts/templates.ts`)
- [✓] 2. Backend: `GET /api/contracts/templates` + `/templates/:key` + `/templates/:key/pdf`
- [✓] 3. Backend: `POST /from-template` (autofill) + `PATCH /:id/fields` + autofill resolver
- [✓] 4. Frontend: multi-step New-Contract flow (template → recipient → autofill → edit)
- [✓] 5. Frontend: edit-fields dialog for existing template contracts
- [✓] 6. Fixed stale `docusign_envelope_id` ref → `documenso_document_id`
- [✓] 7. Tests: registry integrity + autofill + create-from-template + edit (16 new)
- [✓] 8. Gate: tc 0, backend build OK, 84/84 tests, frontend lint 0 + build OK

## Status: DONE — pending PR + CI

## Notes / decisions

- **7 contracts, not 8.** The "Enix Page 2 of 2" PDF is the shared *Additional Terms &
  Conditions* back page, not a standalone contract. It is modeled as
  `attachesPage2Terms: true` on the five agreement templates (insurance_restoration,
  retail, commercial, commercial_pvc, contingency) and `false` on coc + change_order —
  exactly per the requirement ("page 2 goes with all except COC and Change Order").
- **Recipient sources = Customer / Lead / Add-new (manual).** The schema has no separate
  "Contact" entity; Leads are the contact records. "Add new" = manual entry, no autofill.
- Autofill is server-authoritative (`/templates/:key/autofill/:type/:id`) and re-resolved
  on create; manual field edits always win over autofilled values.
- Template bodies/PDFs are version-controlled under `backend/assets/contract-templates/`
  and served via `GET /api/contracts/templates/:key/pdf` (registry-allowlisted path).
