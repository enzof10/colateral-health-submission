import type { CARepository } from "../../domain/ports";
import type { Asset, CA } from "../../domain/types";

const SEED: CA[] = [
  {
    id: "ca-001",
    linkedLoanIds: [],
    collateralBalance: { amount: 2, asset: "BTC" },
    requirement: { amount: 20_000, asset: "USDC" },
    ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
    status: null,
  },
  {
    id: "ca-002",
    linkedLoanIds: ["loan-a"],
    collateralBalance: { amount: 10, asset: "ETH" },
    requirement: { amount: 12_000, asset: "USDC" },
    ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
    // 10 ETH @ 2,000 = 20,000 USDC value | initial=10k, maintenance=13k, liquidation=16k
    // req=12,000 → near_margin zone, but status is maintenance_margin_call (rule 7 keeps it)
    status: "maintenance_margin_call",
  },
  {
    id: "ca-003",
    linkedLoanIds: ["loan-b", "loan-c"],
    collateralBalance: { amount: 1, asset: "BTC" },
    requirement: { amount: 50_000, asset: "USDC" },
    ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
    // 1 BTC @ 30,000 = 30,000 USDC value | liquidation limit = 24,000
    // req=50,000 → above liquidation
    status: "liquidation",
  },
];

export class MockCARepository implements CARepository {
  private readonly store: Map<string, CA>;

  constructor(extraCAs: CA[] = []) {
    this.store = new Map<string, CA>(
      [...SEED, ...extraCAs].map((ca) => [ca.id, { ...ca }])
    );
  }

  async findById(id: string): Promise<CA> {
    const ca = this.store.get(id);
    if (!ca) throw new Error(`CA not found: ${id}`);
    return { ...ca };
  }

  async findByCollateralAsset(asset: Asset): Promise<CA[]> {
    return [...this.store.values()].filter(
      (ca) => ca.collateralBalance.asset === asset
    );
  }

  async save(ca: CA): Promise<void> {
    this.store.set(ca.id, { ...ca });
  }

  async saveMany(cas: CA[]): Promise<void> {
    for (const ca of cas) {
      this.store.set(ca.id, { ...ca });
    }
  }
}
