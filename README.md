# Collateral Health

A TypeScript library for computing the health status of a Collateral Arrangement (CA).

## Running tests

```bash
npm install
npm test
```

---

## Architecture

The library follows a hexagonal architecture with three layers:

```
src/
  domain/          — pure business logic, port interfaces, domain types
  application/     — use cases that orchestrate ports and domain
  infrastructure/  — port implementations (mock adapters included)
```

---

## Public API

### `computeHealth` — domain function

The core pure function. No I/O, no side effects. Takes all inputs resolved
and returns the new status with derived values.

```typescript
import { computeHealth } from "./src";

const result = computeHealth({
  event: "recompute",                 // "link" | "recompute"
  previousStatus: "good_standing",    // Status (never null on recompute); Status | null on link
  collateralBalance: { amount: 2, asset: "BTC" },
  collateralUnitPrice: 30_000,        // price in requirement-asset units (e.g. USDC per BTC)
  requirement: { amount: 42_000, asset: "USDC" },
  ltvs: { initial: 0.5, maintenance: 0.65, liquidation: 0.8 },
});

// result.status          → "maintenance_margin_call"
// result.collateralValue → { amount: 60_000, asset: "USDC" }
// result.limits          → { initial: 30_000, maintenance: 39_000, liquidation: 48_000 }
```

### `CollateralHealthUseCase` — single CA recompute

Handles loan links, repayments, balance changes — any event affecting one CA.
Fetches the CA and current price via ports, calls `computeHealth`, persists
the updated status.

Two methods with distinct contracts:

- **`link(caId, loanId)`** — first call for a fresh CA (`previousStatus: null`) or an
  additional loan on an existing CA. Never overrides Maintenance Margin Call or
  Liquidation. Always appends `loanId` to `linkedLoanIds`.
- **`recompute(caId)`** — triggered by a price change, balance change, or repayment.
  Requires the CA to already have a status (never null).

```typescript
import { CollateralHealthUseCase } from "./src";

const useCase = new CollateralHealthUseCase(caRepository, pricePort);

// Link a new loan to a CA:
router.post("/ca/:id/link", async (req, res) => {
  const result = await useCase.link(req.params.id, req.body.loanId);
  res.json(result);
});

// Recompute after a repayment or balance change:
router.post("/ca/:id/recompute", async (req, res) => {
  const result = await useCase.recompute(req.params.id);
  res.json(result);
});
```

### `PriceUpdateUseCase` — bulk recompute on price change

When a collateral asset price changes, every CA holding that asset must be
recomputed. This use case fetches all affected CAs, runs `computeHealth` on
each in memory, and persists all results in a single `saveMany` call.

```typescript
import { PriceUpdateUseCase } from "./src";

const useCase = new PriceUpdateUseCase(caRepository, pricePort);

// In a background job triggered by a price tick:
await useCase.execute("BTC", "USDC");
// → { processed: 412, results: [{ caId, status }, ...] }
```

The price is fetched once per call and reused across all CAs. CAs with
`status: null` (never linked) are silently skipped. If no CAs match the
asset, the price fetch is skipped entirely.

### Ports — implement these to wire into your system

```typescript
import type { CARepository, PricePort } from "./src";

// Replace mocks with real adapters:
const useCase = new CollateralHealthUseCase(
  new PostgresCARepository(db),
  new CoingeckoPriceAdapter(apiKey),
);
```

**`CARepository`**

| Method                           | Description                                   |
| -------------------------------- | --------------------------------------------- |
| `findById(id)`                 | Load a single CA by ID                        |
| `findByCollateralAsset(asset)` | Load all CAs holding a given collateral asset |
| `save(ca)`                     | Persist a single updated CA                   |
| `saveMany(cas)`                | Persist multiple updated CAs at once          |

**`PricePort`**

| Method                          | Description                                              |
| ------------------------------- | -------------------------------------------------------- |
| `getPrice(collateral, quote)` | Returns units of`quote` per one unit of `collateral` |

### Mock adapters

`MockCARepository` and `MockPricePort` are exported for local development and
integration tests. The repository is seeded with three CAs covering the main
status scenarios (Good Standing, Maintenance Margin Call, Liquidation).

---

## Assumptions

### 1. A CA can back multiple loans simultaneously

The spec says a link event must not override a preexisting Maintenance Margin
Call or Liquidation. That rule only makes sense if a CA can already have a
status when a new loan is linked — i.e. a CA can back more than one loan at
the same time.

**Decision:** I assumed a CA is a collateral vault that can have multiple loans
linked to it. The CA record tracks which loans are linked via `linkedLoanIds`.
A link event always carries the CA's current status as `previousStatus`; on the
very first link it is `null`.

**Why:** If a CA were strictly 1-to-1 with a loan there would be no prior
status to protect at link time, and rule 5's guard would be meaningless.

### 2. `requirement` is the sum of all active loan requirements

Following from assumption 1, a CA may back multiple loans — each with its own
requirement, potentially in different assets. Converting across assets requires
prices, which would make `computeHealth` impure.

**Decision:** `requirement` in `HealthInput` is the pre-aggregated total,
already expressed in a single quote asset. The caller (use case or controller)
is responsible for summing all active loan requirements before calling
`computeHealth`. The domain function only sees the total.

**Why:** Keeping aggregation out of `computeHealth` preserves its purity and
keeps cross-asset conversion — which needs live prices — at the application
layer where it belongs.

### 3. Rule 7 and the Near Margin zone

Rule 7 says a CA in Maintenance Margin Call or Liquidation "does not return to
Good Standing until the requirement lands below the Initial limit." The literal
text only bars the path to Good Standing — it says nothing about Near Margin.

**Decision:** I treat this as "no improvement is possible while req ≥ initial."
If the requirement drops into the Near Margin zone but stays above the Initial
limit, the CA remains in Maintenance / Liquidation. Good Standing is the only
exit, and it is reached in one step when req < initial.

**Why:** This matches the business intent. Requiring full cure (below initial)
before any improvement prevents gaming the status by making a minimal repayment.
Allowing Near Margin as an intermediate stop would create operational complexity
(what actions are triggered for a CA that is "Near Margin" but was previously
in Maintenance Margin Call?).

### 4. Rule 6 only blocks escalation, not improvement

Rule 6 says a CA in Initial Margin Call "cannot be promoted to Maintenance
Margin Call or Liquidation." I read "promoted" as escalation only.

**Decision:** A CA in Initial Margin Call can improve to Near Margin or Good
Standing on a non-link recompute (e.g. after a repayment). It simply cannot
escalate beyond Initial.

**Why:** This is treated as an intentional business rule, not a spec gap.
A CA that enters IMC did so because of a deliberate link decision — the
business accepted that loan at that moment. Rule 6 ensures that any
resolution goes through the proper process (repayment, collateral top-up)
rather than allowing automated price moves to escalate a "started bad" CA
further. It's a grace period for human intervention, not an oversight.

**Trade-off:** Rule 6 applies regardless of how bad things get.
A CA in Initial Margin Call whose price collapses — pushing the requirement
far above the Liquidation limit — will still report `initial_margin_call`.
The only path out is for the requirement to drop below the Initial limit
(full cure to Good Standing); from there, normal escalation rules apply.
Consumers must not assume IMC implies the CA is only slightly over the
Initial limit. End-to-end flow tests in `src/domain/health-flows.test.ts`
document this behavior explicitly.

### 5. Price denomination

`collateralUnitPrice` is the number of requirement-asset units per one
collateral-asset unit. For a BTC collateral / USDC requirement: price = USDC/BTC.
The library does not validate cross-asset consistency — the caller controls
which price to supply.

### 6. A recompute always has a prior status

A recompute is triggered by a change in price, balance, or repayment — all of
which imply the CA was already linked and has an assigned status. A CA with no
status was never linked and has no loans, so recomputing it makes no sense.

**Decision:** `HealthInput` is a discriminated union that enforces this at the
type level — `previousStatus` is `Status | null` on a link event and `Status`
(never null) on a recompute. `PriceUpdateUseCase` silently skips CAs with
`status: null` since they have no loans to evaluate.

**Why:** Accepting null on a recompute would hide a data inconsistency. Failing
loudly (or skipping explicitly) is safer than silently computing against a state
that should not exist.

### 7. Supported assets

The spec does not define a closed set of assets. I assumed the platform trades
BTC, ETH, USDC, and USDT — common in collateral lending — and modelled `Asset`
as a union of those four tickers:

```typescript
type Asset = "BTC" | "ETH" | "USDC" | "USDT";
```

This lets the compiler reject unknown or misspelled tickers at the call site.
Extending the set means adding a ticker to the union — a one-line change.

### 8. Floating-point arithmetic

Limits and comparisons use IEEE 754 `number`. For amounts that are whole-number
multiples of a price (the spec examples are), this is exact. In production I
would use a decimal library (e.g. `decimal.js`) to avoid rounding errors on
fractional balances and prices.

---

## Key design decisions

### `CA` as a plain data type, not a domain entity

`CA` is modelled as a plain TypeScript interface — a data bag with no behavior.
Business rules live in `computeHealth` and the use cases, not on the object itself.

The trade-off: a `CA` class with `linkLoan()` and `recompute()` methods would
enforce domain invariants at the aggregate level (e.g. `status` can't be non-null
with an empty `linkedLoanIds`; `recompute()` can't be called on an unlinked CA).
The plain-object approach relies on the type system (`HealthInput` discriminated
union) and the use case layer to uphold those invariants instead.

The plain-object approach was chosen because it keeps `computeHealth` pure and
composable, simplifies persistence (no ORM reconstruction of a class), and fits
the "library plugged into an existing system" framing of the spec. If this grew
into a standalone service with richer domain logic, promoting `CA` to a full
aggregate would be the right next step.

### Pure function at the core

`computeHealth` is a pure function — the smallest, most composable unit. It
takes all inputs resolved and returns a result. This makes it trivially testable
and easy to call from any context (HTTP controller, background job, CLI).

### Two use cases for two trigger patterns

A single-CA recompute (`CollateralHealthUseCase`) and a bulk price-triggered
recompute (`PriceUpdateUseCase`) have different shapes: one takes a CA ID, the
other takes an asset pair and fans out to all affected CAs. Keeping them
separate makes each one's contract clear and avoids a single overloaded method.

### `PriceUpdateUseCase` — simple sweep for low load

When a price tick arrives, `PriceUpdateUseCase` fetches all CAs for the affected
asset, recomputes each one in memory, and persists all results in a single
`saveMany` call. The price is fetched once and reused across all CAs.

This is intentionally simple: at low CA volumes it is fast enough and easy to
reason about. Queue-based processing was considered but left out — see
"What I deliberately left out" below for the full rationale.

### Event as explicit input

The event type (`link` vs `recompute`) is a parameter, not derived from CA
state. The spec defines distinct behaviour per event, and the caller always
knows what triggered the recompute. Making it explicit keeps the function honest
and easy to test.

### Result includes derived values

`HealthResult` returns `collateralValue` and `limits` alongside the status.
Controllers often need these for display or audit logs; they are already computed
inside the function so there is no cost to returning them.

---

## What I deliberately left out

- **HTTP layer** — out of scope per the spec.
- **Real adapters** — `PostgresCARepository`, `CoingeckoPriceAdapter`, etc.
  The ports define the contract; implementations live in the consuming system.
- **Decimal arithmetic** — would add `decimal.js` in production (see assumption 8).
- **Multi-asset collateral** — the spec describes one collateral asset per CA.
- **History / audit trail** — `computeHealth` is point-in-time. Event sourcing
  or an audit log belongs at the persistence layer.
- **Queue-based price updates** — this is a deliberate trade-off, not an
  oversight. Crypto prices can move significantly in seconds, and some state
  transitions are irreversible: a CA that crosses the Liquidation threshold
  mid-sweep and then recovers before the sweep finishes would never be marked
  for Liquidation, silently skipping a critical business event. Beyond missed
  transitions, concurrent price ticks hitting the same CA introduce race
  conditions — two sweeps could read the same previous status and one would
  silently overwrite the other's result, causing intermediate states (and the
  business rules that depend on them) to be lost entirely. The right model for
  real-time requirements is a fan-out queue: each price tick publishes one
  message per affected CA; workers consume independently with durability and
  retries. `PriceUpdateUseCase` would become the fan-out publisher and
  `CollateralHealthUseCase` the worker handler. The decision to skip this now
  assumes low CA volume and infrequent price ticks — if either grows, queues
  should be the first thing revisited.

## What I would do with more time

- Switch `number` → `Decimal` for monetary arithmetic.
- Add property-based tests (`fast-check`) to verify state machine invariants
  hold for all valid inputs — especially around boundary conditions and
  equal-LTV edge cases.
- Add an `explanation` field to `HealthResult` — a short string describing why
  the status was assigned, useful for controller responses and debugging.
- Instrument `PriceUpdateUseCase` with structured logging per price tick so ops
  can trace which CAs were affected and what their previous and new statuses were.
- Add typed domain errors (`CANotFoundError`, `InvalidLTVError`) instead of
  generic `Error` — makes controller-level error handling cleaner and allows
  returning meaningful HTTP status codes without string-matching error messages.
- Multi-asset collateral per CA — the spec defines one collateral asset per CA,
  but a natural extension would allow a CA to hold multiple assets (e.g. BTC +
  ETH). Collateral value would be the sum across assets, each priced separately.
  This multiplies floating-point risk and requires fetching multiple prices per
  recompute, so it warrants its own design pass.
