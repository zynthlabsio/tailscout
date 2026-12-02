// Scanner: one monitoring pass over Solana's long tail on CoinGecko.
//
// Pulls trending pools (2 pages), new pools (1 page) and the trending-search
// context, normalizes everything into candidate records, merges by mint and
// enriches with batch token market data. Output is the evidence pack the
// scoring engine and brief writer consume.

import {
  searchTrending,
  solanaNewPools,
  solanaTokensMulti,
  solanaTrendingPools,
} from "../data/coingecko.mjs";
import {
  enrichWithTokenMarkets,
  mergeCandidates,
  normalizePools,
  normalizeTrendingSearch,
} from "../data/normalize.mjs";

const MAX_CANDIDATES = 60;

export async function scan() {
  const [trending1, trending2, newPools, search] = [
    await solanaTrendingPools(1),
    await solanaTrendingPools(2),
    await solanaNewPools(1),
    await searchTrending(),
  ];

  let candidates = mergeCandidates(
    normalizePools(trending1, "trending"),
    normalizePools(trending2, "trending"),
    normalizePools(newPools, "new"),
  );

  // Cap the cycle: deepest reserves first, so enrichment budget goes to the
  // pools with real markets behind them.
  candidates.sort((a, b) => (b.reserveUsd || 0) - (a.reserveUsd || 0));
  candidates = candidates.slice(0, MAX_CANDIDATES);

  const markets = await solanaTokensMulti(candidates.map((c) => c.mint));
  candidates = enrichWithTokenMarkets(candidates, markets);

  return {
    scannedAt: new Date().toISOString(),
    candidates,
    context: { trendingSearch: normalizeTrendingSearch(search) },
  };
}
