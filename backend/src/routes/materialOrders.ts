// =============================================================================
// Material order pipeline  (mounted at /api/jobs)
// =============================================================================
// Wires the EagleView → materials → ABC Supply ordering bridge:
//
//   POST /api/jobs/:jobId/material-order/draft    (WRITE roles)
//       job -> latest estimate(job_id) -> eagleview_reports(estimate_id),
//       preferring measurement_data when present. Runs the deterministic
//       estimator, cross-references the ABC Supply catalog + pricing for real
//       SKUs/prices, persists DRAFT material rows. NEVER places an order.
//
//   POST /api/jobs/:jobId/material-order/confirm  (ADMIN + MANAGER ONLY)
//       Takes the reviewed line items, calls abcSupply.placeOrder, stamps the
//       material rows ordered, increments the metric, emails the office.
//
// The draft/confirm split + manager-only confirm is the FINANCIAL SAFETY GATE:
// a draft can never spend money; only an admin/manager can place a real order.
// =============================================================================
import { Router } from "express";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { requireAuth, requireRole } from "../auth/middleware.js";
import { NotFound, BadRequest } from "../utils/errors.js";
import { logger } from "../utils/logger.js";
import {
  estimateMaterials,
  type RoofMeasurements,
  type MaterialLine,
} from "../services/materialEstimator.js";
import * as abcSupply from "../services/abcSupply.js";
import * as airtable from "../services/airtable.js";
import { sendEmail } from "../services/email.js";
import { materialOrdersPlacedTotal } from "../services/metrics.js";
import { trackEvent } from "../services/posthog.js";
import { ROOFING_DEFAULTS } from "../config/roofingConstants.js";
import { dataLimiter } from "../middleware/rateLimits.js";

const router = Router();

// Rate-limit the order pipeline (draft + the financial confirm gate).
router.use(dataLimiter);

// Roles allowed to DRAFT (per Phase 7 spec). Confirm is admin/manager ONLY.
const WRITE = [
  "admin",
  "manager",
  "estimator",
  "office_staff",
  "project_manager",
  "production_manager",
];

const confirmSchema = z.object({
  line_items: z
    .array(
      z.object({
        sku: z.string().min(1).max(100),
        qty: z.number().int().positive(),
        name: z.string().max(200).optional(),
        unit: z.string().max(50).optional(),
        unit_cost: z.number().nonnegative().optional(),
        category: z.string().max(50).optional(),
      }),
    )
    .min(1, "at least one line item is required"),
  delivery_address: z.string().max(500).optional(),
  delivery_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "delivery_date must be YYYY-MM-DD")
    .optional(),
  purchase_order_number: z.string().max(100).optional(),
});

function toNum(v: unknown): number {
  const n = typeof v === "string" ? parseFloat(v) : (v as number);
  return Number.isFinite(n) ? (n as number) : 0;
}

/**
 * Resolve a job's roof measurements via:
 *   job -> estimates(job_id) -> eagleview_reports(estimate_id)
 * preferring measurement_data(estimate_id) when present, else parsing the
 * eagleview report_data. Returns null if no EagleView report exists.
 */
async function resolveMeasurements(
  jobId: string,
): Promise<{ measurements: RoofMeasurements; estimateId: string } | null> {
  // All estimates for the job, newest first.
  const estimates = await db
    .select({ id: schema.estimates.id })
    .from(schema.estimates)
    .where(eq(schema.estimates.job_id, jobId))
    .orderBy(desc(schema.estimates.created_at));
  if (estimates.length === 0) return null;

  const estimateIds = estimates.map((e) => e.id);

  // Latest EagleView report across this job's estimates.
  const reports = await db
    .select()
    .from(schema.eagleview_reports)
    .where(inArray(schema.eagleview_reports.estimate_id, estimateIds))
    .orderBy(desc(schema.eagleview_reports.created_at));
  if (reports.length === 0) return null;

  const report = reports[0];
  const estimateId = report.estimate_id as string;

  // Prefer structured measurement_data for that estimate.
  const [md] = await db
    .select()
    .from(schema.measurement_data)
    .where(eq(schema.measurement_data.estimate_id, estimateId))
    .limit(1);

  if (md) {
    return {
      estimateId,
      measurements: {
        squares: toNum(md.total_roof_squares),
        ridge_lf: toNum(md.ridge_length_lf),
        hip_lf: toNum(md.hip_length_lf),
        valley_lf: toNum(md.valley_length_lf),
        eave_lf: toNum(md.eave_length_lf),
        rake_lf: toNum(md.rake_length_lf),
        flashing_lf: toNum(md.flashing_length_lf),
        step_flashing_lf: toNum(md.step_flashing_lf),
      },
    };
  }

  // Fall back to parsing the raw EagleView report payload.
  const d = (report.report_data ?? {}) as Record<string, unknown>;
  return {
    estimateId,
    measurements: {
      squares: toNum(d.total_roof_squares ?? d.squares),
      ridge_lf: toNum(d.ridge_length_lf ?? d.ridge_lf),
      hip_lf: toNum(d.hip_length_lf ?? d.hip_lf),
      valley_lf: toNum(d.valley_length_lf ?? d.valley_lf),
      eave_lf: toNum(d.eave_length_lf ?? d.eave_lf),
      rake_lf: toNum(d.rake_length_lf ?? d.rake_lf),
      flashing_lf: toNum(d.flashing_length_lf ?? d.flashing_lf),
      step_flashing_lf: toNum(d.step_flashing_lf),
    },
  };
}

/** Resolve the effective waste factor: roof_estimate_settings override or default. */
async function resolveWasteFactor(): Promise<number> {
  const [row] = await db
    .select()
    .from(schema.roof_estimate_settings)
    .where(eq(schema.roof_estimate_settings.key, "waste_factor"))
    .limit(1);
  if (!row) return ROOFING_DEFAULTS.DEFAULT_WASTE_FACTOR;
  const v = row.value;
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : ROOFING_DEFAULTS.DEFAULT_WASTE_FACTOR;
}

// ---- DRAFT: never places an order -----------------------------------------
router.post(
  "/:jobId/material-order/draft",
  requireAuth,
  requireRole(...WRITE),
  async (req, res, next) => {
    try {
      const jobId = String(req.params.jobId);
      const [job] = await db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, jobId))
        .limit(1);
      if (!job) throw NotFound("Job not found");

      const resolved = await resolveMeasurements(jobId);
      if (!resolved) throw NotFound("No EagleView report found for this job");

      const wasteFactor = await resolveWasteFactor();
      const estimated = estimateMaterials(resolved.measurements, { wasteFactor });
      if (estimated.length === 0) {
        throw BadRequest("Measurements produced no materials (zero roof area)");
      }

      // Cross-reference ABC Supply catalog + pricing for real SKUs/prices.
      // Best-effort: if the integration is unconfigured/unreachable, we still
      // return a usable draft without SKUs rather than failing the whole draft.
      const enriched = await enrichWithCatalog(estimated);

      // Persist draft material rows (replace any existing draft rows for the job).
      await db
        .delete(schema.materials)
        .where(
          and(eq(schema.materials.job_id, jobId), eq(schema.materials.order_status, "draft")),
        );

      const rows = enriched.map((l) => ({
        job_id: jobId,
        name: l.name,
        quantity: String(l.quantity),
        unit: l.unit,
        unit_cost: l.unit_cost != null ? String(l.unit_cost) : null,
        order_status: "draft" as const,
      }));
      if (rows.length > 0) {
        await db.insert(schema.materials).values(rows);
      }

      trackEvent(req.user!.sub, "material_order_drafted", { job_id: jobId, line_count: rows.length });

      res.status(201).json({
        job_id: jobId,
        estimate_id: resolved.estimateId,
        measurements: resolved.measurements,
        waste_factor: wasteFactor,
        line_items: enriched,
        status: "draft",
      });
    } catch (e) {
      next(e);
    }
  },
);

/** Attach real SKUs + prices from ABC Supply when available; never throws. */
async function enrichWithCatalog(
  lines: MaterialLine[],
): Promise<Array<MaterialLine & { unit_cost?: number }>> {
  try {
    const catalog = await abcSupply.listCatalog();
    const byCategory = new Map<string, (typeof catalog)[number]>();
    for (const item of catalog) {
      if (item.category && !byCategory.has(item.category)) byCategory.set(item.category, item);
    }
    const matched = lines.map((l) => {
      const hit = byCategory.get(l.category);
      return hit ? { ...l, sku: hit.sku } : { ...l };
    });

    const skus = matched.map((l) => l.sku).filter((s): s is string => !!s);
    const pricing = skus.length > 0 ? await abcSupply.getPricing(skus) : {};
    return matched.map((l) => ({
      ...l,
      unit_cost: l.sku ? pricing[l.sku] : undefined,
    }));
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "ABC Supply enrichment unavailable; draft without SKUs");
    return lines.map((l) => ({ ...l }));
  }
}

// ---- CONFIRM: admin + manager ONLY; places the real order ------------------
router.post(
  "/:jobId/material-order/confirm",
  requireAuth,
  requireRole("admin", "manager"),
  async (req, res, next) => {
    try {
      const jobId = String(req.params.jobId);
      const body = confirmSchema.parse(req.body);

      const [job] = await db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, jobId))
        .limit(1);
      if (!job) throw NotFound("Job not found");

      const order = await abcSupply.placeOrder({
        job_id: jobId,
        line_items: body.line_items.map((l) => ({ sku: l.sku, qty: l.qty })),
        delivery_address: body.delivery_address,
        delivery_date: body.delivery_date,
        purchase_order_number: body.purchase_order_number,
      });

      // Stamp the job's draft material rows as ordered.
      await db
        .update(schema.materials)
        .set({
          abc_supply_order_id: order.order_id,
          order_status: "ordered",
          ordered_at: new Date(),
        })
        .where(
          and(eq(schema.materials.job_id, jobId), eq(schema.materials.order_status, "draft")),
        );

      materialOrdersPlacedTotal.inc();

      trackEvent(req.user!.sub, "material_order_placed", { job_id: jobId, order_id: order.order_id });

      airtable
        .syncMaterialOrder({
          id: jobId,
          job_id: jobId,
          abc_supply_order_id: order.order_id,
          order_status: "ordered",
          metadata: {},
        })
        .catch((e) => logger.warn({ err: (e as Error).message, jobId }, "airtable material-order sync failed"));

      // Notify the office (best-effort; never blocks the order response).
      sendEmail({
        to: job.customer_email ?? "office@enixexteriors.com",
        subject: `Material order placed — job ${job.job_number}`,
        text: `ABC Supply order ${order.order_id} (status: ${order.status}) was placed for job ${job.job_number}.`,
      }).catch((e) => logger.warn({ err: (e as Error).message }, "order email failed"));

      res.status(201).json({
        job_id: jobId,
        order_id: order.order_id,
        status: order.status,
        line_items: body.line_items,
      });
    } catch (e) {
      next(e);
    }
  },
);

export default router;
