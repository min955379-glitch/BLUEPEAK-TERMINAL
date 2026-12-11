# BluePeak upgrade audit & gap matrix

What BluePeak had before Phase C, what the reference repositories do better, and what was
actually shipped. Licence decisions are in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md);
this file is the engineering record.

Legend: **DONE** = shipped in this branch · **PARTIAL** = shipped, with a known limit ·
**NOT COPIED** = studied only, the licence does not allow reuse.

---

## 1. Data layer — priority 1

| Capability | Reference | BluePeak before | Status |
| --- | --- | --- | --- |
| One provider module per source, per-endpoint fallback chain | OpenTerminal (`server/src/providers/`) | Single hard-coded host per call, a mirror list inside `scan-watched-assets.js` | **DONE** — `data-layer.js` `createChain()` ranks providers by rolling success and records every attempt |
| Stale-while-revalidate caching | OpenTerminal, OpenBB | Ad-hoc `cacheRead`/`cacheWrite` with a fixed TTL | **DONE** — `createCache().swr()` with soft/hard limits, memory mirror and quota eviction |
| LIVE / DELAYED / CACHED / STALE label on every number | OpenTerminal | Freshness text on the scanner only | **DONE** — `stamp()` + `.bp-prov` pills; the derivatives panel returns provenance per metric |
| Never build a signal from a forming candle | OpenBB best practice | Guarded inside the scanner, not at the data boundary | **DONE** — `latestCompletedBar()` and `candleFreshness()` |

## 2. Derivatives — priority 2

| Metric | Public endpoint | Status |
| --- | --- | --- |
| Funding rate, mark/index, next funding | `fapi/v1/premiumIndex` | **DONE** |
| Open interest history | `futures/data/openInterestHist` | **DONE** |
| Long/short account ratio | `futures/data/globalLongShortAccountRatio` | **DONE** |
| Taker buy/sell flow | `futures/data/takerlongshortRatio` | **DONE** |
| Liquidations | `fapi/v1/forceOrders` (public, near-real-time sample) | **PARTIAL** — the public endpoint returns a limited window; the panel labels the sample size |
| Spot vs futures basis | derived from mark/index | **DONE** |

All five live in `derivatives.js` behind the fallback chain, so a blocked host degrades to
`null` with the reason kept, never to a fake number. Source of the idea: OpenTerminal and
OpenBB (both permissive); nothing was copied from the AGPL terminals (tradoor, open-screener).

## 3. Server-side scanning and alerts — priority 3

| Capability | Reference | Status |
| --- | --- | --- |
| Scan runs with the terminal closed | freqtrade, Hummingbot (idea only, both GPL-adjacent) | **DONE** — `supabase/functions/bluepeak-alerts` on a `pg_cron` schedule |
| Telegram delivery | freqtrade `telegram` module (idea only) | **DONE** — `notify.js`, Bot API, no SDK |
| Discord delivery | Hummingbot (idea only) | **DONE** — webhook POST with `allowed_mentions` cleared |
| Browser push | — | **NOT DONE** — needs a VAPID key pair and a service worker; listed as next step |
| Never alert the same setup twice | — | **DONE** — `bp_alert_deliveries` keyed on `(signal_id, channel)` |
| Digest instead of a message per setup | — | **DONE** — one message per pass, truncated with a count |
| Forward-only ledger written by the server | — | **DONE** — `bp_signal_ledger`, settled with the same conservative same-candle rule as the UI |
| Same rules on server and client | — | **DONE** — `pattern-scanner.js` is vendored unchanged into `supabase/functions/_shared` |

## 4. Pro charts — priority 4

| Capability | Reference | Status |
| --- | --- | --- |
| TradingView Lightweight Charts | lightweight-charts (Apache-2.0), OpenTerminal | **DONE** — vendored v5.4.0, `vendor/lightweight-charts/` |
| SMA 50/200, EMA 21/50, VWAP, Bollinger, RSI 14, MACD | OpenTerminal's indicator set | **DONE** — `bluepeak-chart.js` |
| Separate panes for RSI and MACD | OpenTerminal | **DONE** — panes share the lower third, so neither can squeeze the price panel |
| Entry/stop/target price lines | BluePeak's own ledger | **DONE** — `setLevels()` |
| Crosshair legend with the indicator values under the cursor | OpenTerminal | **DONE** — one legend line, clamped on mobile |
| Two mount points (Chart Studio and a workspace widget) | — | **DONE** — `bluepeak-studio.js` and `bluepeak-workspace.js` |
| Drawing tools on the pro chart | — | **NOT DONE** — the existing canvas chart keeps the drawing tools; the pro chart is analytical |

## 5. Workspace and command palette — priority 5

| Capability | Reference | Status |
| --- | --- | --- |
| Drag, resize, add and hide widgets | OpenTerminal (react-grid-layout), TradeBobbyTerminal (MIT) | **DONE** — `bluepeak-workspace.js`, hand-written grid, no React |
| Layout saved per browser | OpenTerminal | **DONE** — `localStorage bp_workspace_v2` |
| Keyboard-only rearrangement | WCAG 2.1.1 requirement, not in any reference | **DONE** — Ctrl/⌘+Shift+M menu with move/resize/hide |
| Ctrl/⌘+K palette: views, assets, actions | OpenTerminal | **DONE** — `bluepeak-palette.js`; the asset list is now exported from `market-core.js` |
| Server-rendered layouts | — | **NOT DONE** — layout is local only; a cloud layout would need a table and a licence-free design |

## 6. Signal ledger — priority 6

| Metric | BluePeak before | Status |
| --- | --- | --- |
| Win rate, average PnL% | Yes | **DONE** (kept) |
| R multiple, expectancy, profit factor | No | **DONE** — `journal.js` `metrics()` |
| Max drawdown, equity curve | No | **DONE** — drawdown in R plus an inline SVG curve |
| Per-strategy breakdown | Partial | **DONE** — sorted by average R |
| Forward journal with what was knowable at signal time | No | **DONE** — `forwardEntry()` records the price, rank, regime and bar time at first sight |
| No hindsight bias | Unenforced | **DONE** — append-only keys, and a same-candle stop+target resolves as a **loss** |

## 7. Performance — priority 7

| Capability | Status |
| --- | --- |
| Web Worker for indicator maths | **PARTIAL** — `indicators-worker.js` exists and is correct, but the chart path computes in ~2 ms on a 500-bar series, so wiring it in would cost more than it saves. It is parked with its protocol documented rather than enabled for the sake of a checkbox. |
| IndexedDB candle store | **NOT DONE** — `data-layer.js` has the eviction and mirror seam (`createCache`), but no IDB store yet. localStorage covers the session; a cold start still fetches. |
| Chart library lazy load | **NOT DONE** — the vendor bundle is loaded on every page. Worth deferring once the chart moves behind the Workspace tab. |
| Mobile payload | **DONE** — no new network round-trips on load; derivatives are fetched only when the panel exists |

## 8. Free/public APIs

No new key is required for anything shipped: spot candles come from
`data-api.binance.vision`, derivatives from the public `fapi` hosts. The only optional
setup is alert delivery — see the "Where to paste the keys" section in the alerts panel,
or `supabase/README.md`.

---

## Known gaps, in the order they are worth closing

1. **Web Push.** Telegram and Discord already run server-side; push is the only channel
   that reaches a phone without an account. Needs VAPID keys, a `push_subscriptions`
   table and a service worker.
2. **IndexedDB candle store.** Lets a cold start paint from cache and lets the worker
   compute in the background.
3. **Cloud-saved workspace layout.** Today a browser reset loses the board.
4. **Drawing tools on the pro chart.** The canvas chart still owns them, so the two
   chart surfaces are not equivalent.
5. **Configurable scan universe.** The cron defaults to three symbols; the table already
   has a `symbols` column, the UI to edit it is not built.
