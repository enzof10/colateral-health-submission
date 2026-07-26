import type { PricePort } from "../../domain/ports";
import type { Asset } from "../../domain/types";

const PRICES: Record<string, Record<string, number>> = {
  BTC: { USDC: 30_000 },
  ETH: { USDC: 2_000 },
};

export class MockPricePort implements PricePort {
  async getPrice(collateral: Asset, quote: Asset): Promise<number> {
    const price = PRICES[collateral]?.[quote];
    if (price === undefined) {
      throw new Error(`No mock price available for ${collateral}/${quote}`);
    }
    return price;
  }
}
