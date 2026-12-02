// TailScout cycle runner: scan -> score -> brief -> digest -> anchor -> publish.
//
// Usage:
//   node scripts/run-cycle.mjs              full cycle incl. devnet anchor
//   node scripts/run-cycle.mjs --no-anchor  skip the on-chain anchor
//   TAILSCOUT_OFFLINE=1 node scripts/run-cycle.mjs --no-anchor
//                                           replay the recorded fixtures
//
// Outputs: data/cycles/<cycleId>/ (ranked.json, briefs.json, digest.json)
// and the static dashboard in dist/.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scan } from "../src/agent/scanner.mjs";
import { rankCandidates } from "../src/agent/scoring.mjs";
import { buildBriefs } from "../src/agent/briefs.mjs";
import { buildDigest } from "../src/agent/digest.mjs";
import { anchorDigest } from "../src/chain/anchor.mjs";
import { generateDashboard } from "../src/web/dashboard.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const noAnchor = process.argv.includes("--no-anchor");

const now = new Date();
const cycleId =
  now.toISOString().slice(0, 10).replaceAll("-", "") +
  "-" +
  now.toISOString().slice(11, 16).replace(":", "");

console.log(`[tailscout] cycle ${cycleId} — scanning…`);
const { scannedAt, candidates, context } = await scan();
console.log(`[tailscout] ${candidates.length} candidates from CoinGecko`);

const ranked = rankCandidates(candidates);
const briefs = buildBriefs(ranked, cycleId, 5);
const digest = buildDigest({ cycleId, scannedAt, ranked, briefs, context });

const cycleDir = join(ROOT, "data", "cycles", cycleId);
mkdirSync(cycleDir, { recursive: true });
writeFileSync(join(cycleDir, "ranked.json"), JSON.stringify(ranked, null, 2));
writeFileSync(join(cycleDir, "briefs.json"), JSON.stringify(briefs, null, 2));

if (!noAnchor) {
  try {
    digest.anchor = await anchorDigest(digest);
    console.log(`[tailscout] anchored on Solana devnet: ${digest.anchor.signature}`);
  } catch (err) {
    digest.anchorError = String(err.message || err);
    console.error(`[tailscout] anchor failed (digest still published): ${digest.anchorError}`);
  }
}
writeFileSync(join(cycleDir, "digest.json"), JSON.stringify(digest, null, 2));

const { indexPath, briefCount } = generateDashboard({ ranked, briefs, digest });
console.log(`[tailscout] dashboard: ${indexPath} (${briefCount} brief pages)`);
console.log(
  JSON.stringify(
    {
      cycleId,
      candidates: ranked.length,
      top5: ranked.slice(0, 5).map((c) => ({ symbol: c.symbol, score: c.score })),
      digestSha256: digest.sha256,
      anchor: digest.anchor?.signature || null,
      anchorError: digest.anchorError || null,
    },
    null,
    2,
  ),
);
// Exit explicitly: RPC HTTP keep-alive sockets would otherwise hold the
// event loop open after the cycle is complete.
process.exit(0);
