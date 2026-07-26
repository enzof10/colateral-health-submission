import type {
  HealthInput,
  HealthResult,
  Limits,
  Money,
  Status,
} from "./types";

function validateLTVs(ltvs: HealthInput["ltvs"]): void {
  if (ltvs.initial < 0 || ltvs.liquidation > 1) {
    throw new RangeError("LTVs must be between 0 and 1");
  }
  if (ltvs.initial > ltvs.maintenance || ltvs.maintenance > ltvs.liquidation) {
    throw new RangeError(
      "LTVs must satisfy: initial ≤ maintenance ≤ liquidation"
    );
  }
}

function collateralValue(input: HealthInput): Money {
  return {
    amount: input.collateralBalance.amount * input.collateralUnitPrice,
    asset: input.requirement.asset,
  };
}

// IEEE 754: exact for integer inputs; replace with decimal.js for fractional prices/balances.
function deriveLimits(cv: Money, input: HealthInput): Limits {
  return {
    initial: { amount: cv.amount * input.ltvs.initial, asset: cv.asset },
    maintenance: { amount: cv.amount * input.ltvs.maintenance, asset: cv.asset },
    liquidation: { amount: cv.amount * input.ltvs.liquidation, asset: cv.asset },
  };
}

/**
 * Base classification — checks from most severe to least so that shared
 * thresholds resolve to the stricter status (spec precedence rule).
 */
function baseStatus(req: number, limits: Limits): Status {
  if (req >= limits.liquidation.amount) return "liquidation";
  if (req >= limits.maintenance.amount) return "maintenance_margin_call";
  if (req >= limits.initial.amount) return "near_margin";
  return "good_standing";
}

/**
 * Rule 5: link may only produce Good Standing or Initial Margin Call.
 * A preexisting Maintenance Margin Call or Liquidation is never overridden.
 */
function applyLinkRules(base: Status, previous: Status | null): Status {
  if (previous === "maintenance_margin_call" || previous === "liquidation") {
    return previous;
  }
  return base === "good_standing" ? "good_standing" : "initial_margin_call";
}

/**
 * Rules 6, 7, 8 on a non-link recompute.
 *
 * Rule 6: Initial Margin Call cannot escalate to Maintenance or Liquidation.
 * Rule 7: Maintenance/Liquidation can only improve when req < initial.
 * Rule 8: Maintenance Margin Call can be promoted to Liquidation.
 */
function applyRecomputeRules(base: Status, previous: Status): Status {
  switch (previous) {
    case "initial_margin_call":
      if (base === "maintenance_margin_call" || base === "liquidation") {
        return "initial_margin_call";
      }
      return base;

    case "maintenance_margin_call":
      if (base === "good_standing") return "good_standing";
      if (base === "liquidation") return "liquidation";
      return "maintenance_margin_call";

    case "liquidation":
      if (base === "good_standing") return "good_standing";
      return "liquidation";

    default:
      return base;
  }
}

/**
 * Compute the health status of a Collateral Arrangement given an event.
 * Pure function — no I/O, no side effects.
 *
 * @throws {RangeError} if LTVs violate initial ≤ maintenance ≤ liquidation.
 */
export function computeHealth(input: HealthInput): HealthResult {
  validateLTVs(input.ltvs);

  const cv = collateralValue(input);
  const limits = deriveLimits(cv, input);
  const base = baseStatus(input.requirement.amount, limits);

  const status =
    input.event === "link"
      ? applyLinkRules(base, input.previousStatus)
      : applyRecomputeRules(base, input.previousStatus);

  return { status, collateralValue: cv, limits };
}
