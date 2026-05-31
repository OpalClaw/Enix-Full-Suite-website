// =============================================================================
// Material estimator — pure, deterministic roof-measurement → bill of materials
// =============================================================================
// Converts a set of roof measurements into purchasable material quantities.
// PURE FUNCTION: no I/O, no clock, no randomness — same input always yields the
// same output, so it is fully unit-testable and safe to drive a financial order
// pipeline. Area-based materials receive the waste factor; linear/discrete
// materials are rounded UP to whole purchasable units.
//
// This is the calculation that, if wrong, produces a wrong order and real
// financial loss. It is therefore deliberately explicit, constant-driven, and
// exhaustively tested (see tests/unit/materialEstimator.test.ts).
// =============================================================================
import { ROOFING_DEFAULTS, MATERIAL_CATEGORY } from "../config/roofingConstants.js";

export interface RoofMeasurements {
  /** Total roof area in roofing squares (1 square = 100 sqft). */
  squares: number;
  ridge_lf: number;
  hip_lf: number;
  valley_lf: number;
  eave_lf: number;
  rake_lf: number;
  flashing_lf: number;
  step_flashing_lf: number;
}

export interface EstimatorOptions {
  /** Waste factor as a fraction (0.10 = 10%). Defaults to ROOFING_DEFAULTS. */
  wasteFactor?: number;
}

export interface MaterialLine {
  category: string;
  name: string;
  quantity: number;
  unit: string;
  sku?: string;
}

const ZERO_MEASUREMENTS: RoofMeasurements = {
  squares: 0,
  ridge_lf: 0,
  hip_lf: 0,
  valley_lf: 0,
  eave_lf: 0,
  rake_lf: 0,
  flashing_lf: 0,
  step_flashing_lf: 0,
};

/** Round up to a whole purchasable unit; never returns negative. */
function ceilUnits(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.ceil(value);
}

/** Clamp a measurement to a non-negative finite number. */
function clamp(n: number | undefined): number {
  if (n == null || !Number.isFinite(n) || n < 0) return 0;
  return n;
}

function normalize(input: Partial<RoofMeasurements>): RoofMeasurements {
  return {
    squares: clamp(input.squares),
    ridge_lf: clamp(input.ridge_lf),
    hip_lf: clamp(input.hip_lf),
    valley_lf: clamp(input.valley_lf),
    eave_lf: clamp(input.eave_lf),
    rake_lf: clamp(input.rake_lf),
    flashing_lf: clamp(input.flashing_lf),
    step_flashing_lf: clamp(input.step_flashing_lf),
  };
}

/**
 * Compute a bill of materials from roof measurements.
 *
 * Deterministic. Area-based materials (field shingles, underlayment) get the
 * waste factor applied; linear and discrete materials are rounded up to whole
 * purchasable units. Lines that compute to zero quantity are omitted.
 */
export function estimateMaterials(
  input: Partial<RoofMeasurements>,
  opts: EstimatorOptions = {},
): MaterialLine[] {
  const m = normalize({ ...ZERO_MEASUREMENTS, ...input });
  const C = ROOFING_DEFAULTS;
  const waste =
    opts.wasteFactor != null && Number.isFinite(opts.wasteFactor) && opts.wasteFactor >= 0
      ? opts.wasteFactor
      : C.DEFAULT_WASTE_FACTOR;

  const lines: MaterialLine[] = [];

  // ---- Field shingles (area-based, waste applied) ----
  const squaresWithWaste = m.squares * (1 + waste);
  const shingleBundles = ceilUnits(squaresWithWaste * C.SHINGLE_BUNDLES_PER_SQUARE);
  if (shingleBundles > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.SHINGLES,
      name: "Architectural shingles",
      quantity: shingleBundles,
      unit: "bundle",
    });
  }

  // ---- Starter strip (eave + rake linear feet) ----
  const starterLf = m.eave_lf + m.rake_lf;
  const starterCartons = ceilUnits(starterLf / C.STARTER_LF_PER_CARTON);
  if (starterCartons > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.STARTER,
      name: "Starter strip",
      quantity: starterCartons,
      unit: "carton",
    });
  }

  // ---- Hip & ridge cap (ridge + hip linear feet) ----
  const ridgeCapLf = m.ridge_lf + m.hip_lf;
  const ridgeCapBundles = ceilUnits(ridgeCapLf / C.RIDGE_CAP_LF_PER_BUNDLE);
  if (ridgeCapBundles > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.RIDGE_CAP,
      name: "Hip & ridge cap",
      quantity: ridgeCapBundles,
      unit: "bundle",
    });
  }

  // ---- Synthetic underlayment (area-based, waste applied) ----
  const underlaymentSqft = m.squares * C.SQFT_PER_SQUARE * (1 + waste);
  const underlaymentRolls = ceilUnits(underlaymentSqft / C.UNDERLAYMENT_SQFT_PER_ROLL);
  if (underlaymentRolls > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.UNDERLAYMENT,
      name: "Synthetic underlayment",
      quantity: underlaymentRolls,
      unit: "roll",
    });
  }

  // ---- Ice & water shield (valleys + eaves: 3ft course along each lf) ----
  const iceWaterSqft = (m.valley_lf + m.eave_lf) * 3;
  const iceWaterRolls = ceilUnits(iceWaterSqft / C.ICE_WATER_SQFT_PER_ROLL);
  if (iceWaterRolls > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.ICE_WATER,
      name: "Ice & water shield",
      quantity: iceWaterRolls,
      unit: "roll",
    });
  }

  // ---- Drip edge (eave + rake linear feet) ----
  const dripEdgeLf = m.eave_lf + m.rake_lf;
  const dripEdgePieces = ceilUnits(dripEdgeLf / C.DRIP_EDGE_LF_PER_PIECE);
  if (dripEdgePieces > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.DRIP_EDGE,
      name: "Drip edge",
      quantity: dripEdgePieces,
      unit: "piece",
    });
  }

  // ---- Flashing (wall + step flashing linear feet, 10ft pieces) ----
  const flashingLf = m.flashing_lf + m.step_flashing_lf;
  const flashingPieces = ceilUnits(flashingLf / C.DRIP_EDGE_LF_PER_PIECE);
  if (flashingPieces > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.FLASHING,
      name: "Flashing",
      quantity: flashingPieces,
      unit: "piece",
    });
  }

  // ---- Coil nails (field shingles, waste applied via squaresWithWaste) ----
  const nailBoxes = ceilUnits((squaresWithWaste * C.NAILS_PER_SQUARE) / C.NAILS_PER_BOX);
  if (nailBoxes > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.NAILS,
      name: "Roofing coil nails",
      quantity: nailBoxes,
      unit: "box",
    });
  }

  // ---- Cap nails (underlayment fastening) ----
  const capNailBoxes = ceilUnits((squaresWithWaste * C.CAP_NAILS_PER_SQUARE) / C.CAP_NAILS_PER_BOX);
  if (capNailBoxes > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.NAILS,
      name: "Plastic cap nails",
      quantity: capNailBoxes,
      unit: "box",
    });
  }

  // ---- Accessories (only when there is real roof area) ----
  if (m.squares > 0) {
    lines.push({
      category: MATERIAL_CATEGORY.ACCESSORIES,
      name: "Pipe boot flashing",
      quantity: C.DEFAULT_PIPE_BOOTS,
      unit: "each",
    });
    lines.push({
      category: MATERIAL_CATEGORY.ACCESSORIES,
      name: "Roofing cement",
      quantity: C.ROOF_CEMENT_TUBES_BASE,
      unit: "tube",
    });
  }

  return lines;
}
