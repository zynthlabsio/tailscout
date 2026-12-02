// Normalization: raw CoinGecko responses -> candidate records.
//
// A candidate is one Solana token, represented by its deepest/most relevant
// pool, carrying the full evidence pack the scoring engine consumes:
// price, FDV, market cap, reserve, volume and price-change windows
// (m5/m15/m30/h1/h6/h24), per-window transaction counts, and pool age.
// Batch token-market data from the multi endpoint is layered on top by
// enrichWithTokenMarkets() as tokenPriceUsd/tokenFdvUsd/... fields.
//
// All numeric API values arrive as strings; everything is coerced here so
// downstream code only ever sees numbers or null.

const WINDOWS = ["m5", "m15", "m30", "h1", "h6", "h24"];

const num = (v) => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const int = (v) => {
  const n = num(v);
  return n == null ? null : Math.trunc(n);
};

/** { m5: "1.23", ... } -> { m5: 1.23, ..., } with null for missing windows. */
function windowNums(obj) {
  const out = {};
  for (const w of WINDOWS) out[w] = num(obj?.[w]);
  return out;
}

/** Pool transaction windows, with unique trader counts per window. */
function windowTransactions(obj) {
  const out = {};
  for (const w of WINDOWS) {
    const t = obj?.[w];
    out[w] = t
      ? {
          buys: int(t.buys),
          sells: int(t.sells),
          buyers: int(t.buyers),
          sellers: int(t.sellers),
          uniqueTraders: int(t.unique_traders),
        }
      : { buys: null, sells: null, buyers: null, sellers: null, uniqueTraders: null };
  }
  return out;
}

const stripNetwork = (id) =>
  typeof id === "string" ? id.replace(/^solana_/, "") : null;

/**
 * One pool-list response (trending or new) -> candidate records.
 * `source` is the feed label ("trending" | "new") recorded on each record.
 * Token identity/metadata comes from the response's included base tokens.
 */
export function normalizePools(response, source) {
  const includedTokens = new Map();
  for (const inc of response?.included || []) {
    if (inc?.type === "token") includedTokens.set(inc.id, inc.attributes || {});
  }

  const now = Date.now();
  const candidates = [];
  for (const pool of response?.data || []) {
    const a = pool?.attributes || {};
    const baseRel = pool?.relationships?.base_token?.data;
    const mint = stripNetwork(baseRel?.id) || stripNetwork(a.address);
    if (!mint) continue;
    const token = includedTokens.get(baseRel?.id) || {};
    const createdMs = a.pool_created_at ? Date.parse(a.pool_created_at) : null;

    candidates.push({
      mint,
      symbol: token.symbol ?? null,
      name: token.name ?? null,
      decimals: token.decimals ?? null,
      imageUrl: token.image_url ?? null,
      poolAddress: a.address ?? stripNetwork(pool?.id),
      poolName: a.name ?? null,
      source,
      priceUsd: num(a.base_token_price_usd),
      fdvUsd: num(a.fdv_usd),
      marketCapUsd: num(a.market_cap_usd),
      reserveUsd: num(a.reserve_in_usd),
      volumeUsd: windowNums(a.volume_usd),
      priceChangePct: windowNums(a.price_change_percentage),
      transactions: windowTransactions(a.transactions),
      poolCreatedAt: createdMs,
      ageHours:
        createdMs != null ? Math.max(0, (now - createdMs) / 3_600_000) : null,
      sources: [source],
    });
  }
  return candidates;
}

/**
 * Merge any number of candidate lists by mint. When the same token appears
 * in several feeds (or several pools), the record from the pool with the
 * deepest reserve wins; feed membership is unioned into `sources`, and
 * `source` keeps the winning record's own feed label.
 */
export function mergeCandidates(...lists) {
  const byMint = new Map();
  for (const list of lists) {
    for (const c of list || []) {
      if (!c?.mint) continue;
      const prev = byMint.get(c.mint);
      if (!prev) {
        byMint.set(c.mint, { ...c, sources: [...(c.sources || [c.source])] });
        continue;
      }
      const sources = [
        ...new Set([...(prev.sources || []), ...(c.sources || [c.source])]),
      ];
      const winner = (c.reserveUsd ?? -1) > (prev.reserveUsd ?? -1) ? c : prev;
      byMint.set(c.mint, { ...winner, sources });
    }
  }
  return [...byMint.values()];
}

/**
 * Layer batch token-market data (tokens/multi response) onto candidates:
 * token-level price/FDV/market-cap/volume, total supply and holder count.
 * Also backfills identity fields (symbol/name/decimals/imageUrl) when the
 * pool feed did not carry them.
 */
export function enrichWithTokenMarkets(candidates, markets) {
  const byAddress = new Map();
  for (const t of markets?.data || []) {
    const a = t?.attributes || {};
    if (a.address) byAddress.set(a.address, a);
  }
  return (candidates || []).map((c) => {
    const a = byAddress.get(c.mint);
    if (!a) {
      return {
        ...c,
        tokenPriceUsd: null,
        tokenFdvUsd: null,
        tokenMarketCapUsd: null,
        tokenVolumeUsd: windowNums(null),
        totalSupply: null,
        holders: null,
      };
    }
    return {
      ...c,
      symbol: c.symbol ?? a.symbol ?? null,
      name: c.name ?? a.name ?? null,
      decimals: c.decimals ?? a.decimals ?? null,
      imageUrl: c.imageUrl ?? a.image_url ?? null,
      tokenPriceUsd: num(a.price_usd),
      tokenFdvUsd: num(a.fdv_usd),
      tokenMarketCapUsd: num(a.market_cap_usd),
      tokenVolumeUsd: windowNums(a.volume_usd),
      totalSupply: num(a.total_supply),
      holders: int(a.holders_count ?? a.holders),
    };
  });
}

/** Trending-search response -> compact context list for the digest. */
export function normalizeTrendingSearch(response) {
  return (response?.coins || [])
    .map((entry) => {
      const item = entry?.item || {};
      return {
        id: item.id ?? null,
        name: item.name ?? null,
        symbol: item.symbol ?? null,
        marketCapRank: item.market_cap_rank ?? null,
      };
    })
    .filter((t) => t.symbol);
}
