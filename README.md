# TailScout

**An autonomous research agent for the long tail of Solana tokens.**

Thousands of new tokens appear on Solana every week. No human can watch them all —
TailScout can. It continuously scans Solana's long tail using the CoinGecko API, scores
every candidate with a transparent risk/opportunity model, and publishes written research
briefs for its top picks. Each digest is anchored on Solana with a memo transaction, so
the agent's conclusions are timestamped, public, and impossible to rewrite after the fact.

Built for the **Long Tail — CoinGecko API × Superteam** hackathon (AI agents track),
1–15 December 2026, by [Zynth Labs](https://x.com/zynthlabs).

## What it does

- **Monitors** — polls CoinGecko's onchain Solana data (trending pools, new pools, token
  markets) on a fixed cadence.
- **Researches** — builds an evidence pack per candidate: liquidity, volume profile,
  price history, pool age, and concentration signals.
- **Decides** — scores each token 0–100 with a deterministic factor model. Every score
  decomposes into visible factors; there is no black box.
- **Acts** — publishes a ranked watchlist and research briefs to a public dashboard, and
  anchors a hash of each digest on Solana (devnet memo transaction), creating a
  verifiable track record.
- **Answers** — "Ask TailScout" explains any flag or risk call from the same evidence
  that was anchored on-chain.

## Why the on-chain anchor matters

Research agents are easy to fake after the fact. TailScout's digest hash is written to
Solana before prices move, so anyone can check what the agent said and when — and how its
past picks actually performed. Accountability is the product.

## Architecture

```
CoinGecko API ──▶ Scanner ──▶ Store ──▶ Scoring engine ──▶ Brief writer
                                                              │
Solana devnet ◀── Anchor (memo tx) ◀── Digest ◀──────────────┘
                                                              │
                                                   Dashboard (static site)
                                                   Ask TailScout (Q&A)
```

- `src/data` — CoinGecko API client (caching, rate limiting)
- `src/agent` — scanner, scoring engine, brief writer, Q&A
- `src/chain` — Solana digest anchoring
- `src/web` — static dashboard generator
- `scripts/` — cycle runner and operations
- `docs/` — scoring model documentation, demo script

## Getting started

```bash
cp .env.example .env   # add your CoinGecko API key
npm install
npm run cycle          # run one scan → score → publish cycle
```

## Data & attribution

Market and onchain data: **Data by Coingecko API**.

TailScout is a research tool. It does not trade, does not custody funds, and nothing it
publishes is financial advice.

## License

MIT
