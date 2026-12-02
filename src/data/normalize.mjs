// Normalization: raw CoinGecko onchain responses -> candidate records.
//
// A candidate is one Solana token, seen through its most liquid tracked pool.
// All figures are taken verbatim from the API response; nothing is estimated
// or invented here. Missing values stay null and are handled by the scorer.

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function includedIndex(response) {
  const idx = new Map();
  for (const item of response?.included || []) idx.set(item.id, item.attributes || {});
  return idx;
}

function mapWindows(obj, keys) {
  const out = {};
  for (const k of keys) out[k] = num(obj?.[k]);
  return out;
}

const PCT_WINDOWS = ["m5", "m15", "m30", "h1", "h6", "h24"];
const VOL_WINDOWS = ["m5", "m15", "m30", "h1", "h6", "h24"];
const TXN_WINDOWS = ["m5", "m15", "m30", "h1", "h6", "h24"];

/**
 * Normalize one pools response (trending or new) into candidate records.
 * @param {object} response raw API response with `data` + `included`
 * @param {"trending"|"new"} source which feed the pools came from
 */
export function normalizePools(response, source) {
  const tokens = includedIndex(response);
  const out = [];
  for (const pool of response?.data || []) {
    const a = pool.attributes || {};
    const baseRel = pool.relationships?.base_token?.data?.id;
    const base = tokens.get(baseRel) || {};
    const mint = base.address;
    if (!mint) continue;

    const txns = {};
    for (const w of TXN_WINDOWS) {
      const t = a.transactions?.[w];
      if (t) {
        txns[w] = {
          buys: num(t.buys),
          sells: num(t.sells),
          buyers: num(t.buyers),
          sellers: num(t.sellers),
          uniqueTraders: num(t.unique_traders),
        };
      }
    }

    const createdAt = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
    out.push({
      mint,
      symbol: base.symbol || null,
      name: base.name || null,
      decimals: base.decimals ?? null,
      imageUrl: base.image_url || null,
      poolAddress: a.address || null,
      poolName: a.name || null,
      source,
      priceUsd: num(a.base_token_price_usd),
      fdvUsd: num(a.fdv_usd),
      marketCapUsd: num(a.market_cap_usd),
      reserveUsd: num(a.reserve_in_usd),
      volumeUsd: mapWindows(a.volume_usd, VOL_WINDOWS),
      priceChangePct: mapWindows(a.price_change_percentage, PCT_WINDOWS),
      transactions: txns,
      poolCreatedAt: createdAt,
      ageHours: createdAt ? Math.max(0, (Date.now() - createdAt) / 3_600_000) : null,
    });
  }
  return out;
}

/**
 * Merge candidates from several feeds by mint. The record from the pool with
 * the deepest reserve wins for market figures; feed membership is unioned so
 * a token trending AND newly created is visible as both.
 */
export function mergeCandidates(...lists) {
  const byMint = new Map();
  for (const list of lists) {
    for (const c of list) {
      const prev = byMint.get(c.mint);
      if (!prev) {
        byMint.set(c.mint, { ...c, sources: [c.source] });
        continue;
      }
      if (!prev.sources.includes(c.source)) prev.sources.push(c.source);
      if ((c.reserveUsd || 0) > (prev.reserveUsd || 0)) {
        byMint.set(c.mint, { ...c, sources: prev.sources });
      }
    }
  }
  return [...byMint.values()];
}

/** Enrich candidates with batch token market data (keyed by mint). */
export function enrichWithTokenMarkets(candidates, tokenMultiData) {
  const byMint = new Map();
  for (const t of tokenMultiData || []) {
    const a = t.attributes || {};
    if (a.address) byMint.set(a.address, a);
  }
  for (const c of candidates) {
    const a = byMint.get(c.mint);
    if (!a) continue;
    c.tokenPriceUsd = num(a.price_usd);
    c.tokenFdvUsd = num(a.fdv_usd);
    c.tokenMarketCapUsd = num(a.market_cap_usd);
    c.tokenVolumeUsd = mapWindows(a.volume_usd, VOL_WINDOWS);
    c.totalSupply = num(a.total_supply);
    c.holders = a.holders ?? null;
    if (!c.imageUrl && a.image_url) c.imageUrl = a.image_url;
  }
  return candidates;
}

/** Compact trending-search summary (majors context for the digest header). */
export function normalizeTrendingSearch(response) {
  return (response?.coins || []).slice(0, 7).map(({ item }) => ({
    id: item.id,
    symbol: item.symbol,
    name: item.name,
    priceUsd: num(item.data?.price),
    change24hPct: num(item.data?.price_change_percentage_24h?.usd),
  }));
}
