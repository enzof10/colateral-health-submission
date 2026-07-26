import { describe, expect, it } from "vitest";
import { CollateralHealthUseCase } from "./collateral-health";
import { MockCARepository } from "../infrastructure/mock/ca-repository";
import { MockPricePort } from "../infrastructure/mock/price-port";
import type { CA, Asset } from "../domain/types";
import { PricePort } from "../domain/ports";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeUseCase(
	extraCAs: CA[] = [],
	pricePort: PricePort = new MockPricePort(),
) {
	const caRepo = new MockCARepository(extraCAs);
	return { useCase: new CollateralHealthUseCase(caRepo, pricePort), caRepo };
}

function makePricePort(
	prices: Partial<Record<Asset, Partial<Record<Asset, number>>>>,
): PricePort {
	return {
		async getPrice(collateral: Asset, quote: Asset): Promise<number> {
			const price = prices[collateral]?.[quote];
			if (price === undefined)
				throw new Error(`No mock price for ${collateral}/${quote}`);
			return price;
		},
	};
}

// Seed reference:
//   ca-001: 2 BTC, req=20k, status=null          → value=60k @ 30k | initial=30k
//   ca-002: 10 ETH, req=12k, maintenance_margin_call → value=20k @ 2k | initial=10k
//   ca-003: 1 BTC, req=50k, liquidation           → value=30k @ 30k | liquidation=24k

// ---------------------------------------------------------------------------
// link()
// ---------------------------------------------------------------------------

describe("link()", () => {
	describe("fresh CA (status null)", () => {
		it("req below initial → good_standing", async () => {
			// ca-001: req=20k < initial=30k
			const { useCase } = makeUseCase();
			expect((await useCase.link("ca-001", "loan-x")).status).toBe(
				"good_standing",
			);
		});

		it("req above initial → initial_margin_call", async () => {
			// 2 BTC @ 30k = 60k value | initial=30k | req=35k → near_margin zone but link → IMC
			const ca: CA = {
				id: "ca-new",
				linkedLoanIds: [],
				collateralBalance: { amount: 2, asset: "BTC" },
				requirement: { amount: 35_000, asset: "USDC" },
				ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
				status: null,
			};
			const { useCase } = makeUseCase([ca]);
			expect((await useCase.link("ca-new", "loan-x")).status).toBe(
				"initial_margin_call",
			);
		});
	});

	describe("CA with existing status", () => {
		it("does not override maintenance_margin_call", async () => {
			const { useCase } = makeUseCase();
			expect((await useCase.link("ca-002", "loan-new")).status).toBe(
				"maintenance_margin_call",
			);
		});

		it("does not override liquidation", async () => {
			const { useCase } = makeUseCase();
			expect((await useCase.link("ca-003", "loan-new")).status).toBe(
				"liquidation",
			);
		});
	});

	describe("loanId tracking", () => {
		it("appends loanId to linkedLoanIds on fresh CA", async () => {
			const { useCase, caRepo } = makeUseCase();
			await useCase.link("ca-001", "loan-x");
			expect((await caRepo.findById("ca-001")).linkedLoanIds).toContain(
				"loan-x",
			);
		});

		it("accumulates loanIds across multiple links", async () => {
			const { useCase, caRepo } = makeUseCase();
			await useCase.link("ca-001", "loan-x");
			await useCase.link("ca-001", "loan-y");
			const { linkedLoanIds } = await caRepo.findById("ca-001");
			expect(linkedLoanIds).toContain("loan-x");
			expect(linkedLoanIds).toContain("loan-y");
		});

		it("still appends loanId even when status is unchanged (maintenance)", async () => {
			const { useCase, caRepo } = makeUseCase();
			await useCase.link("ca-002", "loan-new");
			expect((await caRepo.findById("ca-002")).linkedLoanIds).toContain(
				"loan-new",
			);
		});
	});

	describe("persistence and return value", () => {
		it("persists the new status", async () => {
			const { useCase, caRepo } = makeUseCase();
			await useCase.link("ca-001", "loan-x");
			expect((await caRepo.findById("ca-001")).status).toBe(
				"good_standing",
			);
		});

		it("returns collateral value and limits", async () => {
			const { useCase } = makeUseCase();
			const result = await useCase.link("ca-001", "loan-x");
			expect(result.collateralValue).toEqual({
				amount: 60_000,
				asset: "USDC",
			});
			expect(result.limits.initial).toEqual({
				amount: 30_000,
				asset: "USDC",
			});
		});
	});
});

// ---------------------------------------------------------------------------
// recompute()
// ---------------------------------------------------------------------------

describe("recompute()", () => {
	describe("rule 6 — initial_margin_call cannot escalate", () => {
		it("req in maintenance zone → stays initial_margin_call", async () => {
			// 2 BTC @ 30k = 60k | maintenance=39k | req=42k → would be maintenance but rule 6 blocks it
			const ca: CA = {
				id: "ca-imc",
				linkedLoanIds: ["loan-a"],
				collateralBalance: { amount: 2, asset: "BTC" },
				requirement: { amount: 42_000, asset: "USDC" },
				ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
				status: "initial_margin_call",
			};
			const { useCase } = makeUseCase([ca]);
			expect((await useCase.recompute("ca-imc")).status).toBe(
				"initial_margin_call",
			);
		});

		it("req below initial → improves to good_standing", async () => {
			const ca: CA = {
				id: "ca-imc",
				linkedLoanIds: ["loan-a"],
				collateralBalance: { amount: 2, asset: "BTC" },
				requirement: { amount: 10_000, asset: "USDC" },
				ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
				status: "initial_margin_call",
			};
			const { useCase } = makeUseCase([ca]);
			expect((await useCase.recompute("ca-imc")).status).toBe(
				"good_standing",
			);
		});
	});

	describe("rule 7 — maintenance_margin_call sticky", () => {
		it("req in near_margin zone → stays maintenance_margin_call", async () => {
			// ca-002: req=12k, initial=10k → req > initial, stays
			const { useCase } = makeUseCase();
			expect((await useCase.recompute("ca-002")).status).toBe(
				"maintenance_margin_call",
			);
		});

		it("req drops below initial → good_standing (price recovery)", async () => {
			// ca-002: 10 ETH, req=12k | at ETH=10k: value=100k, initial=50k → req=12k < initial
			const { useCase } = makeUseCase(
				[],
				makePricePort({ ETH: { USDC: 10_000 } }),
			);
			expect((await useCase.recompute("ca-002")).status).toBe(
				"good_standing",
			);
		});
	});

	describe("rule 8 — maintenance_margin_call can escalate to liquidation", () => {
		it("req reaches liquidation zone → liquidation", async () => {
			// ca-002: 10 ETH | at ETH=500: value=5k, liquidation=4k → req=12k > liquidation
			// but rule 7 would keep it in maintenance... wait, rule 8 allows escalation to liquidation
			const { useCase } = makeUseCase(
				[],
				makePricePort({ ETH: { USDC: 500 } }),
			);
			expect((await useCase.recompute("ca-002")).status).toBe(
				"liquidation",
			);
		});
	});

	describe("rule 7 — liquidation sticky", () => {
		it("stays liquidation even if req drops to maintenance zone", async () => {
			// ca-003: liquidation. At BTC=100k: value=100k, liquidation=80k → req=50k < liquidation
			// but req=50k > initial=50k (exactly at initial) → stays liquidation
			const { useCase } = makeUseCase(
				[],
				makePricePort({ BTC: { USDC: 100_000 } }),
			);
			// value=100k, initial=50k, req=50k → at initial → stays liquidation (rule 7: must be < initial)
			expect((await useCase.recompute("ca-003")).status).toBe(
				"liquidation",
			);
		});

		it("req below initial → good_standing (full cure)", async () => {
			// ca-003: 1 BTC, req=50k | at BTC=200k: value=200k, initial=100k → req=50k < initial
			const { useCase } = makeUseCase(
				[],
				makePricePort({ BTC: { USDC: 200_000 } }),
			);
			expect((await useCase.recompute("ca-003")).status).toBe(
				"good_standing",
			);
		});
	});

	describe("persistence", () => {
		it("persists the updated status", async () => {
			const { useCase, caRepo } = makeUseCase(
				[],
				makePricePort({ ETH: { USDC: 10_000 } }),
			);
			await useCase.recompute("ca-002");
			expect((await caRepo.findById("ca-002")).status).toBe(
				"good_standing",
			);
		});
	});

	describe("error handling", () => {
		it("throws when CA does not exist", async () => {
			const { useCase } = makeUseCase();
			await expect(useCase.recompute("nonexistent")).rejects.toThrow(
				"CA not found",
			);
		});
	});
});
