export type Asset = "BTC" | "ETH" | "USDC" | "USDT";

export type Status =
  | "good_standing"
  | "near_margin"
  | "initial_margin_call"
  | "maintenance_margin_call"
  | "liquidation";

export interface Money {
  amount: number;
  asset: Asset;
}

export interface LTVs {
  /** Fraction in [0, 1]. Must satisfy initial ≤ maintenance ≤ liquidation. */
  initial: number;
  maintenance: number;
  liquidation: number;
}

export interface Limits {
  initial: Money;
  maintenance: Money;
  liquidation: Money;
}

export interface CA {
  id: string;
  /** IDs of loans currently linked to this CA. */
  linkedLoanIds: string[];
  collateralBalance: Money;
  /** Pre-aggregated total requirement across all linked loans. */
  requirement: Money;
  ltvs: LTVs;
  status: Status | null;
}

interface BaseHealthInput {
  collateralBalance: Money;
  /** How many requirement-asset units one collateral-asset unit is worth. */
  collateralUnitPrice: number;
  requirement: Money;
  ltvs: LTVs;
}

/**
 * Discriminated union — enforces that a recompute always has a prior status.
 * A null previousStatus is only valid on a link event (first event for a CA).
 */
export type HealthInput =
  | (BaseHealthInput & { event: "link"; previousStatus: Status | null })
  | (BaseHealthInput & { event: "recompute"; previousStatus: Status });

export interface HealthResult {
  status: Status;
  collateralValue: Money;
  limits: Limits;
}
