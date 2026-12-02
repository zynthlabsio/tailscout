// Brief writer: short written research briefs for the top-ranked candidates.
//
// Briefs are generated deterministically from the scored evidence pack —
// every figure in the text comes from the candidate record itself, so a
// brief can never state a number the API did not provide. An optional LLM
// polish pass exists behind LLM_POLISH=true in the environment, but it is
// off by default and the pipeline never depends on it.

const usd = (n) =>
  n == null
    ? "n/a"
    : "$" +
      n.toLocaleString("en-US", {
        maximumFractionDigits: n < 1 ? 6 : n < 1000 ? 2 : 0,
      });
const pct = (n) => (n == null ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`);
const plain = (n, d = 1) => (n == null ? "n/a" : n.toFixed(d));

function ageText(hours) {
  if (hours == null) return "of unknown age";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} minutes old`;
  if (hours < 48) return `${hours.toFixed(1)} hours old`;
  return `${(hours / 24).toFixed(1)} days old`;
}

function factorSentence(key, f) {
  const i = f.inputs || {};
  switch (key) {
    case "liquidity":
      return `Liquidity depth scores ${plain(f.score)}/100 on ${usd(i.reserveUsd)} of pool reserve`;
    case "turnover":
      return `Turnover scores ${plain(f.score)}/100 — 24h volume is ${plain(i.volLiqRatio, 2)}x the reserve (healthiest near 1.5x)`;
    case "momentum":
      return `Momentum scores ${plain(f.score)}/100 (1h ${pct(i.changeH1)}, 6h ${pct(i.changeH6)}, 24h ${pct(i.changeH24)})`;
    case "stability":
      return `Stability scores ${plain(f.score)}/100 — short windows move ${plain(i.avgShortMovePct, 2)}% on average`;
    case "poolAge":
      return `Pool age scores ${plain(f.score)}/100 — the pool is ${ageText(i.ageHours)}`;
    case "breadth":
      return `Trader breadth scores ${plain(f.score)}/100 with ${(i.uniqueTraders24h ?? 0).toLocaleString("en-US")} unique traders in 24h`;
    default:
      return `${f.label} scores ${plain(f.score)}/100`;
  }
}

function changeCall(weakestKey, weakest, c) {
  const i = weakest.inputs || {};
  switch (weakestKey) {
    case "liquidity":
      return `The binding constraint is liquidity: the reserve factor reaches 50/100 at roughly $31,600 of reserve and 100/100 at $1,000,000, versus ${usd(i.reserveUsd)} now.`;
    case "turnover":
      return `Turnover is the drag: at ${plain(i.volLiqRatio, 2)}x, 24h volume versus reserve sits away from the ~1.5x centre the model rewards — sustained volume near that band would lift the score.`;
    case "momentum":
      return `Momentum is the drag: the blended 1h/6h/24h move is ${plain(i.blended)}%. Holding a positive 24h trend without a short-window reversal would lift this factor first.`;
    case "stability":
      return `Stability is the drag: short windows average a ${plain(i.avgShortMovePct, 2)}% move. If that calms below roughly 8% while volume holds, this factor recovers fastest.`;
    case "poolAge":
      return `Time is the drag: the age factor ramps to 100/100 at 7 days and this pool is ${ageText(i.ageHours)}. The call revisits itself as the pool seasons — if it survives.`;
    case "breadth":
      return `Breadth is the drag: ${(i.uniqueTraders24h ?? 0).toLocaleString("en-US")} unique traders in 24h is a narrow base. A wider trader base, without one-sided flow, would lift the score.`;
    default:
      return `The weakest factor is ${weakest.label} at ${plain(weakest.score)}/100; improvement there moves the overall score most.`;
  }
}

/** Build one brief object (+ markdown) for a scored candidate. */
export function buildBrief(c, cycleId) {
  const entries = Object.entries(c.factors || {}).sort((a, b) => b[1].score - a[1].score);
  const strongest = entries.slice(0, 2);
  const [weakestKey, weakest] = entries[entries.length - 1] || [];
  const t = c.transactions?.h24 || {};

  const headline = `${c.symbol || "UNKNOWN"} — TailScout score ${plain(c.score)}/100 (rank #${c.rank})`;
  const whatItIs =
    `${c.name || c.symbol || "This token"} (${c.symbol || "?"}) trades on Solana in the ` +
    `${c.poolName || "SOL"} pool, ${ageText(c.ageHours)}. It surfaced via ` +
    `${(c.sources || [c.source]).join(" + ")} on CoinGecko's onchain data, at a fully ` +
    `diluted valuation of ${usd(c.fdvUsd)}.`;
  const why = strongest.map(([k, f]) => factorSentence(k, f)).join(". ") + ".";
  const numbers =
    `Price ${usd(c.priceUsd)} (${pct(c.priceChangePct?.h24)} in 24h) · 24h volume ` +
    `${usd(c.volumeUsd?.h24)} · reserve ${usd(c.reserveUsd)} · ` +
    `${t.buys ?? "n/a"} buys / ${t.sells ?? "n/a"} sells in 24h.`;
  const risks = c.riskFlags?.length
    ? c.riskFlags.join(" ")
    : "No threshold risk flags fired this cycle. That is a statement about the published checks, not a guarantee — long-tail tokens remain high-risk by nature.";
  const change = weakest ? changeCall(weakestKey, weakest, c) : "No factor breakdown available this cycle.";

  const markdown = [
    `## ${headline}`,
    "",
    whatItIs,
    "",
    `**Why it scored:** ${why}`,
    "",
    `**The numbers:** ${numbers}`,
    "",
    `**Risks:** ${risks}`,
    "",
    `**What would change the call:** ${change}`,
    "",
    "_Research only — not financial advice. Data by Coingecko API._",
  ].join("\n");

  return {
    mint: c.mint,
    symbol: c.symbol,
    name: c.name,
    rank: c.rank,
    score: c.score,
    cycleId,
    headline,
    whatItIs,
    whyItScored: why,
    numbers,
    risks,
    whatWouldChangeTheCall: change,
    markdown,
  };
}

/** Briefs for the top K ranked candidates. */
export function buildBriefs(ranked, cycleId, k = 5) {
  return ranked.slice(0, k).map((c) => buildBrief(c, cycleId));
}
