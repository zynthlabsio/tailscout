# TailScout scoring model

TailScout scores every candidate token 0–100 with a deterministic factor
model. The same CoinGecko evidence pack always produces the same score, and
every score decomposes into the six factors below. If a factor's inputs are
missing from the API response, the factor is dropped and the remaining
weights renormalize. Implementation: `src/agent/scoring.mjs`.

| # | Factor | Weight | Formula |
|---|--------|--------|---------|
| 1 | Liquidity depth | 25 | Log scale on pool reserve: $1k → 0, $1M → 100. `100 × (log10(reserve) − 3) / 3`, clamped. |
| 2 | Turnover | 20 | 24h volume ÷ reserve, scored against a healthy centre of ~1.5 with a log-Gaussian falloff (σ = 0.85 decades): dead pools and extreme churn (>30×) both fade. |
| 3 | Price momentum | 20 | Blend of clamped % changes: 0.25×h1 + 0.35×h6 + 0.40×h24 (each clamped to [−100, +200]), mapped `50 + blend × 0.5`. |
| 4 | Short-window stability | 15 | `100 − 6 × mean(|m5|, |m15|, |m30| % moves)`, clamped. Rewards pools that are not whipsawing minute to minute. |
| 5 | Pool age | 10 | Log ramp from 25 at creation to 100 at 7 days, flat after. New pools are unproven, not worthless. |
| 6 | Trader breadth & balance | 10 | 70% unique-trader breadth (log scale: 10 traders → ~0, 5,000 → 100) + 30% buy/sell balance (50/50 scores best). |

## Risk flags

Flags are factual threshold checks, published here and applied uniformly:

- Reserve below $5,000 → "Shallow pool"
- Pool younger than 1 hour → "No track record yet"
- 24h volume below $1,000 → "Thin trading"
- 24h sells more than 2× buys → one-sided exit flow
- 24h price change below −50% → steep drawdown
- 24h volume above 30× reserve → "Extreme churn"

TailScout is a research tool. A high score is a statement about market
structure in the evidence pack — liquidity, activity, momentum — never a
recommendation to buy anything.
