import type {
  PortfolioEntryBatch,
  PortfolioEntryCandidate,
  PortfolioEntrySelection,
} from "@tradejs/types";
import {
  allowsException,
  candidateFeatures,
  m15,
  sourceNames,
  type SourceName,
} from "./policy";

import fit from "./fit-f.json";
type Kind = "normal" | "confirmed" | "flag" | "trend";
interface Fit {
  mean: number[];
  scale: number[];
  coefficients: number[];
  cutoff: number;
  latestKnown: number;
}
interface Context {
  pattern?: string;
  recoverable: boolean;
  rangeLocation: number | null;
  turnover: number | null;
  rangeBps: number;
  btc60: number;
  breadth: number;
}
const extraNames = [
  "Flag",
  "Diamond",
  "Gartley",
  "HeadAndShoulders",
  "logCount",
  "logGroup",
  "breadth",
  "btc15",
  "btc60",
  "quality",
  "qualityMissing",
  "softReject",
  "location20",
  "locationMissing",
  "additional",
  "delayed",
  "riskShare",
  "turnover20",
  "turnoverMissing",
  "turnoverRangeInteraction",
] as const;

function predict(model: Fit, x: number[], asOf: number) {
  if (!(
    model.latestKnown < model.cutoff &&
    model.cutoff <= asOf &&
    model.coefficients.length === x.length + 1 &&
    model.mean.length === x.length &&
    model.scale.length === x.length
  ))
    throw Error("Invalid fit boundary or schema");
  const value = x.reduce(
    (s, v, i) =>
      s + ((v - model.mean[i]) * model.coefficients[i + 1]) / model.scale[i],
    model.coefficients[0],
  );
  if (!Number.isFinite(value)) throw Error("Invalid model score");
  return value;
}
function context(
  batch: PortfolioEntryBatch,
  c: PortfolioEntryCandidate,
  breadth: number,
): Context | undefined {
  const bar = (s: string, k: number) => {
    const x = batch.market.candle(s, k);
    return x?.timestamp === batch.closedAt - (k + 1) * m15 ? x : undefined;
  };
  const now = bar(c.symbol, 0),
    btc = bar("BTCUSDT", 0),
    prior = bar("BTCUSDT", 4);
  if (!now || !btc || !prior || !(now.close > 0 && prior.close > 0)) return;
  let amount = 0,
    hi = now.high,
    lo = now.low;
  for (let k = 0; k < 20; k++) {
    const a = bar(c.symbol, k);
    if (!a) return;
    amount += a.turnover;
    hi = Math.max(hi, a.high);
    lo = Math.min(lo, a.low);
  }
  const loc = hi > lo ? (now.close - lo) / (hi - lo) : null;
  return {
    pattern: c.pattern,
    recoverable: c.recoverable === true,
    rangeLocation: loc === null || c.direction === "LONG" ? loc : 1 - loc,
    turnover: amount > 0 ? (now.turnover * 20) / amount : null,
    rangeBps: ((now.high - now.low) / now.close) * 10000,
    btc60: (btc.close / prior.close - 1) * 10000,
    breadth,
  };
}

export function selectF(batch: PortfolioEntryBatch): PortfolioEntrySelection {
  const { closedAt, market, capacity: cap, breadthPct } = batch;
  if (!batch.candidates.length) return { ranked: [], pending: [] };
  if (
    !cap ||
    !Number.isInteger(cap.available) ||
    cap.available < 0 ||
    cap.available > 5 ||
    !Number.isSafeInteger(closedAt) ||
    closedAt < fit.from ||
    fit.latestCalibrationKnown >= fit.from ||
    breadthPct === undefined ||
    !Number.isFinite(breadthPct) ||
    breadthPct < 0 ||
    breadthPct > 100
  )
    throw Error(
      "RidgeM15 F needs aligned market data, a causal fit and portfolio capacity",
    );
  const contexts = new Map<string, Context>();
  const candidates = batch.candidates.filter((c) => {
    const z = context(batch, c, breadthPct);
    if (!z) return false;
    contexts.set(c.id, z);
    return true;
  });
  const btc = (i: number) => market.candle("BTCUSDT", i);
  const count = new Set(batch.candidates.map((c) => c.symbol)).size;
  function ctx(c: PortfolioEntryCandidate) {
    const z = contexts.get(c.id);
    if (!z || ![z.breadth, z.btc60, z.rangeBps].every(Number.isFinite))
      throw Error("Missing signal context");
    return z;
  }
  const group = new Set(
    candidates
      .filter((c) => {
        const z = ctx(c);
        return (
          !c.gate.approved &&
          !c.gate.explicitHardBlock &&
          z.recoverable &&
          c.strategy === "TradingPatterns" &&
          c.direction === "SHORT" &&
          z.pattern === "Flag" &&
          z.btc60 > 0 &&
          z.breadth > 25
        );
      })
      .map((c) => c.symbol),
  );
  const options = candidates.flatMap((c) => {
    const z = ctx(c);
    if (z.turnover !== null && z.turnover < 0.5 && z.rangeBps >= 50) return [];
    if (!sourceNames.includes(c.strategy as SourceName))
      throw Error("Unexpected strategy");
    const model = {
      ...c.gate,
      strategy: c.strategy as SourceName,
      symbol: c.symbol,
      direction: c.direction,
      stop: c.stop,
      target: c.targets[0],
    };
    if (!Number.isFinite(model.stop) || !Number.isFinite(model.target))
      return [];
    const base = candidateFeatures(
      model,
      (i) => market.candle(c.symbol, i),
      btc,
    );
    if (!base) return [];

    const tp = c.strategy === "TradingPatterns";
    const soft =
      !c.gate.approved &&
      !c.gate.explicitHardBlock &&
      !!c.gate.reason?.startsWith("AI_QUALITY_BELOW_MIN (");
    let kind: Kind = "normal";
    let share = 1;
    if (c.gate.approved) {
      if (
        (tp && z.pattern === "HeadAndShoulders" && c.direction === "SHORT") ||
        (c.strategy === "HeadAndShoulders" && c.direction === "LONG")
      )
        share = 0.5;
    } else if (
      soft &&
      z.recoverable &&
      tp &&
      c.direction === "SHORT" &&
      z.pattern === "Flag" &&
      group.size >= 2 &&
      group.has(c.symbol) &&
      z.btc60 > 0 &&
      z.breadth > 25
    ) {
      kind = "flag";
      share = 0.3;
    } else if (
      soft &&
      z.recoverable &&
      c.strategy === "TrendShift" &&
      c.direction === "SHORT" &&
      z.rangeLocation !== null &&
      z.rangeLocation < 0.8 &&
      z.rangeBps >= 400
    ) {
      kind = "trend";
      share = 0.2;
    } else if (
      c.targets.length === 1 &&
      allowsException({
        ...model,
        score: Number.MAX_VALUE,
      })
    ) {
      kind = "confirmed";
      share = 0.5;
    } else return [];

    const latest = btc(0),
      previous = btc(1);
    if (!latest || !previous) return [];
    const expanded = [
      ...base,
      ...extraNames.slice(0, 4).map((k) => Number(z.pattern === k)),
      Math.log1p(count),
      Math.log1p(group.size),
      z.breadth / 100,
      Math.log(latest.close / previous.close),
      z.btc60 / 10000,
      c.gate.rawQuality ?? 0,
      Number(c.gate.rawQuality == null),
      Number(soft),
      z.rangeLocation ?? 0.5,
      Number(z.rangeLocation == null),
      Number(kind !== "normal"),
      Number(kind === "confirmed"),
      share,
      Math.log1p(z.turnover ?? 1),
      Number(z.turnover === null),
      (Math.log1p(z.turnover ?? 1) * z.rangeBps) / 10000,
    ];
    if (
      expanded.length !== 21 + extraNames.length ||
      !expanded.every(Number.isFinite)
    )
      throw Error("Bad features");
    const score = predict(
      kind === "normal" ? fit.normal : fit.extra,
      expanded,
      closedAt,
    );
    const accepted =
      kind === "normal" ||
      score >=
        (kind === "confirmed"
          ? fit.thresholds.confirmed
          : fit.thresholds.direct);
    return [
      {
        id: c.id,
        symbol: c.symbol,
        strategy: c.strategy as SourceName,
        kind,
        share,
        accepted,

        priority: score * ((batch.config?.MAX_LOSS_VALUE ?? 10) * share),
      },
    ];
  });
  options.sort(
    (a, b) =>
      b.priority - a.priority ||
      sourceNames.indexOf(a.strategy) - sourceNames.indexOf(b.strategy) ||
      a.symbol.localeCompare(b.symbol),
  );
  const ranked: string[] = [];
  const pending: { candidateId: string; confirmAt: number }[] = [];
  const reductions: { candidateId: string; fraction: number }[] = [];
  const used = new Set(cap.occupied);
  let slots = cap.available;
  for (const x of options) {
    if (!x.accepted) continue;

    if (used.has(x.symbol) || slots <= 0 || (x.kind !== "normal" && slots <= 1))
      continue;
    used.add(x.symbol);
    slots--;
    if (x.kind === "confirmed")
      pending.push({ candidateId: x.id, confirmAt: closedAt + m15 });
    else {
      ranked.push(x.id);
      if (x.share < 1)
        reductions.push({ candidateId: x.id, fraction: x.share });
    }
  }
  return { ranked, pending, reductions };
}
