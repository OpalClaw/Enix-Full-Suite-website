// =============================================================================
// Material estimator — deterministic quantity correctness
// =============================================================================
// A wrong calc here becomes a wrong order and real financial loss, so the
// estimator is asserted against a hand-computed sample to exact quantities.
// =============================================================================
import { describe, expect, it } from "vitest";
import { estimateMaterials } from "../../src/services/materialEstimator.js";

const SAMPLE = {
  squares: 25,
  ridge_lf: 40,
  hip_lf: 20,
  valley_lf: 30,
  eave_lf: 120,
  rake_lf: 80,
  flashing_lf: 25,
  step_flashing_lf: 15,
};

// Hand-computed at the default 10% waste factor.
const EXPECTED: Record<string, number> = {
  "Architectural shingles": 83, // ceil(25*1.1*3) = ceil(82.5)
  "Starter strip": 2, // ceil((120+80)/100)
  "Hip & ridge cap": 3, // ceil((40+20)/25) = ceil(2.4)
  "Synthetic underlayment": 3, // ceil(25*100*1.1/1000) = ceil(2.75)
  "Ice & water shield": 3, // ceil((30+120)*3/200) = ceil(2.25)
  "Drip edge": 20, // ceil((120+80)/10)
  Flashing: 4, // ceil((25+15)/10)
  "Roofing coil nails": 2, // ceil(27.5*320/7200) = ceil(1.22)
  "Plastic cap nails": 2, // ceil(27.5*60/1000) = ceil(1.65)
  "Pipe boot flashing": 3,
  "Roofing cement": 2,
};

describe("estimateMaterials — exact quantities", () => {
  it("matches the hand-computed bill of materials for the sample", () => {
    const lines = estimateMaterials(SAMPLE);
    const byName = Object.fromEntries(lines.map((l) => [l.name, l.quantity]));
    for (const [name, qty] of Object.entries(EXPECTED)) {
      expect(byName[name], `quantity for ${name}`).toBe(qty);
    }
    expect(lines.length).toBe(Object.keys(EXPECTED).length);
  });

  it("is deterministic (same input -> identical output)", () => {
    expect(estimateMaterials(SAMPLE)).toEqual(estimateMaterials(SAMPLE));
  });

  it("applies a higher waste factor to area-based materials only", () => {
    const lines = estimateMaterials(SAMPLE, { wasteFactor: 0.2 });
    const shingles = lines.find((l) => l.name === "Architectural shingles");
    // ceil(25*1.2*3) = ceil(90) = 90
    expect(shingles?.quantity).toBe(90);
    // Drip edge is linear, unaffected by waste.
    const drip = lines.find((l) => l.name === "Drip edge");
    expect(drip?.quantity).toBe(20);
  });

  it("returns an empty bill for zero/empty measurements", () => {
    expect(estimateMaterials({})).toEqual([]);
    expect(estimateMaterials({ squares: 0 } as never)).toEqual([]);
  });

  it("clamps negative/NaN measurements to zero (no negative quantities)", () => {
    const lines = estimateMaterials({
      squares: -10,
      eave_lf: Number.NaN,
      rake_lf: 80,
    } as never);
    for (const l of lines) expect(l.quantity).toBeGreaterThan(0);
    // squares clamped to 0 -> no shingles line.
    expect(lines.find((l) => l.name === "Architectural shingles")).toBeUndefined();
  });
});
