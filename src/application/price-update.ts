import { computeHealth } from "../domain/health";
import type { CARepository, PricePort } from "../domain/ports";
import type { Asset, CA, HealthResult } from "../domain/types";

export interface PriceUpdateResult {
  processed: number;
  results: Array<{ caId: string; status: HealthResult["status"] }>;
}

export class PriceUpdateUseCase {
  constructor(
    private readonly caRepo: CARepository,
    private readonly pricePort: PricePort
  ) {}

  async execute(
    collateralAsset: Asset,
    quoteAsset: Asset
  ): Promise<PriceUpdateResult> {
    const cas = await this.caRepo.findByCollateralAsset(collateralAsset);

    if (cas.length === 0) return { processed: 0, results: [] };

    const price = await this.pricePort.getPrice(collateralAsset, quoteAsset);

    // CAs with no status were never linked — skip them.
    const linked = cas.filter((ca) => ca.status !== null);

    const recomputed = linked.map((ca) => {
      const result = computeHealth({
        event: "recompute",
        previousStatus: ca.status!,
        collateralBalance: ca.collateralBalance,
        collateralUnitPrice: price,
        requirement: ca.requirement,
        ltvs: ca.ltvs,
      });
      return { ca: { ...ca, status: result.status } as CA, status: result.status };
    });

    await this.caRepo.saveMany(recomputed.map((r) => r.ca));

    return {
      processed: linked.length,
      results: recomputed.map((r) => ({ caId: r.ca.id, status: r.status })),
    };
  }
}
