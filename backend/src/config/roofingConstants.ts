// =============================================================================
// Roofing material constants (named defaults — NO magic numbers elsewhere)
// =============================================================================
// Every value below is a DEFAULT. Production overrides come from:
//   • waste_factors(material_category, factor_percent)   — per-category waste
//   • roof_estimate_settings(key, value)                 — any scalar override
// resolved at runtime in the material-order route before calling the estimator.
//
// Units are explicit in each field name and comment. These reflect standard
// asphalt-shingle (architectural) roofing practice; adjust via the override
// tables rather than editing this file for a single job.
// =============================================================================

/** Coverage / packaging constants for asphalt-shingle roofing. */
export const ROOFING_DEFAULTS = {
  /** Field shingles: bundles required to cover one roofing square (100 sqft). */
  SHINGLE_BUNDLES_PER_SQUARE: 3,

  /** Starter strip: linear feet of coverage per carton. */
  STARTER_LF_PER_CARTON: 100,

  /** Hip & ridge cap: linear feet of coverage per bundle. */
  RIDGE_CAP_LF_PER_BUNDLE: 25,

  /** Synthetic underlayment: square feet of coverage per roll (10 sq). */
  UNDERLAYMENT_SQFT_PER_ROLL: 1000,

  /** Ice & water shield: square feet of coverage per roll (2 sq). */
  ICE_WATER_SQFT_PER_ROLL: 200,

  /** Drip edge: linear feet per stick/piece. */
  DRIP_EDGE_LF_PER_PIECE: 10,

  /** Roofing nails: count consumed per roofing square of field shingles. */
  NAILS_PER_SQUARE: 320,

  /** Coil nails packaged per box. */
  NAILS_PER_BOX: 7200,

  /** Plastic cap nails (underlayment) per square. */
  CAP_NAILS_PER_SQUARE: 60,

  /** Cap nails per box. */
  CAP_NAILS_PER_BOX: 1000,

  /** Pipe/boot flashings assumed per job when not otherwise specified. */
  DEFAULT_PIPE_BOOTS: 3,

  /** Roofing cement: tubes per job baseline. */
  ROOF_CEMENT_TUBES_BASE: 2,

  /** Square feet in one roofing "square". */
  SQFT_PER_SQUARE: 100,

  /** Default waste factor applied to area-based materials (0.10 = 10%). */
  DEFAULT_WASTE_FACTOR: 0.1,
} as const;

/** Material category keys used for per-category waste overrides + grouping. */
export const MATERIAL_CATEGORY = {
  SHINGLES: "shingles",
  STARTER: "starter",
  RIDGE_CAP: "ridge_cap",
  UNDERLAYMENT: "underlayment",
  ICE_WATER: "ice_water",
  DRIP_EDGE: "drip_edge",
  FLASHING: "flashing",
  NAILS: "nails",
  ACCESSORIES: "accessories",
} as const;

export type MaterialCategory =
  (typeof MATERIAL_CATEGORY)[keyof typeof MATERIAL_CATEGORY];
