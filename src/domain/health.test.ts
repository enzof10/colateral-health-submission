import { describe, expect, it } from "vitest";
import { computeHealth } from "./health";
import type { HealthInput, Status } from "./types";

// ---------------------------------------------------------------------------
// Shared fixture — matches the spec worked example exactly
// collateral: 2 BTC @ 30,000 USDC/BTC → value = 60,000 USDC
// LTVs: 50 / 65 / 80 %
// Limits: initial = 30,000 | maintenance = 39,000 | liquidation = 48,000
// ---------------------------------------------------------------------------

const FIXTURE: Omit<HealthInput, "event" | "previousStatus" | "requirement"> =
  {
    collateralBalance: { amount: 2, asset: "BTC" },
    collateralUnitPrice: 30_000,
    ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
  };

function req(amount: number): HealthInput["requirement"] {
  return { amount, asset: "USDC" };
}

function runLink(previousStatus: Status | null, requirement: number) {
  return computeHealth({
    ...FIXTURE,
    event: "link",
    previousStatus,
    requirement: req(requirement),
  });
}

function runRecompute(previousStatus: Status, requirement: number) {
  return computeHealth({
    ...FIXTURE,
    event: "recompute",
    previousStatus,
    requirement: req(requirement),
  });
}

// ---------------------------------------------------------------------------
// Spec worked example
// ---------------------------------------------------------------------------

describe("spec worked example", () => {
  it("recompute req=42_000 → maintenance_margin_call", () => {
    expect(runRecompute("good_standing", 42_000).status).toBe("maintenance_margin_call");
  });

  it("link req=42_000 → initial_margin_call", () => {
    expect(runLink(null, 42_000).status).toBe("initial_margin_call");
  });
});

// ---------------------------------------------------------------------------
// Derived values
// ---------------------------------------------------------------------------

describe("derived values", () => {
  it("returns correct collateral value", () => {
    expect(runRecompute("good_standing", 10_000).collateralValue).toEqual({
      amount: 60_000,
      asset: "USDC",
    });
  });

  it("returns correct limits", () => {
    const { limits } = runRecompute("good_standing", 10_000);
    expect(limits.initial).toEqual({ amount: 30_000, asset: "USDC" });
    expect(limits.maintenance).toEqual({ amount: 39_000, asset: "USDC" });
    expect(limits.liquidation).toEqual({ amount: 48_000, asset: "USDC" });
  });
});

// ---------------------------------------------------------------------------
// Base rules (rules 1–4)
// ---------------------------------------------------------------------------

describe("base rules", () => {
  it("req < initial → good_standing", () => {
    expect(runRecompute("good_standing", 29_999).status).toBe("good_standing");
  });

  it("req = initial → near_margin", () => {
    expect(runRecompute("good_standing", 30_000).status).toBe("near_margin");
  });

  it("req in (initial, maintenance) → near_margin", () => {
    expect(runRecompute("good_standing", 34_000).status).toBe("near_margin");
  });

  it("req = maintenance → maintenance_margin_call", () => {
    expect(runRecompute("good_standing", 39_000).status).toBe("maintenance_margin_call");
  });

  it("req in (maintenance, liquidation) → maintenance_margin_call", () => {
    expect(runRecompute("good_standing", 42_000).status).toBe("maintenance_margin_call");
  });

  it("req = liquidation → liquidation", () => {
    expect(runRecompute("good_standing", 48_000).status).toBe("liquidation");
  });

  it("req > liquidation → liquidation", () => {
    expect(runRecompute("good_standing", 60_000).status).toBe("liquidation");
  });
});

// ---------------------------------------------------------------------------
// Precedence — equal LTVs
// ---------------------------------------------------------------------------

describe("precedence: equal LTVs", () => {
  it("all three equal → liquidation wins at shared threshold", () => {
    const result = computeHealth({
      ...FIXTURE,
      ltvs: { initial: 0.5, maintenance: 0.5, liquidation: 0.5 },
      event: "recompute",
      previousStatus: "good_standing",
      requirement: req(30_000),
    });
    expect(result.status).toBe("liquidation");
  });

  it("initial = maintenance → maintenance wins at shared threshold", () => {
    const result = computeHealth({
      ...FIXTURE,
      ltvs: { initial: 0.5, maintenance: 0.5, liquidation: 0.8 },
      event: "recompute",
      previousStatus: "good_standing",
      requirement: req(30_000),
    });
    expect(result.status).toBe("maintenance_margin_call");
  });

  it("maintenance = liquidation → liquidation wins at shared threshold", () => {
    const result = computeHealth({
      ...FIXTURE,
      ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.65 },
      event: "recompute",
      previousStatus: "good_standing",
      requirement: req(39_000),
    });
    expect(result.status).toBe("liquidation");
  });
});

// ---------------------------------------------------------------------------
// Rule 5 — link event
// ---------------------------------------------------------------------------

describe("rule 5: link event", () => {
  it("req < initial → good_standing", () => {
    expect(runLink(null, 10_000).status).toBe("good_standing");
  });

  it("req = initial → initial_margin_call", () => {
    expect(runLink(null, 30_000).status).toBe("initial_margin_call");
  });

  it("req in maintenance zone → initial_margin_call (not maintenance)", () => {
    expect(runLink(null, 42_000).status).toBe("initial_margin_call");
  });

  it("req above liquidation → initial_margin_call (not liquidation)", () => {
    expect(runLink(null, 60_000).status).toBe("initial_margin_call");
  });

  it("link does not override maintenance_margin_call", () => {
    expect(runLink("maintenance_margin_call", 5_000).status).toBe(
      "maintenance_margin_call"
    );
  });

  it("link does not override liquidation", () => {
    expect(runLink("liquidation", 1_000).status).toBe("liquidation");
  });

  it("link overrides good_standing → initial_margin_call when req above initial", () => {
    expect(runLink("good_standing", 35_000).status).toBe("initial_margin_call");
  });

  it("link overrides near_margin → initial_margin_call", () => {
    expect(runLink("near_margin", 35_000).status).toBe("initial_margin_call");
  });

  it("link overrides initial_margin_call → good_standing when req dropped", () => {
    expect(runLink("initial_margin_call", 5_000).status).toBe("good_standing");
  });
});

// ---------------------------------------------------------------------------
// Rule 6 — Initial Margin Call capped on recompute
// ---------------------------------------------------------------------------

describe("rule 6: initial_margin_call is capped on recompute", () => {
  it("req in maintenance zone → stays initial_margin_call", () => {
    expect(runRecompute("initial_margin_call", 42_000).status).toBe(
      "initial_margin_call"
    );
  });

  it("req above liquidation → stays initial_margin_call", () => {
    expect(runRecompute("initial_margin_call", 60_000).status).toBe(
      "initial_margin_call"
    );
  });

  it("req drops to near_margin zone → near_margin (improvement allowed)", () => {
    expect(runRecompute("initial_margin_call", 33_000).status).toBe(
      "near_margin"
    );
  });

  it("req drops below initial → good_standing", () => {
    expect(runRecompute("initial_margin_call", 10_000).status).toBe(
      "good_standing"
    );
  });
});

// ---------------------------------------------------------------------------
// Rule 7 — Maintenance/Liquidation sticky
// ---------------------------------------------------------------------------

describe("rule 7: maintenance_margin_call is sticky", () => {
  it("req in near_margin zone → stays maintenance_margin_call", () => {
    expect(runRecompute("maintenance_margin_call", 35_000).status).toBe(
      "maintenance_margin_call"
    );
  });

  it("req = initial → stays maintenance_margin_call", () => {
    expect(runRecompute("maintenance_margin_call", 30_000).status).toBe(
      "maintenance_margin_call"
    );
  });

  it("req below initial → good_standing", () => {
    expect(runRecompute("maintenance_margin_call", 29_999).status).toBe(
      "good_standing"
    );
  });
});

describe("rule 7: liquidation is sticky", () => {
  it("req in maintenance zone → stays liquidation", () => {
    expect(runRecompute("liquidation", 42_000).status).toBe("liquidation");
  });

  it("req in near_margin zone → stays liquidation", () => {
    expect(runRecompute("liquidation", 35_000).status).toBe("liquidation");
  });

  it("req = initial → stays liquidation", () => {
    expect(runRecompute("liquidation", 30_000).status).toBe("liquidation");
  });

  it("req below initial → good_standing", () => {
    expect(runRecompute("liquidation", 20_000).status).toBe("good_standing");
  });
});

// ---------------------------------------------------------------------------
// Rule 8 — Maintenance can escalate to Liquidation
// ---------------------------------------------------------------------------

describe("rule 8: maintenance_margin_call can escalate to liquidation", () => {
  it("req reaches liquidation zone → liquidation", () => {
    expect(runRecompute("maintenance_margin_call", 50_000).status).toBe(
      "liquidation"
    );
  });

  it("req = liquidation limit → liquidation", () => {
    expect(runRecompute("maintenance_margin_call", 48_000).status).toBe(
      "liquidation"
    );
  });
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe("validation", () => {
  it("throws when initial > maintenance", () => {
    expect(() =>
      computeHealth({
        ...FIXTURE,
        ltvs: { initial: 0.7, maintenance: 0.5, liquidation: 0.8 },
        event: "link",
        previousStatus: null,
        requirement: req(1_000),
      })
    ).toThrow(RangeError);
  });

  it("throws when maintenance > liquidation", () => {
    expect(() =>
      computeHealth({
        ...FIXTURE,
        ltvs: { initial: 0.5, maintenance: 0.9, liquidation: 0.8 },
        event: "link",
        previousStatus: null,
        requirement: req(1_000),
      })
    ).toThrow(RangeError);
  });

  it("throws when LTV is negative", () => {
    expect(() =>
      computeHealth({
        ...FIXTURE,
        ltvs: { initial: -0.1, maintenance: 0.5, liquidation: 0.8 },
        event: "link",
        previousStatus: null,
        requirement: req(1_000),
      })
    ).toThrow(RangeError);
  });
});
