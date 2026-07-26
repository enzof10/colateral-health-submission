import type { Asset, CA } from "./types";

export interface CARepository {
  findById(id: string): Promise<CA>;
  findByCollateralAsset(asset: Asset): Promise<CA[]>;
  save(ca: CA): Promise<void>;
  saveMany(cas: CA[]): Promise<void>;
}

export interface PricePort {
  /** Returns how many quote-asset units one collateral-asset unit is worth. */
  getPrice(collateral: Asset, quote: Asset): Promise<number>;
}
