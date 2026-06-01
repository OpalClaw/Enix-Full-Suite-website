import { Router } from "express";
import { desc, eq, sql } from "drizzle-orm";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { db, schema } from "../db/index.js";
import { requireAuth, requireRole } from "../auth/middleware.js";
import {
  paginationSchema,
  createContractSchema,
  updateContractSchema,
  sendContractSchema,
  createContractFromTemplateSchema,
  updateContractFieldsSchema,
} from "../validators/schemas.js";
import { NotFound, BadRequest } from "../utils/errors.js";
import * as documensoService from "../services/documenso.js";
import * as storage from "../services/storage.js";
import {
  getTemplate,
  templateSummaries,
} from "../contracts/templates.js";
import {
  autofillFromCustomer,
  autofillFromLead,
  projectFields,
} from "../services/contractAutofill.js";
import { verifyWebhook } from "../middleware/webhook.js";
import { webhookLimiter, dataLimiter } from "../middleware/rateLimits.js";
import { contractsSignedTotal } from "../services/metrics.js";
import { trackEvent } from "../services/posthog.js";
import { logger } from "../utils/logger.js";

const router = Router();

// Rate-limit every contracts endpoint (PDF gen, e-sign sends, DB writes).
router.use(dataLimiter);

const READ = ["admin", "manager", "estimator", "office", "office_staff", "sales_rep", "project_manager", "production_manager"];
const WRITE = ["admin", "manager", "estimator", "office", "office_staff", "sales_rep", "project_manager"];

function generateContractNumber(): string {
  const y = new Date().getFullYear();
  const rand = Math.floor(Math.random() * 90000) + 10000;
  return `C-${y}-${rand}`;
}

router.get("/", requireAuth, requireRole(...READ), async (req, res, next) => {
  try {
    const { limit, offset } = paginationSchema.parse(req.query);
    const [items, [{ count }]] = await Promise.all([
      db.select().from(schema.contracts).orderBy(desc(schema.contracts.created_at)).limit(limit).offset(offset),
      db.select({ count: sql<number>`count(*)::int` }).from(schema.contracts),
    ]);
    res.json({ items, total: count, limit, offset });
  } catch (e) {
    next(e);
  }
});

// ---- Contract templates (the eight Enix contracts) ------------------------
// Static, version-controlled. Listed BEFORE "/:id" so the literal path wins.
router.get("/templates", requireAuth, requireRole(...READ), (_req, res) => {
  res.json({ items: templateSummaries() });
});

router.get("/templates/:key", requireAuth, requireRole(...READ), (req, res, next) => {
  try {
    const tpl = getTemplate(String(req.params.key));
    if (!tpl) throw NotFound("Unknown contract template");
    res.json(tpl);
  } catch (e) {
    next(e);
  }
});

// Serve the source PDF for a template (preview). Path comes from the registry
// (allowlisted) — the URL key only selects a known template, never a raw path.
const TEMPLATES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../assets/contract-templates",
);
router.get("/templates/:key/pdf", requireAuth, requireRole(...READ), async (req, res, next) => {
  try {
    const tpl = getTemplate(String(req.params.key));
    if (!tpl) throw NotFound("Unknown contract template");
    const filename = path.basename(tpl.sourcePdf); // basename defeats traversal
    const abs = path.join(TEMPLATES_DIR, filename);
    if (!abs.startsWith(TEMPLATES_DIR + path.sep)) throw NotFound();
    const buf = await readFile(abs);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.end(buf);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return next(NotFound());
    next(e);
  }
});

// ---- Autofill preview: resolve a recipient's field values for a template ---
router.get(
  "/templates/:key/autofill/:type/:recipientId",
  requireAuth,
  requireRole(...READ),
  async (req, res, next) => {
    try {
      const tpl = getTemplate(String(req.params.key));
      if (!tpl) throw NotFound("Unknown contract template");
      const type = String(req.params.type);
      const recipientId = String(req.params.recipientId);
      if (type !== "customer" && type !== "lead") {
        throw BadRequest("recipient type must be 'customer' or 'lead'");
      }

      let values;
      if (type === "customer") {
        const [c] = await db
          .select()
          .from(schema.customers)
          .where(eq(schema.customers.id, recipientId))
          .limit(1);
        if (!c) throw NotFound("Customer not found");
        values = autofillFromCustomer(c);
      } else {
        const [l] = await db
          .select()
          .from(schema.leads)
          .where(eq(schema.leads.id, recipientId))
          .limit(1);
        if (!l) throw NotFound("Lead not found");
        values = autofillFromLead(l);
      }

      res.json({ field_values: projectFields(tpl, values) });
    } catch (e) {
      next(e);
    }
  },
);

// ---- Create a contract from a template (with optional recipient autofill) --
router.post("/from-template", requireAuth, requireRole(...WRITE), async (req, res, next) => {
  try {
    const data = createContractFromTemplateSchema.parse(req.body);
    const tpl = getTemplate(data.template_key);
    if (!tpl) throw BadRequest("Unknown contract template");

    // Resolve autofill from the recipient (server-authoritative), then overlay
    // any explicit field_values the client sent (manual edits win).
    let autofilled: Record<string, string> = {};
    let customer_id: string | null = null;
    let lead_id: string | null = null;
    let recipientName: string | undefined;
    let recipientEmail: string | undefined;
    let recipientPhone: string | undefined;
    let recipientAddress: string | undefined;

    if (data.recipient_type === "customer" && data.recipient_id) {
      const [c] = await db
        .select()
        .from(schema.customers)
        .where(eq(schema.customers.id, data.recipient_id))
        .limit(1);
      if (!c) throw BadRequest("Customer not found");
      customer_id = c.id;
      autofilled = projectFields(tpl, autofillFromCustomer(c));
      recipientName = c.name ?? undefined;
      recipientEmail = c.email ?? undefined;
      recipientPhone = c.phone ?? undefined;
      recipientAddress = c.property_address ?? undefined;
    } else if (data.recipient_type === "lead" && data.recipient_id) {
      const [l] = await db
        .select()
        .from(schema.leads)
        .where(eq(schema.leads.id, data.recipient_id))
        .limit(1);
      if (!l) throw BadRequest("Lead not found");
      lead_id = l.id;
      const af = autofillFromLead(l);
      autofilled = projectFields(tpl, af);
      recipientName = af.name || undefined;
      recipientEmail = l.email ?? undefined;
      recipientPhone = l.phone ?? undefined;
      recipientAddress = l.address ?? undefined;
    }

    const field_values: Record<string, string> = {
      ...autofilled,
      ...(data.field_values ?? {}),
    };

    // Derive summary columns from field values where present.
    const summaryName =
      field_values.customer_name ||
      field_values.owner_name ||
      field_values.client_name ||
      field_values.project_name ||
      recipientName ||
      "";
    const summaryEmail = field_values.customer_email || recipientEmail || "";
    const summaryPhone =
      field_values.customer_phone || field_values.owner_phone || recipientPhone || "";
    const summaryAddress =
      field_values.customer_address ||
      field_values.owner_address ||
      field_values.address ||
      recipientAddress ||
      "";

    let contract_number = generateContractNumber();
    for (let i = 0; i < 5; i++) {
      const [existing] = await db
        .select({ id: schema.contracts.id })
        .from(schema.contracts)
        .where(eq(schema.contracts.contract_number, contract_number))
        .limit(1);
      if (!existing) break;
      contract_number = generateContractNumber();
    }

    const [item] = await db
      .insert(schema.contracts)
      .values({
        contract_number,
        title: data.title || tpl.name,
        customer_id: customer_id ?? undefined,
        customer_name: summaryName || undefined,
        customer_email: summaryEmail || undefined,
        customer_phone: summaryPhone || undefined,
        property_address: summaryAddress || undefined,
        job_id: data.job_id ?? undefined,
        estimate_id: data.estimate_id ?? undefined,
        contract_price: data.contract_price != null ? String(data.contract_price) : undefined,
        status: "draft",
        body_content: {
          template_key: tpl.key,
          template_name: tpl.name,
          category: tpl.category,
          attaches_page_2_terms: tpl.attachesPage2Terms,
          recipient_type: data.recipient_type,
          recipient_id: data.recipient_id ?? null,
          lead_id,
          fields: field_values,
        },
      })
      .returning();

    trackEvent(req.user!.sub, "contract_created", {
      template_key: tpl.key,
      recipient_type: data.recipient_type,
    });
    res.status(201).json(item);
  } catch (e) {
    next(e);
  }
});

router.get("/:id", requireAuth, requireRole(...READ), async (req, res, next) => {
  try {
    const [item] = await db.select().from(schema.contracts).where(eq(schema.contracts.id, String(req.params.id))).limit(1);
    if (!item) throw NotFound();
    res.json(item);
  } catch (e) {
    next(e);
  }
});

router.post("/", requireAuth, requireRole(...WRITE), async (req, res, next) => {
  try {
    const data = createContractSchema.parse(req.body);
    let contract_number = generateContractNumber();
    for (let i = 0; i < 5; i++) {
      const [existing] = await db
        .select({ id: schema.contracts.id })
        .from(schema.contracts)
        .where(eq(schema.contracts.contract_number, contract_number))
        .limit(1);
      if (!existing) break;
      contract_number = generateContractNumber();
    }
    const insertValues: any = { ...data, contract_number, created_by: req.user!.sub };
    if (data.start_date) insertValues.start_date = new Date(data.start_date);
    if (data.end_date) insertValues.end_date = new Date(data.end_date);
    const [item] = await db.insert(schema.contracts).values(insertValues).returning();
    res.status(201).json(item);
  } catch (e) {
    next(e);
  }
});

router.patch("/:id", requireAuth, requireRole(...WRITE), async (req, res, next) => {
  try {
    const data = updateContractSchema.parse(req.body);
    const update: any = { ...data, updated_at: new Date() };
    if (data.start_date) update.start_date = new Date(data.start_date);
    if (data.end_date) update.end_date = new Date(data.end_date);
    const [item] = await db
      .update(schema.contracts)
      .set(update)
      .where(eq(schema.contracts.id, String(req.params.id)))
      .returning();
    if (!item) throw NotFound();
    res.json(item);
  } catch (e) {
    next(e);
  }
});

// ---- Edit the autofilled field values of a template-based contract --------
router.patch("/:id/fields", requireAuth, requireRole(...WRITE), async (req, res, next) => {
  try {
    const data = updateContractFieldsSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(schema.contracts)
      .where(eq(schema.contracts.id, String(req.params.id)))
      .limit(1);
    if (!existing) throw NotFound();

    const prevBody = (existing.body_content ?? {}) as Record<string, unknown>;
    const prevFields = (prevBody.fields ?? {}) as Record<string, string>;
    const mergedFields = { ...prevFields, ...data.field_values };

    const update: any = {
      body_content: { ...prevBody, fields: mergedFields },
      updated_at: new Date(),
    };
    if (data.title != null) update.title = data.title;
    if (data.contract_price != null) update.contract_price = String(data.contract_price);
    // Keep summary columns in sync with edited field values.
    const n =
      mergedFields.customer_name ||
      mergedFields.owner_name ||
      mergedFields.client_name ||
      mergedFields.project_name;
    if (n) update.customer_name = n;
    const em = mergedFields.customer_email;
    if (em) update.customer_email = em;

    const [item] = await db
      .update(schema.contracts)
      .set(update)
      .where(eq(schema.contracts.id, String(req.params.id)))
      .returning();
    res.json(item);
  } catch (e) {
    next(e);
  }
});

router.delete("/:id", requireAuth, requireRole("admin"), async (req, res, next) => {
  try {
    const result = await db.delete(schema.contracts).where(eq(schema.contracts.id, String(req.params.id))).returning();
    if (!result.length) throw NotFound();
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

// ---------------------------------------------------------------------------
// Documenso — send for signature
// ---------------------------------------------------------------------------
async function renderContractPdf(contract: any): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([612, 792]); // letter

  let y = 740;
  page.drawText("ENIX EXTERIORS — CONTRACT", { x: 50, y, size: 18, font: fontBold, color: rgb(0.06, 0.16, 0.26) });
  y -= 30;
  page.drawText(`Contract #: ${contract.contract_number ?? ""}`, { x: 50, y, size: 11, font });
  y -= 16;
  page.drawText(`Customer: ${contract.customer_name ?? ""}`, { x: 50, y, size: 11, font });
  y -= 16;
  if (contract.property_address) {
    page.drawText(`Property: ${contract.property_address}`, { x: 50, y, size: 11, font });
    y -= 16;
  }
  page.drawText(`Contract price: $${Number(contract.contract_price ?? contract.contract_value ?? 0).toLocaleString()}`, {
    x: 50,
    y,
    size: 11,
    font,
  });
  y -= 30;

  const terms = (contract.terms as string | null) ?? "";
  if (terms) {
    page.drawText("Terms:", { x: 50, y, size: 12, font: fontBold });
    y -= 18;
    const lines = wrap(terms, 90);
    for (const line of lines) {
      if (y < 200) break;
      page.drawText(line, { x: 50, y, size: 10, font });
      y -= 14;
    }
  }

  // Visible signature lines. Documenso places SIGNATURE/DATE fields by
  // coordinate (see documenso.fieldsForSigner) lined up with these.
  y = 160;
  page.drawText("Customer signature:", { x: 50, y, size: 10, font: fontBold });
  page.drawText("__________________________", { x: 200, y: y - 2, size: 10, font });
  page.drawText("Date: ____________", { x: 400, y, size: 10, font });
  y -= 60;
  page.drawText("Enix Exteriors representative:", { x: 50, y, size: 10, font: fontBold });
  page.drawText("__________________________", { x: 230, y: y - 2, size: 10, font });
  page.drawText("Date: ____________", { x: 400, y, size: 10, font });

  return pdf.save();
}

function wrap(text: string, perLine: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      if ((line + " " + word).trim().length > perLine) {
        out.push(line);
        line = word;
      } else line = (line + " " + word).trim();
    }
    if (line) out.push(line);
  }
  return out;
}

router.post("/:id/send-for-signature", requireAuth, requireRole(...WRITE), async (req, res, next) => {
  try {
    const data = sendContractSchema.parse(req.body);
    const [contract] = await db.select().from(schema.contracts).where(eq(schema.contracts.id, String(req.params.id))).limit(1);
    if (!contract) throw NotFound();
    if (!data.signer_email) throw BadRequest("signer_email required");

    const pdfBytes = await renderContractPdf(contract);
    const documentBase64 = Buffer.from(pdfBytes).toString("base64");

    // Best-effort: persist the generated PDF to R2 under the tenant prefix.
    // A storage outage must never block sending a contract for signature.
    let documentKey: string | undefined;
    const tenantId = req.user?.tenant_id;
    if (tenantId) {
      try {
        const key = storage.buildKey(tenantId, "contracts", contract.id, `Contract-${contract.contract_number}.pdf`);
        await storage.uploadPdf(key, pdfBytes, "application/pdf");
        documentKey = key;
      } catch (err) {
        logger.warn({ err, contractId: contract.id }, "contract PDF upload to R2 failed (non-blocking)");
      }
    }

    const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol;
    const host = req.get("host");
    const webhookUrl = `${proto}://${host}/api/contracts/documenso-webhook`;

    const signers = [
      { email: data.signer_email, name: data.signer_name, recipientId: "1" },
    ];
    if (data.cc_business_email && data.cc_business_name) {
      signers.push({ email: data.cc_business_email, name: data.cc_business_name, recipientId: "2" });
    }

    const env = await documensoService.sendEnvelope({
      documentBase64,
      documentName: `Contract-${contract.contract_number}.pdf`,
      emailSubject: data.subject ?? `Contract ${contract.contract_number} — Enix Exteriors`,
      emailMessage: data.message,
      signers,
      webhookUrl,
    });

    const [updated] = await db
      .update(schema.contracts)
      .set({
        documenso_document_id: env.envelopeId,
        documenso_status: env.status,
        documenso_last_event_at: new Date(),
        ...(documentKey ? { document_key: documentKey } : {}),
        status: "pending_signature",
        updated_at: new Date(),
      })
      .where(eq(schema.contracts.id, contract.id))
      .returning();

    trackEvent(req.user!.sub, "contract_sent", { contract_id: contract.id });
    res.json(updated);
  } catch (e) {
    next(e);
  }
});

router.get("/:id/signature-status", requireAuth, requireRole(...READ), async (req, res, next) => {
  try {
    const [contract] = await db.select().from(schema.contracts).where(eq(schema.contracts.id, String(req.params.id))).limit(1);
    if (!contract) throw NotFound();
    if (!contract.documenso_document_id) throw BadRequest("Contract has not been sent for signature");
    const status = await documensoService.getEnvelopeStatus(contract.documenso_document_id);
    res.json(status);
  } catch (e) {
    next(e);
  }
});

// Documenso webhook — public endpoint, secret-verified via X-Documenso-Secret.
// Idempotency + rate limiting via the Phase 3 webhook infrastructure. The
// global express.json parser already stashed req.rawBody for verification.
router.post(
  "/documenso-webhook",
  webhookLimiter,
  verifyWebhook({
    provider: "documenso",
    verifyFn: (raw, req) => documensoService.verifyWebhookHmac(raw, req.header("x-documenso-secret")),
    eventIdFn: (req) => {
      const body = req.body as { event?: string; payload?: { id?: string | number } };
      const docId = body?.payload?.id;
      const evt = body?.event ?? "";
      // event_id must be unique per delivered event: combine document id + event.
      return docId !== undefined ? `${docId}:${evt}` : "";
    },
  }),
  async (req, res, next) => {
    try {
      const body = req.body as {
        event?: string;
        payload?: { id?: string | number; status?: string; completedAt?: string };
      };
      const documentId = body?.payload?.id;
      const event = body?.event ?? "";
      const status = body?.payload?.status ?? event ?? "unknown";

      if (documentId !== undefined && documentId !== null) {
        const update: Record<string, unknown> = {
          documenso_status: status,
          documenso_last_event_at: new Date(),
        };
        const isCompleted =
          event === "DOCUMENT_COMPLETED" || String(status).toUpperCase() === "COMPLETED";
        if (isCompleted) {
          update.signed = true;
          update.signed_at = body?.payload?.completedAt ? new Date(body.payload.completedAt) : new Date();
          update.status = "signed";
        }
        const result = await db
          .update(schema.contracts)
          .set(update)
          .where(eq(schema.contracts.documenso_document_id, String(documentId)))
          .returning({ id: schema.contracts.id });
        if (isCompleted && result.length > 0) {
          contractsSignedTotal.inc();
          trackEvent("system", "contract_signed", { contract_id: result[0].id, document_id: String(documentId) });
        }
        logger.info({ documentId: String(documentId), status, event }, "documenso webhook applied");
      }
      res.json({ received: true });
    } catch (e) {
      next(e);
    }
  },
);

export default router;
