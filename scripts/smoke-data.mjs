// Phase 1 smoke test: live CoinGecko fetch -> normalize -> merge -> enrich.
// Usage: node scripts/smoke-data.mjs
import {
  searchTrending,
  solanaNewPools,
  solanaTokensMulti,
  solanaTrendingPools,
  COINGECKO_ATTRIBUTION,
} from "../src/data/coingecko.mjs";
import {
  enrichWithTokenMarkets,
  mergeCandidates,
  normalizePools,
  normalizeTrendingSearch,
} from "../src/data/normalize.mjs";

const [trendingRes, newRes, searchRes] = [
  await solanaTrendingPools(1),
  await solanaNewPools(1),
  await searchTrending(),
];

const trending = normalizePools(trendingRes, "trending");
const fresh = normalizePools(newRes, "new");
let candidates = mergeCandidates(trending, fresh);
const markets = await solanaTokensMulti(candidates.map((c) => c.mint));
candidates = enrichWithTokenMarkets(candidates, markets);

console.log(`trending pools: ${trending.length}, new pools: ${fresh.length}`);
console.log(`merged candidates: ${candidates.length}, enriched: ${candidates.filter((c) => c.tokenPriceUsd != null).length}`);
console.log("trending search (context):", normalizeTrendingSearch(searchRes).map((t) => t.symbol).join(", "));
const sample = candidates[0];
console.log("sample candidate:", JSON.stringify(sample, null, 2).slice(0, 900));
console.log("attribution:", COINGECKO_ATTRIBUTION);
