import { describe, expect, it } from "vitest";
import { PriceUpdateUseCase } from "./price-update";
import { MockCARepository } from "../infrastructure/mock/ca-repository";
import { MockPricePort } from "../infrastructure/mock/price-port";
import type { CA, Asset } from "../domain/types";
import { PricePort } from "../domain/ports";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makePricePort(prices: Partial<Record<Asset, Partial<Record<Asset, number>>>>): PricePort {
  return {
    async getPrice(collateral: Asset, quote: Asset): Promise<number> {
      const price = prices[collateral]?.[quote];
      if (price === undefined) throw new Error(`No mock price for ${collateral}/${quote}`);
      return price;
    },
  };
}

function makeUseCase(extraCAs: CA[] = [], pricePort: PricePort = new MockPricePort()) {
  const caRepo = new MockCARepository(extraCAs);
  return { useCase: new PriceUpdateUseCase(caRepo, pricePort), caRepo };
}

// Seed reference:
//   ca-001: 2 BTC, status=null (never linked) → skipped
//   ca-002: 10 ETH, req=12k, maintenance_margin_call
//   ca-003: 1 BTC,  req=50k, liquidation

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

describe("filtering", () => {
  it("skips CAs with null status (never linked)", async () => {
    const { useCase } = makeUseCase();
    const { results } = await useCase.execute("BTC", "USDC");
    expect(results.map((r) => r.caId)).not.toContain("ca-001");
  });

  it("skips CAs of a different asset", async () => {
    const { useCase } = makeUseCase();
    const { results } = await useCase.execute("BTC", "USDC");
    expect(results.map((r) => r.caId)).not.toContain("ca-002");
  });

  it("returns empty when no CAs match the asset", async () => {
    const { useCase } = makeUseCase();
    const result = await useCase.execute("USDT", "USDC");
    expect(result.processed).toBe(0);
    expect(result.results).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Processing multiple CAs
// ---------------------------------------------------------------------------

describe("bulk processing", () => {
  const extraBTC: CA = {
    id: "ca-btc-2",
    linkedLoanIds: ["loan-z"],
    collateralBalance: { amount: 2, asset: "BTC" },
    requirement: { amount: 20_000, asset: "USDC" },
    ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
    // value=60k @ 30k | initial=30k | req=20k < initial → good_standing
    status: "near_margin",
  };

  it("processes all linked CAs for the asset", async () => {
    const { useCase } = makeUseCase([extraBTC]);
    const result = await useCase.execute("BTC", "USDC");
    // ca-003 (liquidation) + ca-btc-2 (near_margin) — ca-001 skipped (null status)
    expect(result.processed).toBe(2);
    expect(result.results.map((r) => r.caId).sort()).toEqual(["ca-003", "ca-btc-2"]);
  });

  it("each CA gets the correct status", async () => {
    const { useCase } = makeUseCase([extraBTC]);
    const { results } = await useCase.execute("BTC", "USDC");
    expect(results.find((r) => r.caId === "ca-btc-2")?.status).toBe("good_standing");
    expect(results.find((r) => r.caId === "ca-003")?.status).toBe("liquidation");
  });

  it("persists all updated statuses", async () => {
    const { useCase, caRepo } = makeUseCase([extraBTC]);
    await useCase.execute("BTC", "USDC");
    expect((await caRepo.findById("ca-btc-2")).status).toBe("good_standing");
    expect((await caRepo.findById("ca-003")).status).toBe("liquidation");
  });
});

// ---------------------------------------------------------------------------
// Status changes driven by price
// ---------------------------------------------------------------------------

describe("price-driven status changes", () => {
  it("price drop: near_margin CA escalates to maintenance_margin_call", async () => {
    // 2 BTC, req=35k, near_margin at BTC=30k (value=60k, initial=30k, maintenance=39k)
    // at BTC=25k: value=50k, initial=25k, maintenance=32.5k, liquidation=40k
    // req=35k → between maintenance(32.5k) and liquidation(40k) → maintenance_margin_call
    const ca: CA = {
      id: "ca-drop",
      linkedLoanIds: ["loan-a"],
      collateralBalance: { amount: 2, asset: "BTC" },
      requirement: { amount: 35_000, asset: "USDC" },
      ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
      status: "near_margin",
    };
    const { useCase } = makeUseCase([ca], makePricePort({ BTC: { USDC: 25_000 } }));
    const { results } = await useCase.execute("BTC", "USDC");
    expect(results.find((r) => r.caId === "ca-drop")?.status).toBe("maintenance_margin_call");
  });

  it("price recovery: maintenance_margin_call returns to good_standing when req < initial", async () => {
    // ca-002: 10 ETH, req=12k, maintenance_margin_call
    // at ETH=10k: value=100k, initial=50k → req=12k < initial → good_standing
    const { useCase } = makeUseCase([], makePricePort({ ETH: { USDC: 10_000 } }));
    const { results } = await useCase.execute("ETH", "USDC");
    expect(results.find((r) => r.caId === "ca-002")?.status).toBe("good_standing");
  });
});
