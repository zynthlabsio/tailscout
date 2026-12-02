// CoinGecko API client for TailScout.
//
// Transport modes (first that works wins):
//   1. Direct HTTPS with COINGECKO_API_KEY (x-cg-demo-api-key header) — the
//      normal mode for anyone running this repo with their own key.
//   2. Connector-helper bridge: shells out to the Muse CoinGecko connector
//      helper (COINGECKO_HELPER path), which attaches the registered Demo key
//      at request time. The key itself never touches this process or disk.
//
// Every live response is cached on disk (data/cache) and recorded as a
// fixture (data/fixtures) so a cycle can be replayed offline with
// TAILSCOUT_OFFLINE=1. Live calls are paced to respect the Demo plan's
// rate limit, and transient transport failures are retried with backoff.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Required attribution string — must appear on every surface showing data. */
export const COINGECKO_ATTRIBUTION = "Data by Coingecko API";

const API_BASE = process.env.COINGECKO_API_BASE || "https://api.coingecko.com/api/v3";
const DEFAULT_HELPER = join(
  homedir(),
  "workspace/custom-connectors/custom.coingecko/bin/coingecko_api.py",
);
const HELPER = process.env.COINGECKO_HELPER || DEFAULT_HELPER;

const ROOT = new URL("../..", import.meta.url).pathname;
const CACHE_DIR = join(ROOT, "data", "cache");
const FIXTURE_DIR = join(ROOT, "data", "fixtures");

const MIN_INTERVAL_MS = Number(process.env.COINGECKO_MIN_INTERVAL_MS || 4500);
const MAX_RETRIES = 3;

let lastCallAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pace() {
  const wait = lastCallAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCallAt = Date.now();
}

function cacheKey(path, params) {
  return createHash("sha256").update(path + "?" + JSON.stringify(params)).digest("hex").slice(0, 24);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function fetchDirect(path, params) {
  const url = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      "x-cg-demo-api-key": process.env.COINGECKO_API_KEY,
      "user-agent": "tailscout/0.1",
    },
    redirect: "error",
  });
  if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status} for ${path}`);
  return res.json();
}

async function fetchViaHelper(path, params) {
  const { stdout } = await execFileAsync(
    "python3",
    [HELPER, "raw", "--path", path, "--params", JSON.stringify(params)],
    { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 },
  );
  return JSON.parse(stdout);
}

async function fetchLive(path, params) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      await pace();
      if (process.env.COINGECKO_API_KEY) return await fetchDirect(path, params);
      if (existsSync(HELPER)) return await fetchViaHelper(path, params);
      throw new Error(
        "No CoinGecko transport: set COINGECKO_API_KEY or provide the connector helper.",
      );
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) await sleep(1500 * attempt);
    }
  }
  throw lastErr;
}

/**
 * GET a CoinGecko path with disk caching + fixture recording.
 * @param {string} path   e.g. "/onchain/networks/solana/trending_pools"
 * @param {object} params query params
 * @param {object} opts   { ttlMs } — cache lifetime (default 5 min)
 */
export async function cgGet(path, params = {}, { ttlMs = 300_000 } = {}) {
  mkdirSync(CACHE_DIR, { recursive: true });
  mkdirSync(FIXTURE_DIR, { recursive: true });
  const key = cacheKey(path, params);
  const cacheFile = join(CACHE_DIR, key + ".json");
  const fixtureFile = join(FIXTURE_DIR, key + ".json");

  if (process.env.TAILSCOUT_OFFLINE === "1") {
    const fixture = readJson(fixtureFile) || readJson(cacheFile);
    if (!fixture) throw new Error(`Offline mode: no recorded fixture for ${path}`);
    return fixture.data;
  }

  const cached = readJson(cacheFile);
  if (cached && Date.now() - cached.at < ttlMs) return cached.data;

  const data = await fetchLive(path, params);
  const record = { at: Date.now(), path, params, data };
  writeFileSync(cacheFile, JSON.stringify(record));
  writeFileSync(fixtureFile, JSON.stringify(record));
  return data;
}

// --- Endpoint wrappers -----------------------------------------------------

export function searchTrending() {
  return cgGet("/search/trending", {}, { ttlMs: 600_000 });
}

export function solanaTrendingPools(page = 1) {
  return cgGet(
    "/onchain/networks/solana/trending_pools",
    { include: "base_token,quote_token", page },
    { ttlMs: 300_000 },
  );
}

export function solanaNewPools(page = 1) {
  return cgGet(
    "/onchain/networks/solana/new_pools",
    { include: "base_token,quote_token", page },
    { ttlMs: 300_000 },
  );
}

/** Batch token market data for up to 30 Solana token addresses per call. */
export async function solanaTokensMulti(addresses) {
  const out = [];
  for (let i = 0; i < addresses.length; i += 30) {
    const batch = addresses.slice(i, i + 30);
    const res = await cgGet(
      `/onchain/networks/solana/tokens/multi/${batch.join(",")}`,
      {},
      { ttlMs: 300_000 },
    );
    out.push(...(res.data || []));
  }
  return out;
}
