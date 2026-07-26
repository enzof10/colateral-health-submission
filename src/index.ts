// Domain
export { computeHealth } from "./domain/health";
export type {
  Asset,
  CA,
  HealthInput,
  HealthResult,
  Limits,
  LTVs,
  Money,
  Status,
} from "./domain/types";
export type { CARepository, PricePort } from "./domain/ports";

// Application
export { CollateralHealthUseCase } from "./application/collateral-health";
export { PriceUpdateUseCase } from "./application/price-update";
export type { PriceUpdateResult } from "./application/price-update";

// Mocks (for wiring in tests or local dev)
export { MockCARepository } from "./infrastructure/mock/ca-repository";
export { MockPricePort } from "./infrastructure/mock/price-port";
