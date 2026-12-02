// Digest: the canonical, hashable record of one TailScout cycle.
//
// The digest is what gets anchored on Solana. It contains the ranked list
// (mint, symbol, score), the brief headlines, and the cycle metadata —
// enough for anyone to verify later exactly what the agent concluded and
// when. Canonical JSON (recursively sorted keys) makes the SHA-256 hash
// reproducible by any third party from the published digest file.

import { createHash } from "node:crypto";

export function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function buildDigest({ cycleId, scannedAt, ranked, briefs, context }) {
  const digest = {
    product: "TailScout",
    version: 1,
    cycleId,
    scannedAt,
    candidateCount: ranked.length,
    ranked: ranked.map((c) => ({
      rank: c.rank,
      mint: c.mint,
      symbol: c.symbol,
      score: c.score,
      riskFlags: c.riskFlags?.length || 0,
    })),
    briefs: briefs.map((b) => ({ mint: b.mint, symbol: b.symbol, headline: b.headline })),
    trendingContext: (context?.trendingSearch || []).map((t) => t.symbol),
    dataSource: "CoinGecko API (onchain Solana pools + token markets)",
  };
  digest.sha256 = sha256Hex(canonicalJson(digest));
  return digest;
}
