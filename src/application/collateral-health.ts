import { computeHealth } from "../domain/health";
import type { CARepository, PricePort } from "../domain/ports";
import type { HealthResult } from "../domain/types";

export class CollateralHealthUseCase {
  constructor(
    private readonly caRepo: CARepository,
    private readonly pricePort: PricePort
  ) {}

  async link(caId: string, loanId: string): Promise<HealthResult> {
    const ca = await this.caRepo.findById(caId);
    const price = await this.pricePort.getPrice(
      ca.collateralBalance.asset,
      ca.requirement.asset
    );

    const result = computeHealth({
      event: "link",
      previousStatus: ca.status,
      collateralBalance: ca.collateralBalance,
      collateralUnitPrice: price,
      requirement: ca.requirement,
      ltvs: ca.ltvs,
    });

    await this.caRepo.save({
      ...ca,
      status: result.status,
      linkedLoanIds: [...ca.linkedLoanIds, loanId],
    });

    return result;
  }

  async recompute(caId: string): Promise<HealthResult> {
    const ca = await this.caRepo.findById(caId);
    const price = await this.pricePort.getPrice(
      ca.collateralBalance.asset,
      ca.requirement.asset
    );

    const result = computeHealth({
      event: "recompute",
      previousStatus: ca.status!,
      collateralBalance: ca.collateralBalance,
      collateralUnitPrice: price,
      requirement: ca.requirement,
      ltvs: ca.ltvs,
    });

    await this.caRepo.save({ ...ca, status: result.status });
    return result;
  }
}
