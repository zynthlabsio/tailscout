// Dashboard: static site generation for one TailScout cycle.
//
// Output: dist/index.html (ranked watchlist + briefs + anchor proof) and
// dist/briefs/<mint>.html (one page per brief, full factor breakdown).
// No framework, no external assets — the generated site works from any
// static host and stays up even when the API is having a bad minute.
// Every page carries the required "Data by Coingecko API" attribution.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COINGECKO_ATTRIBUTION } from "../data/coingecko.mjs";

const ROOT = new URL("../..", import.meta.url).pathname;

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const usd = (n) =>
  n == null
    ? "n/a"
    : "$" + n.toLocaleString("en-US", { maximumFractionDigits: n < 1 ? 6 : n < 1000 ? 2 : 0 });
const pct = (n) => (n == null ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`);

const STYLE = `
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0 auto; max-width: 1060px; padding: 24px 16px 64px; line-height: 1.5; }
  h1 { margin-bottom: 4px; } .sub { opacity: .75; margin-top: 0; }
  table { border-collapse: collapse; width: 100%; font-size: 14px; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #8884; vertical-align: top; }
  .score { font-weight: 700; font-size: 16px; }
  .bar { background: #8883; height: 8px; border-radius: 4px; width: 110px; }
  .bar > div { background: #2f9e44; height: 8px; border-radius: 4px; }
  .factors { font-size: 12px; opacity: .85; }
  .flag { color: #c2255c; font-size: 12px; }
  .brief { border: 1px solid #8884; border-radius: 10px; padding: 16px 18px; margin: 18px 0; }
  .anchor { border: 1px solid #2f9e4488; border-radius: 10px; padding: 14px 18px; margin: 22px 0; word-break: break-all; }
  footer { margin-top: 40px; font-size: 13px; opacity: .8; }
  a { color: #1971c2; }
  code { font-size: 12px; }
`;

function factorCell(c) {
  const parts = Object.values(c.factors || {}).map(
    (f) => `${esc(f.label.split(" ")[0])} ${f.score}`,
  );
  const top = Object.values(c.factors || {}).sort((a, b) => b.score - a.score)[0];
  return `<div class="bar"><div style="width:${c.score ?? 0}%"></div></div>
    <div class="factors">${parts.join(" · ")}</div>
    ${top ? `<div class="factors">Strongest: ${esc(top.label)}</div>` : ""}`;
}

function anchorBlock(digest) {
  if (!digest.anchor) {
    return `<div class="anchor"><strong>Digest hash (SHA-256):</strong> <code>${esc(digest.sha256)}</code><br>On-chain anchor pending for this cycle.</div>`;
  }
  const a = digest.anchor;
  return `<div class="anchor">
    <strong>Anchored on Solana (devnet).</strong><br>
    Digest SHA-256: <code>${esc(digest.sha256)}</code><br>
    Memo: <code>${esc(a.memo)}</code><br>
    Transaction: <a href="${esc(a.explorerUrl)}">${esc(a.signature)}</a><br>
    Verify: remove the <code>sha256</code> and <code>anchor</code> fields from the published
    digest JSON, canonicalize with sorted keys, and SHA-256 it — the result must equal the
    hash in the memo.
  </div>`;
}

function briefHtml(b, c) {
  const factorRows = Object.values(c?.factors || {})
    .map(
      (f) =>
        `<tr><td>${esc(f.label)}</td><td>${f.score}/100</td><td>weight ${f.weight}</td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${esc(b.headline)} — TailScout</title><style>${STYLE}</style></head><body>
<p><a href="../index.html">&larr; TailScout watchlist</a></p>
<h1>${esc(b.headline)}</h1>
<p>${esc(b.whatItIs)}</p>
<p><strong>Why it scored:</strong> ${esc(b.whyItScored)}</p>
<p><strong>The numbers:</strong> ${esc(b.numbers)}</p>
<p><strong>Risks:</strong> ${esc(b.risks)}</p>
<p><strong>What would change the call:</strong> ${esc(b.whatWouldChangeTheCall)}</p>
<h2>Factor breakdown</h2>
<table>${factorRows}</table>
<footer>Research only — not financial advice. ${COINGECKO_ATTRIBUTION}.</footer>
</body></html>`;
}

export function generateDashboard({ ranked, briefs, digest }) {
  const distDir = join(ROOT, "dist");
  const briefDir = join(distDir, "briefs");
  mkdirSync(briefDir, { recursive: true });

  const byMint = new Map(ranked.map((c) => [c.mint, c]));
  for (const b of briefs) {
    writeFileSync(join(briefDir, b.mint + ".html"), briefHtml(b, byMint.get(b.mint)));
  }
  const briefByMint = new Map(briefs.map((b) => [b.mint, b]));

  const rows = ranked
    .map((c) => {
      const b = briefByMint.get(c.mint);
      return `<tr>
        <td>${c.rank}</td>
        <td><strong>${esc(c.symbol)}</strong><br><span class="factors">${esc(c.name)}</span>
          ${b ? `<br><a href="briefs/${esc(c.mint)}.html">Research brief</a>` : ""}</td>
        <td class="score">${c.score ?? "n/a"}</td>
        <td>${factorCell(c)}</td>
        <td>${usd(c.priceUsd)}<br><span class="factors">${pct(c.priceChangePct?.h24)} / 24h</span></td>
        <td>${usd(c.volumeUsd?.h24)}</td>
        <td>${usd(c.reserveUsd)}</td>
        <td>${(c.riskFlags || []).map((f) => `<div class="flag">${esc(f)}</div>`).join("") || '<span class="factors">none</span>'}</td>
      </tr>`;
    })
    .join("\n");

  const briefSections = briefs
    .map(
      (b) => `<div class="brief"><h3>${esc(b.headline)}</h3>
        <p>${esc(b.whatItIs)}</p>
        <p><strong>Why it scored:</strong> ${esc(b.whyItScored)}</p>
        <p><strong>Risks:</strong> ${esc(b.risks)}</p>
        <p><a href="briefs/${esc(b.mint)}.html">Full brief &amp; factor breakdown</a></p></div>`,
    )
    .join("\n");

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>TailScout — Solana long-tail research agent</title><style>${STYLE}</style></head><body>
<h1>TailScout</h1>
<p class="sub">An autonomous research agent watching the long tail of Solana tokens.
Cycle ${esc(digest.cycleId)} · scanned ${esc(digest.scannedAt)} · ${digest.candidateCount} candidates scored.</p>
${anchorBlock(digest)}
<h2>Ranked watchlist</h2>
<table><thead><tr><th>#</th><th>Token</th><th>Score</th><th>Factors</th><th>Price</th><th>Volume 24h</th><th>Reserve</th><th>Risk flags</th></tr></thead>
<tbody>${rows}</tbody></table>
<h2>Research briefs — top ${briefs.length}</h2>
${briefSections}
<footer>TailScout is a research tool. It does not trade, does not custody funds, and nothing
here is financial advice. Market and onchain data: <strong>${COINGECKO_ATTRIBUTION}</strong>.</footer>
</body></html>`;

  const indexPath = join(distDir, "index.html");
  writeFileSync(indexPath, html);
  return { indexPath, briefCount: briefs.length };
}
