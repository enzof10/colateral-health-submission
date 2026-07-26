import { describe, expect, it } from "vitest";
import { computeHealth } from "./health";
import type { LTVs, Money, Status } from "./types";

// ---------------------------------------------------------------------------
// End-to-end flow tests — document state machine transitions across events
//
// Each test chains multiple computeHealth calls, feeding the previous status
// into the next call, to verify how the CA evolves over its lifetime.
// ---------------------------------------------------------------------------

const BALANCE: Money = { amount: 2, asset: "BTC" };
const LTVS: LTVs = { initial: 0.5, maintenance: 0.65, liquidation: 0.8 };

function link(previousStatus: Status | null, price: number, reqAmount: number) {
  return computeHealth({
    event: "link",
    previousStatus,
    collateralBalance: BALANCE,
    collateralUnitPrice: price,
    requirement: { amount: reqAmount, asset: "USDC" },
    ltvs: LTVS,
  });
}

function recompute(previousStatus: Status, price: number, reqAmount: number) {
  return computeHealth({
    event: "recompute",
    previousStatus,
    collateralBalance: BALANCE,
    collateralUnitPrice: price,
    requirement: { amount: reqAmount, asset: "USDC" },
    ltvs: LTVS,
  });
}

// ---------------------------------------------------------------------------
// Flow 1 — Rule 6: IMC is a cage
//
// A CA in IMC cannot escalate to Maintenance or Liquidation on recompute,
// even if the price collapses and req >> liquidation limit. The only exit
// is req < initial (Good Standing); from there normal escalation applies.
// ---------------------------------------------------------------------------

describe("flow: Rule 6 — IMC is a cage, not a stepping stone", () => {
  // 2 BTC @ 30k = 60k value | initial=30k | req=35k → IMC
  const afterLink = link(null, 30_000, 35_000);

  it("link with req above initial → initial_margin_call", () => {
    expect(afterLink.status).toBe("initial_margin_call");
  });

  it("price collapses (BTC=5k) — req >> liquidation limit — stays initial_margin_call", () => {
    // value=10k | initial=5k | maintenance=6.5k | liquidation=8k
    // req=35k is far above liquidation — Rule 6 still blocks escalation
    const afterCrash = recompute(afterLink.status, 5_000, 35_000);
    expect(afterCrash.status).toBe("initial_margin_call");
  });

  it("recovery (req drops below initial) → good_standing", () => {
    const afterCrash = recompute(afterLink.status, 5_000, 35_000);
    // repayment brings req to 4k < initial=5k
    const afterRepayment = recompute(afterCrash.status, 5_000, 4_000);
    expect(afterRepayment.status).toBe("good_standing");
  });

  it("after recovery, price drop CAN escalate to maintenance_margin_call", () => {
    const afterCrash = recompute(afterLink.status, 5_000, 35_000);
    const afterRepayment = recompute(afterCrash.status, 5_000, 4_000);
    // price recovers, then drops again — now previousStatus is good_standing
    // 2 BTC @ 30k = 60k | maintenance=39k | req=42k → maintenance
    const afterSecondDrop = recompute(afterRepayment.status, 30_000, 42_000);
    expect(afterSecondDrop.status).toBe("maintenance_margin_call");
  });
});

// ---------------------------------------------------------------------------
// Flow 2 — Normal escalation path (link → good_standing → full deterioration)
//
// When a CA links cleanly (req < initial), the full escalation ladder is
// available on subsequent recomputes as the price falls or req grows.
// ---------------------------------------------------------------------------

describe("flow: normal escalation — good_standing → maintenance → liquidation", () => {
  // 2 BTC @ 30k = 60k | initial=30k | req=20k → good_standing
  const afterLink = link(null, 30_000, 20_000);

  it("link with req below initial → good_standing", () => {
    expect(afterLink.status).toBe("good_standing");
  });

  it("price drops to near_margin zone → near_margin", () => {
    // 2 BTC @ 20k = 40k | initial=20k | req=22k → near_margin
    expect(recompute(afterLink.status, 20_000, 22_000).status).toBe("near_margin");
  });

  it("price drops further → maintenance_margin_call", () => {
    // 2 BTC @ 20k = 40k | maintenance=26k | req=28k → maintenance
    expect(recompute(afterLink.status, 20_000, 28_000).status).toBe(
      "maintenance_margin_call",
    );
  });

  it("price collapses → liquidation", () => {
    // 2 BTC @ 20k = 40k | liquidation=32k | req=35k → liquidation
    expect(recompute(afterLink.status, 20_000, 35_000).status).toBe("liquidation");
  });
});

// ---------------------------------------------------------------------------
// Flow 3 — Rule 7: sticky statuses require full cure
//
// A CA in Maintenance Margin Call or Liquidation cannot improve to Near Margin
// as an intermediate step — it must go directly to Good Standing (req < initial).
// ---------------------------------------------------------------------------

describe("flow: Rule 7 — sticky statuses require full cure to exit", () => {
  // Reach maintenance via good_standing (see flow 2 path)
  const inMaintenance = recompute("good_standing", 20_000, 28_000);

  it("enters maintenance_margin_call", () => {
    expect(inMaintenance.status).toBe("maintenance_margin_call");
  });

  it("partial recovery (req in near_margin zone) → stays maintenance_margin_call", () => {
    // 2 BTC @ 30k = 60k | initial=30k | req=32k → near_margin zone, but sticky
    expect(recompute(inMaintenance.status, 30_000, 32_000).status).toBe(
      "maintenance_margin_call",
    );
  });

  it("full cure (req < initial) → good_standing in one step", () => {
    // 2 BTC @ 30k = 60k | initial=30k | req=25k < initial → good_standing
    expect(recompute(inMaintenance.status, 30_000, 25_000).status).toBe(
      "good_standing",
    );
  });
});
