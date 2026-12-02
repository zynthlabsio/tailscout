// CoinGecko data layer: the only module in TailScout that talks to the
// CoinGecko API. Everything downstream (scanner, scoring, briefs) consumes
// the raw responses through src/data/normalize.mjs.
//
// Transport, in order:
//   1. COINGECKO_API_KEY env var (or the local Analyst key file outside
//      this repo) -> direct HTTPS to api.coingecko.com with the key in
//      the x-cg-demo-api-key header. The key is read at call time and
//      never logged, committed, or written into this repo.
//   2. Fallback: the Muse CoinGecko connector helper
//      (~/workspace/custom-connectors/custom.coingecko/bin/coingecko_api.py),
//      invoked as `raw --path <path> --params <json>`. The helper attaches
//      the registered Demo key at request time via the connector's
//      surrogate mechanism, so the raw key never touches this process.
//
// Behaviour (kept in sync with ~/workspace/longtail/BUILD-LOG.md, Phase 1):
//   - Disk cache under data/cache/ with a 5-minute TTL.
//   - Every live response is also recorded under data/fixtures/ so a cycle
//     can be replayed offline with TAILSCOUT_OFFLINE=1.
//   - Live calls are paced 4.5 s apart (Demo plan rate limits) and retried
//     up to 3 times with backoff — the VM egress proxy intermittently
//     resets connections, and a 429 gets a longer wait.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const COINGECKO_ATTRIBUTION = "Data by Coingecko API";

const BASE_URL = "https://api.coingecko.com/api/v3";
const HELPER =
  "/home/hatch/workspace/custom-connectors/custom.coingecko/bin/coingecko_api.py";
const ROOT = new URL("../..", import.meta.url).pathname;
const CACHE_DIR = join(ROOT, "data", "cache");
const FIXTURE_DIR = join(ROOT, "data", "fixtures");
const CACHE_TTL_MS = 5 * 60 * 1000;
const PACE_MS = 4500;
const MAX_ATTEMPTS = 3;
const MULTI_CHUNK = 30; // CoinGecko onchain multi-token address limit

// Offline replay: TAILSCOUT_OFFLINE=1, or the runner's --fixture flag
// (used by the `demo-data` npm script).
const OFFLINE =
  process.env.TAILSCOUT_OFFLINE === "1" || process.argv.includes("--fixture");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- pacing ------------------------------------------------------------------
let lastLiveCallAt = 0;
async function pace() {
  const wait = lastLiveCallAt + PACE_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastLiveCallAt = Date.now();
}

// --- cache / fixture files -----------------------------------------------------
function fileStem(path, params) {
  const slug =
    path.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) ||
    "root";
  const digest = createHash("sha256")
    .update(path + "\n" + JSON.stringify(params || {}))
    .digest("hex")
    .slice(0, 16);
  return `${slug}--${digest}`;
}

async function readJsonFile(file) {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeJsonFile(file, value) {
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2));
}

// --- transports ------------------------------------------------------------------
async function fetchDirect(path, params, apiKey) {
  const qs = new URLSearchParams(
    Object.entries(params || {}).map(([k, v]) => [k, String(v)]),
  );
  const url = qs.toString() ? `${BASE_URL}${path}?${qs}` : `${BASE_URL}${path}`;
  const res = await fetch(url, {
    headers: { "x-cg-demo-api-key": apiKey, accept: "application/json" },
    redirect: "manual", // authenticated requests must not follow redirects
  });
  if (!res.ok) {
    const err = new Error(`CoinGecko ${path} -> HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function fetchViaHelper(path, params) {
  return new Promise((resolve, reject) => {
    execFile(
      "python3",
      [HELPER, "raw", "--path", path, "--params", JSON.stringify(params || {})],
      { timeout: 90_000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message).trim().split("\n").pop();
          const wrapped = new Error(`CoinGecko helper ${path} failed: ${detail}`);
          // The helper surfaces HTTP errors as tracebacks; pick out a 429 so
          // the retry loop can back off harder on rate limits.
          const m = String(stderr).match(/\b(429|401|403|404|500|502|503)\b/);
          if (m) wrapped.status = Number(m[1]);
          reject(wrapped);
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error(`CoinGecko helper ${path}: unparseable output`));
        }
      },
    );
  });
}

const ANALYST_KEY_FILE =
  "/home/hatch/workspace/longtail/coingecko-analyst-key.txt";

async function resolveApiKey() {
  if (process.env.COINGECKO_API_KEY) return process.env.COINGECKO_API_KEY;
  try {
    const k = (await readFile(ANALYST_KEY_FILE, "utf8")).trim();
    return k || undefined;
  } catch {
    return undefined;
  }
}

async function fetchLive(path, params) {
  const apiKey = await resolveApiKey();
  let lastErr;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await pace();
    try {
      return apiKey
        ? await fetchDirect(path, params, apiKey)
        : await fetchViaHelper(path, params);
    } catch (err) {
      lastErr = err;
      if (attempt === MAX_ATTEMPTS) break;
      const backoff =
        err.status === 429 ? 20_000 * attempt : 2_000 * 2 ** (attempt - 1);
      await sleep(backoff);
    }
  }
  throw lastErr;
}

// --- core GET with cache + fixture recording --------------------------------------
async function get(path, params = {}) {
  const stem = fileStem(path, params);
  const cacheFile = join(CACHE_DIR, `${stem}.json`);
  const fixtureFile = join(FIXTURE_DIR, `${stem}.json`);

  if (OFFLINE) {
    const recorded =
      (await readJsonFile(fixtureFile)) || (await readJsonFile(cacheFile));
    if (recorded) return recorded.response;
    throw new Error(
      `TAILSCOUT_OFFLINE=1 but no recorded fixture for ${path} — run once live to record it`,
    );
  }

  const cached = await readJsonFile(cacheFile);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.response;
  }

  const response = await fetchLive(path, params);
  const record = { fetchedAt: Date.now(), path, params, response };
  // Cache/fixture writes are best-effort: a read-only disk must not fail a
  // cycle that already has its data.
  await Promise.allSettled([
    writeJsonFile(cacheFile, record),
    writeJsonFile(fixtureFile, record),
  ]);
  return response;
}

// --- public endpoints ---------------------------------------------------------------

/** Trending coins search context (main CoinGecko API, not onchain). */
export function searchTrending() {
  return get("/search/trending", {});
}

/** Solana trending pools, one page (20 pools), base-token metadata included. */
export function solanaTrendingPools(page = 1) {
  return get("/onchain/networks/solana/trending_pools", {
    page,
    include: "base_token",
  });
}

/** Solana newest pools, one page (20 pools), base-token metadata included. */
export function solanaNewPools(page = 1) {
  return get("/onchain/networks/solana/new_pools", {
    page,
    include: "base_token",
  });
}

/**
 * Batch token market data for a list of Solana token addresses.
 * Chunked to the API's 30-address limit; responses merged into one
 * { data: [...] } object.
 */
export async function solanaTokensMulti(addresses) {
  const merged = [];
  for (let i = 0; i < addresses.length; i += MULTI_CHUNK) {
    const chunk = addresses.slice(i, i + MULTI_CHUNK);
    if (!chunk.length) continue;
    const res = await get(
      `/onchain/networks/solana/tokens/multi/${chunk.join(",")}`,
      {},
    );
    merged.push(...(res?.data || []));
  }
  return { data: merged };
}
