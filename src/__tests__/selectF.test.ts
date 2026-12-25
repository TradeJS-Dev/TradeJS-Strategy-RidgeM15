import { RidgeM15StrategyDefinition as ridge } from "../index";
import type {
  PortfolioEntryBatch,
  PortfolioEntryCandidate,
} from "@tradejs/types";

const closedAt = 1792368000000 + 100 * 86400000;
function offer(
  id: string,
  strategy = "TradingPatterns",
  pattern = "Flag",
  approved = false,
): PortfolioEntryCandidate {
  return {
    id,
    symbol: id,
    strategy,
    pattern,
    stop: 102,
    targets: [95],
    direction: "SHORT",
    recoverable: !approved,
    gate: {
      approved,
      reason: approved ? null : "AI_QUALITY_BELOW_MIN (2 < 5)",
      explicitHardBlock: false,
      rawQuality: 2,
    },
  };
}
function batch(...candidates: PortfolioEntryCandidate[]): PortfolioEntryBatch {
  return {
    closedAt,
    candidates,
    config: ridge.parseConfig({ RIDGE_VARIANT_F: true }),
    breadthPct: 43,
    capacity: { available: 5, occupied: [] },
    market: {
      candle: (s, k) => ({
        timestamp: closedAt - (k + 1) * 900000,
        close: s === "BTCUSDT" && k ? 99 : 100,
        turnover: 1,
        open: 100,
        low: 97,
        high: 102,
        volume: 2,
      }),
    },
  };
}
it.each([1, 10, 20])(
  "uses the frozen F weights and risk fractions at base %s",
  (risk) => {
    const flags = batch(offer("Z"), offer("A"));
    flags.config = ridge.parseConfig({
      RIDGE_VARIANT_F: true,
      MAX_LOSS_VALUE: risk,
    });
    expect(ridge.requiresMarketBreadth?.(flags.config)).toBe(true);
    const children = ridge.resolveChildren(flags.config);
    const patterns = children.find(
      ({ entry }) => entry.manifest.name === "TradingPatterns",
    )!;
    expect(patterns.config).toMatchObject({
      MAX_LOSS_VALUE: risk,
      HEADSHOULDERS_SHORT_RISK_MULTIPLIER: 1,
      GROUPED_FLAG_SHORT: false,
    });
    expect(ridge.selectEntries(flags)).toEqual({
      ranked: ["A", "Z"],
      pending: [],
      reductions: [
        { candidateId: "A", fraction: 0.3 },
        { candidateId: "Z", fraction: 0.3 },
      ],
    });
    expect(
      ridge.selectEntries({ ...flags, candidates: [offer("A", "TrendShift")] })
        .reductions,
    ).toEqual([{ candidateId: "A", fraction: 0.2 }]);
  },
);
it("does not turn a single, blocked or adverse-market Flag into a direct order", () => {
  const a = offer("A"),
    b = offer("B");
  expect(ridge.selectEntries(batch(a)).ranked).toEqual([]);
  expect(
    ridge.selectEntries({ ...batch(a, b), breadthPct: 25 }).ranked,
  ).toEqual([]);
  b.gate.explicitHardBlock = true;
  expect(ridge.selectEntries(batch(a, b)).ranked).toEqual([]);
  expect(ridge.selectEntries(batch(a, { ...a, id: "repeat" })).ranked).toEqual(
    [],
  );
});
it("reserves the final place, excludes occupied symbols, and keeps normal reductions distinct", () => {
  const hs = {
    ...offer("H", "HeadAndShoulders", "", true),
    direction: "LONG" as const,
  };
  const inner = offer("I", "TradingPatterns", "HeadAndShoulders", true);
  const input = batch(hs, inner, offer("Z"), offer("A"));
  expect(
    ridge.selectEntries({
      ...input,
      capacity: { available: 1, occupied: ["I", "U", "V", "W"] },
    }),
  ).toEqual({
    ranked: ["H"],
    pending: [],
    reductions: [{ candidateId: "H", fraction: 0.5 }],
  });
  expect(ridge.selectEntries(batch(inner)).reductions).toEqual([
    { candidateId: "I", fraction: 0.5 },
  ]);
});
it("rejects wide candles with low turnover and fails closed before calibration or without breadth", () => {
  const input = batch(offer("A", "DoubleTap", "", true));
  const market = {
    candle: (s: string, k: number) => ({
      ...input.market.candle(s, k)!,
      turnover: k === 0 ? 0.1 : 1,
    }),
  };
  expect(ridge.selectEntries({ ...input, market }).ranked).toEqual([]);
  expect(() => ridge.selectEntries({ ...input, closedAt: 1 })).toThrow(
    "causal fit",
  );
  expect(() =>
    ridge.selectEntries({ ...input, breadthPct: undefined }),
  ).toThrow("market data");
});

it("preserves the original policy by default and ignores stale candles", () => {
  const legacy = ridge.parseConfig({});
  expect(ridge.requiresMarketBreadth?.(legacy)).toBe(false);
  const input = batch(offer("A"), offer("B"));
  expect(ridge.selectEntries({ ...input, config: legacy }).ranked).toEqual([]);
  const market = {
    candle: (symbol: string, ago: number) => {
      const row = input.market.candle(symbol, ago)!;
      return symbol === "A" && ago === 1
        ? { ...row, timestamp: row.timestamp - 900000 }
        : row;
    },
  };
  expect(ridge.selectEntries({ ...input, market }).ranked).toEqual([]);
});
