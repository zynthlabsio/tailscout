// Scoring engine: a deterministic, fully transparent factor model.
//
// Every candidate gets a 0–100 score that decomposes into six factors, each
// computed from the candidate's CoinGecko evidence pack with published
// formulas (see docs/SCORING.md — the code and the doc are kept in sync).
// No ML, no hidden state, no randomness: the same evidence pack always
// produces the same score. If a factor's inputs are missing, the factor is
// dropped and the remaining weights renormalize.

const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));
const log10 = (v) => (v != null && v > 0 ? Math.log10(v) : null);

// Factor 1 — Liquidity depth (weight 25).
// Log scale: $1k reserve -> 0, $1M reserve -> 100.
function liquidity(c) {
  const l = log10(c.reserveUsd);
  if (l === null) return null;
  return { score: clamp(((l - 3) / 3) * 100), inputs: { reserveUsd: c.reserveUsd } };
}

// Factor 2 — Turnover: 24h volume / reserve (weight 20).
// Healthiest around a ratio of ~1.5; fades for dead pools (ratio -> 0) and
// for extreme churn (ratio > ~30 suggests wash/manipulation risk).
function turnover(c) {
  const vol = c.volumeUsd?.h24;
  if (vol == null || !c.reserveUsd) return null;
  const ratio = vol / c.reserveUsd;
  if (ratio <= 0) return { score: 0, inputs: { volLiqRatio: 0 } };
  const d = Math.log10(ratio) - Math.log10(1.5);
  return {
    score: clamp(100 * Math.exp(-(d * d) / (2 * 0.85 * 0.85))),
    inputs: { volLiqRatio: ratio },
  };
}

// Factor 3 — Momentum (weight 20).
// Blend of h1/h6/h24 price change (each clamped), mapped so 0% -> 50,
// +100% -> 100, -100% -> 0.
function momentum(c) {
  const p = c.priceChangePct || {};
  const parts = [
    [p.h1, 0.25, -100, 200],
    [p.h6, 0.35, -100, 200],
    [p.h24, 0.4, -100, 200],
  ].filter(([v]) => v != null);
  if (!parts.length) return null;
  const wSum = parts.reduce((s, [, w]) => s + w, 0);
  const blended = parts.reduce((s, [v, w, lo, hi]) => s + w * clamp(v, lo, hi), 0) / wSum;
  return {
    score: clamp(50 + blended * 0.5),
    inputs: { changeH1: p.h1, changeH6: p.h6, changeH24: p.h24, blended },
  };
}

// Factor 4 — Stability (weight 15): inverse short-window whipsaw.
// Average absolute m5/m15/m30 move; 0% -> 100, ~17%+ -> 0.
function stability(c) {
  const p = c.priceChangePct || {};
  const moves = [p.m5, p.m15, p.m30].filter((v) => v != null).map(Math.abs);
  if (!moves.length) return null;
  const avg = moves.reduce((s, v) => s + v, 0) / moves.length;
  return { score: clamp(100 - avg * 6), inputs: { avgShortMovePct: avg } };
}

// Factor 5 — Pool age (weight 10).
// Brand-new pools are unproven; the score ramps in log space from 25 at
// creation to 100 at 7 days and stays there.
function poolAge(c) {
  if (c.ageHours == null) return null;
  const t = clamp(Math.log10(1 + c.ageHours) / Math.log10(1 + 168), 0, 1);
  return { score: 25 + 75 * t, inputs: { ageHours: c.ageHours } };
}

// Factor 6 — Trader breadth & balance (weight 10).
// Unique traders in 24h on a log scale (10 -> ~0, 5,000 -> 100), blended
// with buy/sell balance (a 50/50 split scores best; one-sided flow fades).
function breadth(c) {
  const t = c.transactions?.h24;
  if (!t || t.uniqueTraders == null) return null;
  const l = log10(t.uniqueTraders);
  const breadthScore = clamp(((l - 1) / (Math.log10(5000) - 1)) * 100);
  let score = breadthScore;
  const detail = { uniqueTraders24h: t.uniqueTraders };
  if (t.buys != null && t.sells != null && t.buys + t.sells > 0) {
    const buyRatio = t.buys / (t.buys + t.sells);
    const balanceScore = 100 - Math.abs(buyRatio - 0.5) * 2 * 60;
    score = 0.7 * breadthScore + 0.3 * balanceScore;
    detail.buyRatio24h = buyRatio;
  }
  return { score: clamp(score), inputs: detail };
}

export const FACTORS = [
  { key: "liquidity", label: "Liquidity depth", weight: 25, fn: liquidity },
  { key: "turnover", label: "Turnover (volume / liquidity)", weight: 20, fn: turnover },
  { key: "momentum", label: "Price momentum", weight: 20, fn: momentum },
  { key: "stability", label: "Short-window stability", weight: 15, fn: stability },
  { key: "poolAge", label: "Pool age", weight: 10, fn: poolAge },
  { key: "breadth", label: "Trader breadth & balance", weight: 10, fn: breadth },
];

/** Factual risk flags — fixed published thresholds, no judgement calls. */
export function riskFlags(c) {
  const flags = [];
  if (c.reserveUsd != null && c.reserveUsd < 5_000)
    flags.push(`Shallow pool: $${fmt(c.reserveUsd)} of reserve liquidity.`);
  if (c.ageHours != null && c.ageHours < 1)
    flags.push("Pool is less than 1 hour old — no track record yet.");
  if (c.volumeUsd?.h24 != null && c.volumeUsd.h24 < 1_000)
    flags.push(`Thin trading: only $${fmt(c.volumeUsd.h24)} of volume in 24h.`);
  const t = c.transactions?.h24;
  if (t?.buys != null && t?.sells != null && t.buys > 0 && t.sells > 2 * t.buys)
    flags.push("Sells outnumber buys by more than 2:1 over 24h.");
  if (c.priceChangePct?.h24 != null && c.priceChangePct.h24 < -50)
    flags.push(`Price is down ${Math.abs(c.priceChangePct.h24).toFixed(1)}% in 24h.`);
  if (c.reserveUsd && c.volumeUsd?.h24 != null && c.volumeUsd.h24 / c.reserveUsd > 30)
    flags.push("Volume is more than 30x the pool reserve in 24h — extreme churn.");
  return flags;
}

const fmt = (n) =>
  n >= 1_000_000
    ? (n / 1_000_000).toFixed(2) + "M"
    : n >= 1_000
      ? (n / 1_000).toFixed(1) + "k"
      : n.toFixed(0);

/** Score one candidate. Returns the candidate plus score/factors/flags. */
export function scoreCandidate(c) {
  const factors = {};
  let weighted = 0;
  let weightSum = 0;
  for (const f of FACTORS) {
    const r = f.fn(c);
    if (!r) continue;
    factors[f.key] = {
      label: f.label,
      weight: f.weight,
      score: Math.round(r.score * 10) / 10,
      inputs: r.inputs,
    };
    weighted += r.score * f.weight;
    weightSum += f.weight;
  }
  const score = weightSum ? Math.round((weighted / weightSum) * 10) / 10 : null;
  return { ...c, score, factors, riskFlags: riskFlags(c) };
}

/** Score and rank a candidate list, best first. */
export function rankCandidates(candidates) {
  return candidates
    .map(scoreCandidate)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))
    .map((c, i) => ({ ...c, rank: i + 1 }));
}
