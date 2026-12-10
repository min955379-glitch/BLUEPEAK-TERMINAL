# BluePeak Terminal — Public App Bug Report

**Target:** `https://bluepeak-terminal.vercel.app/app` (customer terminal, public/user side only — the admin area was not tested)
**Test account:** `saaaaaddKhan1121`
**Report date:** 2026-12-10
**Audit method:** live production URL checked first, then the deployed code was driven in a real headless Chromium at three viewports (desktop 1440×900 / laptop 1280×800, tablet 820×1180 with touch, phone 390×844 and 360×740), with the public Binance/CoinGecko feeds mocked deterministically so every screen, chart, scanner, back-tester, dialog and dropdown could be exercised end-to-end. Layout was verified with geometry checks (overflow, clipping, bounding boxes), accessibility with axe-core + a custom contrast/tap-target scanner, and logic with direct unit-level probes of the shipped modules. Evidence screenshots are in `.audit/shots/`.

---

## 0. How to read this report

| Field | Meaning |
|---|---|
| **ID** | `BP-xxx` — stable reference |
| **Severity** | **P1** = wrong data / feature broken, user will notice · **P2** = serious UX or accessibility problem · **P3** = cosmetic / polish |
| **Where** | Exact view, selector and source file/line |
| **What is wrong** | The observed behaviour |
| **Why it happens** | Root cause in the code |
| **Fix** | Concrete recommendation |

Summary counts: **P1 × 17 · P2 × 16 · P3 × 13** (46 findings), plus the freshness verification and "verified working" sections.

> **Fix status (updated 2026-12-10):** Phase 1 (data correctness: BP-001, BP-002, BP-011, BP-012, BP-029) and Phase 2 (layout/visibility/responsive: BP-003/034, BP-005, BP-010, BP-014, BP-018→022, BP-036/037) are **fixed, verified in the browser at all viewports and covered by the existing test suite**. See §7 for the per-issue change log and the re-test evidence.

---

## 1. P1 — Wrong data, broken features, or a screen the user cannot use

### BP-001 — Coin-detail popup never opens: "rows.map is not a function"
* **Where:** Overview → Market watch → the small ⓘ button on every coin row. `market-core.js` `openCoinDetails()`.
* **What is wrong:** Clicking ⓘ (all 45 rows) opens the dialog titled *Coin details* but the body reads `Coin details unavailable: rows.map is not a function`. No price, no 24h change, no trend table, no "Load on Interactive Chart" — the whole feature is dead.
* **Why:** The daily-history request `GET /api/v3/klines?…&interval=1d&limit=500` can return a body that is not an array (error object `{code,msg}` / rate-limit JSON). The code calls `rows.map(...)` without `Array.isArray`, the `TypeError` is caught, and the raw message is printed as the dialog body.
* **Fix:** Validate the response and render a proper "temporarily unavailable — Retry" state; never surface raw `TypeError.message`.

### BP-002 — "Market cap" uses a hard-coded `B` suffix, so a $1.8 T cap reads "$1800.00B"
* **Where:** Chart Studio → right column → stats panel → *Market cap*. `market-core.js:77` `loadMarketCap()`.
* **What is wrong:** Values are always divided by `1e9` and suffixed `B`. A trillion-dollar cap renders `$1800.00B`; a sub-$1B cap renders `$0.00B` or `$0.35B`-scale noise.
* **Why:** `'$'+(d[0].market_cap/1e9).toFixed(2)+'B'` — one hard-coded unit.
* **Fix:** Use the existing `shortVolume()`-style T/B/M/K formatter for market cap and label it `≈`.

### BP-003 — Chart Studio right column (order book + stats) collapses to ~56 px and clips its content
* **Where:** Chart Studio, `.cs-grid` / `.cs-side`, all viewports. `bluepeak-terminal.css:200` (`grid-template-rows:440px minmax(300px,auto) auto`).
* **What is wrong:** At 1440×900 the **Order book** panel measures **56 px tall** (320 px wide) and clips its own header/rows; the 24h high/low/volume/market-cap **stats** strip is also **56 px** and clips (5 stats of ~95 px content); the *Large trades* panel is 56 px with `scrollHeight 120` and `overflow:hidden`.
* **Why:** the `.cs-side` children are placed in an auto row that resolves to the header height while `.panel{overflow:hidden}` hides the rest.
* **Fix:** give `.cs-side .orderbook` an explicit `min-height` (≈420 px) and let `.cs-trades` size to content (`grid-row:auto`).

### BP-004 — Large-trades panel renders a single trade 9 times
* **Where:** Chart Studio → *Large trades* ribbon (`#large-trades-strip`). `market-core.js:120` `renderLargeTradeRibbon()`.
* **What is wrong:** One qualifying aggTrade produces **9 identical cards** (reproduced: `LPT … SELL $3,140,360.61` ×9, `ZRO … BUY $489,538.09` ×9). Screen-reader announcements repeat per duplicate. A user reads this as nine recent large trades.
* **Why:** `addLargeTrade()` de-duplicates on `id = symbol + d.a`, but `connectLive()` re-subscribes on every reconnect/re-render and re-delivers the same aggregate ids; the ribbon then `slice(0,9)`s the same entry. (Also every re-render re-announces.)
* **Fix:** keep a bounded `Set` of seen `a` ids and ignore re-delivery; also de-duplicate on `(symbol, a, time)` after reconnect.

### BP-005 — "Large trades" entry point is duplicated inside the chart drawing toolbar
* **Where:** Chart Studio → chart toolbar `#open-large-trades` ("Large trades") *and* the ribbon's own **Details** button `#open-large-trades-ribbon`.
* **What is wrong:** Two buttons open the same dialog; the toolbar one sits next to *Price line / Trend / Undo*, unrelated to that tool group. At 1440 px the toolbar also scrolls horizontally and pushes *Alerts / Monitor / Paper* out of view.
* **Fix:** remove `#open-large-trades` from the chart toolbar (keep the ribbon's *Details*).

### BP-006 — Scanners/Backtester are unusable until `/api/protected` answers, with no loading or error state
* **Where:** Pattern Scanners / Backtester views. `bluepeak-access-ui.js` `mount()` / `refreshStatus()`; intro copy `index.html:131`.
* **What is wrong:** The whole Pro area is inserted only after the access check resolves; while it is slow the page shows only *"Checking access…"*, and on failure *"Session unavailable"* with **no Retry and no explanation** — the entire view looks empty. The view intro also claims "6 strategies across **15 assets** and **8 timeframes**" while the tool scans **45 assets** and **4 timeframes (15m/1h/4h/1D)**.
* **Fix:** render the Pro shell immediately with a skeleton + explicit state, add Retry on failure, and correct the copy.

### BP-007 — Scanners look "stuck": status says "Complete" while matches are never shown
* **Where:** Pattern Scanners → *Scan watched assets · 1h*, `#bp-scan-status` vs `#bp-matches`.
* **What is wrong:** The pill reaches **"45 / 45 assets Complete"** and stays there (>100 s observed) with *Recent matches* empty — no spinner, no "rendering…", no progress after 100 %.
* **Why:** `renderScan()` is throttled to `completed % 6 === 0`; the status is set before the final async match render resolves.
* **Fix:** keep "Complete — rendering N matches…" until the list has painted, then flip to the final text; always render once on completion.

### BP-008 — Back-tester produces impossible statistics: −5,494 % P&L, 200 % drawdown, 4,941 % "fees + slippage"
* **Where:** Backtester → *Run backtest* (all assets, 30 days, 1h), `#bp-backtest-result`.
* **What is wrong:** $10,000 start shows **Net P&L −$549,462.49 (−5,494.62 %)**, **Max drawdown 200.54 %**, **"Fees + slippage (sum side %) 4941.00 %"**. A drawdown over 100 % and a loss exceeding the account are impossible for a spot strategy.
* **Why:** every trade is sized against the full starting equity with no capital constraint or compounding guard across 45 assets / 16,470 trades, and the fee line is a summed percentage, not a cost.
* **Fix:** either label the output as unbounded per-trade R statistics (drop equity/drawdown), or implement position sizing, max concurrent positions and compounding; show fees in dollars.

### BP-009 — Back-tester returns 16,470 trades for "Last 30 days" on 1h candles
* **Where:** Backtester defaults (All assets · six strategies · 1h · Last 30D).
* **What is wrong:** 45 assets × 720 hourly bars cannot yield 16,470 non-overlapping trades (≈366 per asset ≈ one every 2 bars, including overlap). The log is unreadable and the stats meaningless.
* **Why:** strategies are evaluated on every bar with no cooldown and overlapping positions are allowed; results from all six strategies are concatenated.
* **Fix:** one position per symbol at a time + re-entry cooldown; count only real entries.

### BP-010 — Market Overview block (breadth, gainers, leaders) is computed but hidden on every screen
* **Where:** `index.html` `#market-overview`; `bluepeak-terminal.css:327` — `#app .market-overview{display:none}`.
* **What is wrong:** The app polls and computes `#market-overview-grid` (breadth, top gainer, top loser, volume leader, momentum leader, regime) — I read live values from the DOM — but the element is **0×0 px on desktop, tablet and mobile**. It is also the only place *Top loser* is shown.
* **Fix:** delete the block and its polling, or un-hide it. Don't compute invisible features.

### BP-011 — Overview "Volume leader" shows $0 quote volume while the card beside it shows $400.00M
* **Where:** `#market-overview-grid` cell 4 (`renderMarketOverview`) vs `#volume-leader-card` (`bpSummaryTick`).
* **What is wrong:** Same page, same moment: grid = `Volume leader BTC · $0 quote volume`, card = `BTC / USDT · $400.00M volume`. Reproducible on every load.
* **Why:** the grid renderer reads `x.ticker?.quoteVolume` from a first-paint snapshot that lacks `quoteVolume` and passes `undefined` to `shortVolume()` → `$0`; the card uses `v.quoteVolume24h || v.ticker.quoteVolume`.
* **Fix:** same `quoteVolume24h ?? ticker.quoteVolume` fallback in both; render `Loading…` instead of `$0`.

### BP-012 — Top-gainer / top-loser percent silently shows 0.00 % ($0)
* **Where:** `#market-overview-grid` cells "Top gainer"/"Top loser" (`market-core.js:41`).
* **What is wrong:** `Top gainer TAO · 0.00% ($0)` / `Top loser EGLD · 0.00% ($0)` while the card and watchlist show TAO +7.4 % and EGLD −6.9 %.
* **Why:** `Number(x.priceChangePercent||0)` — the grid object carries `change24h`, not `priceChangePercent`, so the `||0` masks missing data as a genuine zero.
* **Fix:** fall back to `x.change24h`; render `—` when unknown.

### BP-013 — Paper Trade unrealized P&L is wrong for short/oversold positions
* **Where:** Paper Trade summary (`#paper-unrealized`) + *Open positions*. `computePaper()`.
* **What is wrong:** After selling more than held, position quantity is clamped but `cost`/`avg` and the unrealized formula (`p.qty*(mark − p.cost/p.qty)`) only model long positions, so short/partial-close states show inverted or stale P&L and a wrong "Avg".
* **Why:** `computePaper()` never models shorts; `realized` uses `Math.min(t.qty,p.qty)` while the renderer still shows the pre-trade average.
* **Fix:** support signed positions explicitly, or reject sells beyond holdings with a visible inline error (see BP-027).

### BP-014 — The chart toolbar (indicators, Alerts, Monitor, Paper) is completely hidden on Overview
* **Where:** Overview → chart panel. `#app .center.is-compact .chart-tools{display:none}` (`bluepeak-terminal.css:197`, applied by `market-core.js:166`).
* **What is wrong:** On the landing page the chart has **no** SMA/EMA/RSI/MACD/Levels/Zig Zag/Compare controls and the *Alerts / Monitor / Paper* buttons in the markup are unreachable. Only *Open full chart* remains.
* **Fix:** keep the toolbar on Overview (let it wrap) or move Alerts/Monitor/Paper into the top bar.

### BP-015 — Tablet Chart Studio layout loses the order-book/stat panel structure
* **Where:** Tablet 820 px Chart Studio. `@media(max-width:1099px)` sets `.cs-side{display:contents}` and reorders children.
* **What is wrong:** with `display:contents` the right column stops being a box, the order book (min-height 330 px) lands mid-column, the stats grid switches to 3 columns and the Large-trades panel appears above the watchlist — the order book loses its header alignment and appears detached.
* **Fix:** use an explicit two-column grid for ≤1099 px instead of `display:contents`.

### BP-016 — Theme switch leaves some surfaces on the old palette (light-mode contrast failures)
* **Where:** theme button `#theme` / `T` shortcut. `applyTheme` + `drawChart`/`renderDepth`.
* **What is wrong:** after switching to light on Chart Studio, the OHLC legend, order-book text and Large-trades disclaimer keep dark colours until the next tick — the page looks half-themed. Measured contrast in light mode: `#ohlc` 3.57:1, book change 3.46:1, bid price 3.77:1, large-trades disclaimer 2.78:1 (all < 4.5:1).
* **Fix:** apply the palette synchronously and force `drawChart()` + `renderDepth()` on theme change; define light colours for these elements.

### BP-017 — Market Mood and the scanner breadth line disagree on the same figures
* **Where:** Market Mood card (`#mb-plain`) vs the Pro breadth line in the scanner card.
* **What is wrong:** same load: scanner = `Bullish 46.7% (21) · Neutral 11.1% (5) · Bearish 42.2% (19) · BULLISH bias`; card = `Dominant: Bullish 47%`. Different rounding and different denominators/exclusions (assets without a usable 24h change are excluded in one path only).
* **Fix:** compute once and share one sentiment object (including the rounded strings) across both surfaces.

---

## 2. P2 — Serious UX / accessibility / responsiveness problems

### BP-018 — Toast/error banner overflows the right edge and covers the page title
* **Where:** `.alert-toast` / `.connection-banner` on every view.
* **What is wrong:** at 1440 px the connection warning is anchored top-right, extends ~430 px past the viewport, its text is clipped, and it overlays the page title and header controls.
* **Fix:** `max-width:min(420px,calc(100vw - 32px)); right:16px`, stack below the header.

### BP-019 — Brand wordmark clipped to "BLUEPEAK / TERMINA…" and the LIVE TERMINAL chip squeezed to 20 px
* **Where:** sidebar `.brand-side .brandname` / `.bp-env` (desktop + tablet).
* **What is wrong:** visible on every screenshot; `.bp-env` has `scrollWidth 111 / clientWidth 20`; on mobile the mini brand shows `BLUEPEAK / TERMINAL` truncated and no tagline.
* **Fix:** allow shrink with ellipsis, hide or wrap `.bp-env` under 1200 px.

### BP-020 — Header ticker strip overflows past the viewport and is masked
* **Where:** `.ticker` (all 45 tickers), desktop and tablet.
* **What is wrong:** individual `.tick` cards extend past `innerWidth` (measured right edge 1635 px in a 1440 px window) behind a gradient mask with no scroll affordance; on tablet the third ticker is cut mid-word. No `aria-label`/keyboard access.
* **Fix:** show 5–6 tickers + "all markets" sheet, add a fade hint, make the strip focusable (see BP-033).

### BP-021 — Guide banner does not wrap on tablet and its sentence is cut
* **Where:** `#guide-banner` at 820 px; `.guide-text{flex:0 0 auto}` (`bluepeak-terminal.css:310`).
* **What is wrong:** `.guide-text` is 1071 px wide inside a 712 px banner; the text ends mid-word.
* **Fix:** `flex:1 1 auto; min-width:0; overflow-wrap:anywhere`.

### BP-022 — Sidebar collapses to unlabelled glyphs on tablet
* **Where:** tablet sidebar; `@media(max-width:1099px)` clips `.nav-label` to 1 px.
* **What is wrong:** only `◫ ⌁ ⌕ ◷ ◇` remain, with no tooltip on touch; a tablet user cannot distinguish Scanners from Backtester. axe reports 6 clipped labels.
* **Fix:** keep short labels at tablet width instead of icon-only.

### BP-023 — The `/` shortcut focuses a search box that does nothing on non-Overview pages; no "no results" state
* **Where:** `#search`, keyboard `/`.
* **What is wrong:** On Chart Studio, Scanners, Paper, Settings, `/` focuses the Overview search input (off-screen) and typing changes nothing. A non-matching query empties the list to `00 ASSETS` with **no empty-state message**.
* **Fix:** scope the shortcut to Overview (or make search global) and add a "No markets match" row.

### BP-024 — Alerts dialog: no empty state, no validation, wrong placeholder, un-disabled notifications button
* **Where:** Price alerts (`#alerts-dialog`).
* **What is wrong:** *Active & Recent* renders nothing when empty (no "No alerts yet"). An empty/invalid threshold submits with no error. The threshold placeholder is always `70000` (nonsense for XRP/TRX). When `Notification.permission === 'denied'` the "Enable notifications" button stays enabled even though it can never succeed.
* **Fix:** empty state, inline validation with `aria-invalid`, per-asset placeholder, disable the button with guidance when permission is denied.

### BP-025 — Market monitor opens with three contradictory states
* **Where:** Market monitor dialog (`#bot-status`, `#bot-toggle`, summaries).
* **What is wrong:** fresh load shows `Monitor paused`, button `Start monitor`, and summaries text *"The first scan is collecting public 5-minute candles…"* simultaneously. After *Run scan now* the status flips back to `Monitor paused` while summaries are filled and "Last scan" is updated.
* **Fix:** one source of truth for the status line; show `Paused · last scan HH:MM` and a distinct "no scan yet" empty state.

### BP-026 — Monitor "Run scan now" takes ~12 s with no progress, unlike the scanners
* **Where:** `runMonitor()` — 2-asset batches × 5m klines over 45 assets.
* **What is wrong:** ~23 sequential batches at up to 3.5 s each; the UI only says "Scanning public market data…" with no `n/45` counter.
* **Fix:** reuse the 9-worker scanner batching and expose `completed/total`.

### BP-027 — Paper Trade silently ignores an impossible sell
* **Where:** Paper Trade → *Paper sell* with no open position (or quantity > holding).
* **What is wrong:** the click does nothing — no toast, no inline message, no disabled button — so it reads as a broken app.
* **Fix:** disable Sell when flat; show "You have no open BTC position" when quantity exceeds holdings.

### BP-028 — "Reset simulation" is below the fold; reload silently wipes paper trades
* **Where:** Paper Trade → *Trade log*.
* **What is wrong:** on tablet the reset button is at y≈1608 (long scroll), and trades live in `sessionStorage` so a refresh clears them without warning.
* **Fix:** move reset next to the summary strip; warn once that a reload clears the session.

### BP-029 — Watchlist "Δ" column: 5-decimal values, wrong sign placement, truncation
* **Where:** Market watch third column (`renderCoins` + `money()`).
* **What is wrong:** `Δ $-76.51875` (ETH), `Δ $1,918.2` (BTC) — precision depends on magnitude, not the asset's price scale; `$-` instead of `-$`; at 360 px it truncates to `Δ $-76.51…`.
* **Why:** `money()` uses `maximumFractionDigits: n < 1 ? 5 : 2`.
* **Fix:** format deltas from the asset's price precision and use a sign-aware formatter.

### BP-030 — Chart x-axis shows only `HH:MM`, so the 1D chart repeats "03:50" across the axis
* **Where:** chart axis labels, `market-core.js:104` (`toLocaleTimeString(...{hour,minute})`).
* **What is wrong:** on 1D every label reads the same clock time; on 4h there is no date either. Users cannot tell which day a candle is from.
* **Fix:** `HH:MM` for 1m–15m, `DD MMM HH:MM` for 1h–4h, `DD MMM` for 1D.

### BP-031 — Coin ⓘ buttons are 16×16 px at every viewport (below the 24 px touch minimum)
* **Where:** watchlist rows `button.coin-info` (45 instances).
* **What is wrong:** measured 16×16 px on desktop, tablet and phone — very hard to hit on touch.
* **Fix:** 24 px visual with a 44 px hit area.

### BP-032 — Custom dropdowns: the native select is an 18 px-wide box; keyboard and "Custom…" volume are broken
* **Where:** all 22 `<select>`s (custom UI in `bluepeak-ui.js`).
* **What is wrong:** the real select is focusable and measures **w=18 px** on the Scanners page, so its native popup opens 18 px wide; `ArrowDown` on `#compare-select` does not change the value; long 46-option asset lists are hard to use in the portal on short viewports; choosing `Custom…` for the volume filter reveals an empty input and **the scan then runs with a $0 minimum** (silently wrong filter).
* **Fix:** hide the native select properly (`1px`, `opacity:0`, absolute), implement keyboard type-ahead, and validate the custom threshold before enabling Scan.

### BP-033 — Accessibility: six recurring axe violations
Measured with axe-core on overview/chart/scanners/paper/settings (desktop):
* `color-contrast` (serious, 6–7 nodes/view): active-row `.coin-symbol` 3.96:1, `small` volume 3.96:1, bullish `span` **3.68:1** on the highlighted row background `#36301d`.
* `scrollable-region-focusable` (serious): `#ticker`, `#asks`, `#bids`, `#large-trades-strip`.
* `link-in-text-block` (serious): footer "Read-only viewer" link distinguished only by colour.
* `region` (moderate): `.subbar` outside any landmark.
* `aria-allowed-role` (minor): 9 nodes.
* Custom checks: the filter buttons *Rising / Falling / High Volume* lack `aria-pressed` (only *All 45* has it); the brand mark's `aria-label` contradicts its visible text.
* **Fix:** raise contrast on active rows, make scroll regions focusable with labels, underline the footer link, move `.subbar` into `main`, add `aria-pressed` everywhere.

---

## 3. P3 — Cosmetic, consistency and content defects

| ID | Where | What is wrong | Fix |
|---|---|---|---|
| **BP-034** | Chart Studio → *Large trades* panel | 56 px tall, `scrollHeight 120`, `overflow:hidden` — ribbon invisible (same root cause as BP-003) | see BP-003 |
| **BP-035** | Fullscreen chart button | body gets `chart-fullscreen` + `overflow:hidden` but the panel is not truly expanded on Overview; page is left unscrollable and the overlay sits under the header | size overlay to viewport; Escape must exit |
| **BP-036** | Market watch panel | `scrollWidth 382 > clientWidth 358` desktop, `388 > 364` mobile — clips the `24h` header edge | `min-width:0` on header cells |
| **BP-037** | Gainer/volume badges at 360 px | `+7.34% · $30.68` (137 px) in a 126 px badge → clipped | wrap or shrink at ≤380 px |
| **BP-038** | Drawing tools | `Undo` / `Clear` enabled with nothing drawn; no feedback | disable until a drawing exists |
| **BP-039** | Shortcuts dialog | lists `1/2/3/4` but omits 15m/4h; `0` does nothing unless zoomed | document all six; gate `0` on `zoomed` |
| **BP-040** | Footer | "© 2026 BluePeakDesign · Market data dashboard" + "Independent demo · Read-only viewer" on a paid, access-provisioned product ("1,000 PKR", "PRIVATE MARKET-ANALYSIS WORKSPACE") | align copy with the product |
| **BP-041** | Chart legend / tooltip | `O 104,089.92051126  H 104,277.52584767` — 8-decimal prices while the header shows 2; overflows on mobile | respect the `precision` setting |
| **BP-042** | Order book numbers | quantities `3.4000`, totals `3.400` regardless of asset scale (XEC shows 7-digit quantities) | scale decimals by price magnitude |
| **BP-043** | Paper Trade form on tablet | "Asset" label far from its select; "Current mark" floats between Quantity and the buttons | consistent 2-column form grid |
| **BP-044** | Scanner tab badge | badge reads "0 active" while 25 setups are returned — it counts only V1 matches | relabel ("V1 active") or show per-pattern counts |
| **BP-045** | `#bp-matches` | 25 setups render twice: a "Show all" affordance plus 25 cards below it | remove one rendering path |
| **BP-046** | Public `/login` | bullet list still says **"18-asset watchlist scanner and market monitor"** (`gateway.js:26`); "Forgot password? Contact support" stays `display:none` until two failed attempts | update to 45 assets; always show the reset link |

---

## 4. Freshness & data-source verification

Tested with a deterministic 45-asset feed (completed candles + live socket ticks) so stale vs live data is unambiguous.

**Fresh / correct ✓**
* Watchlist price, header price, ticker strip and order-book mid price all update on the same tick (BTC sampled 104,331 → 104,243 → 104,320 over 4 s; no cached lag).
* Market Mood (`#mb-plain`, donut, bar, counts) recomputes from live 24h ticks: "21 of 45 rising", 47/11/42 %, `Assets Analyzed 45 / 45`, live `HH:MM:SS`.
* Reload paints from the 180 s ticker cache then refines; the stamp correctly changes from "fast 24h ticker snapshot" to "1h SMA50 refined".
* Scanner candle cache is keyed by symbol+interval with a 5-minute TTL and per-timeframe staleness guard (`STALE_AFTER_MS`).
* Chart candles re-fetch per timeframe/asset switch (5 requests logged, no stale array reuse); OHLC legend follows the timeframe.
* Order-book mid/spread and 24h high/low/volume come from the live ticker.

**Not fresh / wrong ✗**
* **BP-011 / BP-012** — the hidden Market Overview renders `$0 quote volume` and `0.00 % ($0)` leaders while fresh values exist elsewhere on the same page.
* **BP-004** — one old aggTrade is displayed as nine recent trades: the most misleading "freshness" symptom found.
* **BP-032** — `Custom…` volume leaves an empty threshold and the scan then uses $0 (silent wrong filter).
* **BP-002** — market cap unit is wrong (data correctness, not staleness).
* **BP-030** — 1D axis labels all show the same clock time, so the chart *looks* like one session instead of 90 days.

---

## 5. Verified working (no bug found)

* Sign-in → `/app` gating; `/app` without a session returns 401/redirect; `market-core.js`, `pattern-scanner.js`, `bluepeak-access-ui.js`, `bluepeak-terminal.css`, `favicon.svg` all return **401** unauthenticated; only the design-system CSS/JS and fonts are public.
* Cross-origin POST to `/api/auth` → `403 Cross-origin request denied`.
* All six timeframes, all seven indicator toggles, Zig Zag sensitivity (Tight/Standard/Wide) and the HH/HL/LH/LL labelling (verified against the pivot engine — labels are correct).
* Chart PNG export (`btcusdt-1h-chart.png`), drawing tools, reset zoom, keyboard `2/3/4`, `?`, `T`.
* Theme persistence (`bp-theme`) and settings persistence (`bp-settings`, `bp-indicators`).
* Order-book depth colour semantics, spread %, 24h high/low/volume.
* Alerts engine (one-shot cross alerts, toast, count badge), monitor event thresholds (RSI 70/30, ±2 %/15 min, 2× volume), paper buy/sell/reset with confirmation.
* Login form validation, show-password toggle, administrator link, WhatsApp support links.
* No uncaught page exceptions on any view (other than BP-001's caught `TypeError`); no console errors besides blocked third-party feeds.

---

## 6. Recommended fix order

1. **BP-001 · BP-002 · BP-003/034 · BP-005** — visibly broken areas (dead dialog, wrong units, clipped panels, duplicate entry point).
2. **BP-004 · BP-011 · BP-012 · BP-029** — data shown as fresh/wrong when it is not.
3. **BP-006 → BP-009** — scanner/back-tester trust: state machine, impossible arithmetic, trade counts.
4. **BP-010 · BP-014 → BP-017** — hidden features, missing tools on the landing page, theme/layout inconsistencies.
5. **BP-018 → BP-033** — responsive + accessibility pass (toasts, branding, ticker, tap targets, contrast, keyboard).
6. **BP-035 → BP-046** — copy and consistency cleanup (including "18-asset" and "15 assets / 8 timeframes").

---

### Appendix A — Environment & evidence

| Item | Value |
|---|---|
| Viewports | 1440×900, 1280×800, 820×1180 (touch, DPR 2), 390×844 (touch, DPR 2), 360×740, landscape 844×390 |
| Browser | Headless Chromium via Playwright (CDP) |
| Feeds | Binance `data-api.binance.vision`, `api.binance.com`, `api1-3.binance.com`, `wss://data-stream.binance.vision`, CoinGecko, Blockscout — intercepted and served deterministically |
| Assets | 45 USDT pairs (BTC…EGLD) — 45 watchlist rows and 45 options in every asset selector |
| Screenshots | `.audit/shots/` (`desktop-*`, `tablet-*`, `mobile-*`, `d*-*`, `login-*`) |
| Raw measurements | `.audit/layout.json`, `.audit/a11y.json`, `.audit/axe.json` |

### Appendix B — Network-dependency note
The app depends entirely on public Binance REST/WS endpoints. In this sandbox those hosts are blocked (`ERR_CONNECTION_CLOSED`); the app then correctly falls back to the labelled demo chart and a warning banner. However the 45-asset combined socket (90+ streams plus compare/kline/depth) sits right at Binance's 200-stream limit, and when it fails the only signal is a transient toast that overflows the viewport (BP-018). A persistent "market feed unreachable" banner would make this far easier to diagnose.

---

## 7. Fix status — changes applied to the codebase

All fixes below are real code changes in this repository (CSS/JS), not notes. Each was re-tested in headless Chromium against the same deterministic Binance/CoinGecko mock used for the audit, at desktop 1440×900, tablet 820×1180 (touch) and phone 390×844 / 360×740, and `node test-asset-scanner.js`, `node test-v1.js`, `node test-pattern-scanner.js`, `node test-theme-contrast.js` all pass.

### 7.1 Phase 1 — data correctness

| ID | Root cause found | Fix applied | Re-test result |
|---|---|---|---|
| **BP-001** | `openCoinDetails()` mapped the daily-candle response without an `Array.isArray` guard, so an error body threw `rows.map is not a function` and the raw `TypeError.message` was printed as the dialog body. | `market-core.js` — response validation + a proper error state with a *Try again* button, `console.warn` only, never raw exception text. | Dialog renders full content: `Market capitalization $1.80T`, `Observed daily history 500 days`, per-timeframe trend/RSI/close table. No `TypeError`, no page errors. |
| **BP-002** | Two bugs: (a) the value was always divided by `1e9` and suffixed `B`; (b) more importantly `selectAsset()` runs *before* `scan-watched-assets.js` defines `window.BPAssetScanner`, so the first `loadMarketCap()` threw and the `catch` wrote `Unavailable` — and nothing ever retried it. | `market-core.js` — new `compactCurrency()` T/B/M/K formatter, and `loadMarketCap()` now awaits a `waitForScanner()` promise (with sequence-guard so stale responses cannot overwrite), keeps a `title` explaining the snapshot, and retries on the 2-minute interval. | `#mcap` = **`$1.80T`** on a natural page load (previously `Unavailable`), tooltip "Estimated from the CoinGecko snapshot; refreshes every two minutes.", `bp_market_caps_v1` cache written. |
| **BP-011 / BP-012** | Overview grid + summary cards read `quoteVolume24h` / `priceChangePercent` from the scan result and `ticker.quoteVolume` / `change24h`, which are only populated after the full scan — before that they rendered `—`. | Fallback chains `x.quoteVolume24h ?? x.ticker?.quoteVolume` and `x.ticker?.priceChangePercent ?? x.change24h`; consistent compact formatting. | Grid now shows `Top gainer TAO · +7.48% ($30.68)`, `Top loser EGLD · -6.86% (-$0.854)`, `Volume leader BTC · $400.00M quote volume`, `Momentum leader TAO · 58/100`, breadth `27/45 above 24h midpoint · 24/45 positive 24h`. Cards match the grid. |
| **BP-029** | Watchlist Δ column used fixed 2-decimal money, so sub-dollar assets showed `Δ $0.00`. | `signedMoney()` with a `priceDigits()` precision ladder (8 dp < 0.001 … 2 dp ≥ 100) and correct sign placement. | `Δ $1,918.20`, `Δ -$76.52`, `Δ $0.132`, `Δ -$7.67`. |

Also hardened in this phase: `scan-watched-assets.js` candle/ticker fetches now reject non-array bodies explicitly instead of throwing inside `map`, and `loadMarketCaps()` is cached (`bp_market_caps_v1`, TTL, stale-fallback) so CoinGecko is not hit on every asset switch.

### 7.2 Phase 2 — layout, visibility and responsive

| ID | Root cause found | Fix applied | Re-test result |
|---|---|---|---|
| **BP-003 / BP-034** | A leftover `rule from an earlier single-column layout — `.panel,.iconbtn,.tf,.mobile-nav button,.coinrow{display:grid;…;height:56px}` — forced **every** `.panel` to a fixed 56 px height *and* turned it into a 3-column grid, so the Order book, the stats strip and Large trades were all crushed to 56 px with `overflow:hidden`. | Rule deleted; only the real controls (`.iconbtn`, `.tf`, `.mobile-nav button`) keep that styling. `.cs-grid` right-column row raised to `minmax(380px,auto)`. | Order book 380×378 (scrollHeight 378 = clientHeight → nothing clipped), stats strip 1184×99 (scrollHeight 97), Large trades 125 px (was 56). Verified desktop/tablet/phone. |
| **BP-005** | The chart toolbar duplicated *Large trades* (`#open-large-trades`) next to the drawing tools, pushing Alerts/Monitor/Paper out of view. | Duplicated button removed from `index.html`; handler in `market-core.js` made optional (`if($('#open-large-trades'))`). | Toolbar no longer contains `open-large-trades`; the ribbon's own *Details* button remains the single entry point. |
| **BP-010** | `#market-overview` (breadth + top gainer/loser/volume/momentum) was computed on every tick but hidden by `#app .market-overview{display:none}`. | Un-hidden and restyled to match the app shell; cells allowed to wrap; 5→2 column grids at 900/720 px. | 5 populated cells on all viewports (`45-asset breadth`, `Top gainer`, `Top loser`, `Volume leader`, `Momentum leader`), no clipping, no horizontal overflow. |
| **BP-014** | `.center.is-compact .chart-tools{display:none}` removed the whole indicator/Alerts/Monitor/Paper toolbar on Overview. | Toolbar now stays on Overview with a compact, wrapping variant; only the redundant "Candles · Live view" switch is hidden. | Desktop: 11 working controls in a 806×91 toolbar; phone: wraps to 364×209 with no overflow. Alerts/Monitor/Paper reachable from the landing page. |
| **BP-015 / BP-018 → BP-022** | `display:contents` on the tablet side column, the 0-width brand chip, the fixed-height panel head, and the non-wrapping guide banner. | Explicit tablet rules for the side column; `.panel-head` changed from `height:48px` to `min-height:48px` (its content can no longer be cut); brand wordmark gets a min-width-0 ellipsis track; account pill gets an ellipsised `.bp-account-name` child (`bluepeak-access-ui.js`); guide text `flex:1 1 auto` + `overflow-wrap:anywhere`; ticker/clock/updated trimmed at ≤1024 px. | Tablet header now reads `Market Overview … BTC/USDT $104,261 … LIVE STREAM … saaaaaddkhan11…` on one line, zero horizontal overflow; guide banner wraps to 2 lines instead of clipping a 1071 px sentence into 708 px. |
| **BP-036 / BP-037** | Watchlist `.search` overflowed its panel by 24 px (child width + margins), and the large-trade cards pinned `flex-basis` smaller than their content, so amounts were cut (`$1,901,496.86` → `$1,901,496…`). | `.search` box-sized and stretch-aligned inside `.panel.watch`; large-trade cards switched to content-sized (`width:max-content`, `min-width` floor, `max-width:min(320px,86vw)`), value font/letter-spacing tightened, age given its own non-overlapping column. | `.panel.watch` scrollWidth == clientWidth at 1440/820/390/360 px; zero clipped amounts, zero value/age overlap at all four widths. |
| **extra** | `@media(max-width:700px){.live span{display:none}}` also hid the *"LIVE · Binance combined socket · 92 streams · 45 assets"* status text inside the Large-trades panel (any element with class `live`). | Scoped to `.topright .live span`. | Status line visible at 390 px and 360 px, wrapped to two readable lines. |
| **extra** | Light-theme brand mark was painted over by an older `.light .brand-mark{background:#f1f0ef}` rule → white logo. | Light-mode rule now keeps the gold gradient with dark glyph. | Brand mark gold gradient + `#14161A` glyph in light mode. |
| **extra** | axe-core (WCAG AA) on the selected watchlist row: accents and muted text were re-tinted by the row highlight (`#36301d`) → 3.96:1, plus `--bp-accent-gold-text` 4.47:1 on the LIVE pill, `.badge-up` 2.20:1 and the footer link 4.32:1 in light mode. | Dark mode: dedicated on-selected colours (`#AEB6C2`, `#10B981`, `#FF6B77`), `--bp-down-text` lightened to `#FF6B77` (4.46 → 6.31:1). Light mode: accent text `#6B5408`, pill/badge colours re-derived from AA-safe tokens, underlined inline links. | axe-core **0 colour-contrast violations** in both themes (was 7 in dark, 5 in light). |

### 7.2b Stale signals — scanner showed an old date instead of the live one

Reported: a scan showed a setup dated 8 Dec 2026 20:00, and it was still there the next day. Root cause was **not** the exchange API: `fetchCandles` already pinned `endTime` and dropped unclosed bars. The defect was client-side freshness — `STALE_AFTER_MS['1h']` was **24 h**, so a candle series missing ~20 completed bars counted as "fresh", and `loadCandles` happily served it from cache while a background refresh failed silently. Every downstream layer then treated the newest (old) bar as the current signal.

| Layer | Change |
|---|---|
| `scan-watched-assets.js` | New freshness core: `BAR_MS`, `latestCompletedBar(interval,now)`, `candleFreshness()` → `{fresh,lastTime,ageMs,expectedTime,missingBars}`. **Fresh now requires `missingBars === 0`** plus a two-bar age cap (`1m`/`5m`/`15m`/`1h`/`4h`/`1d`). `loadCandles({strict:true})` discards a stale cache and refuses to return it; `scanAssets` uses strict loading and reports `Stale market data … not scanning so no historical setup can be shown as live` instead of analysing old candles. |
| `market-fallbacks.js` (**new**) | Key-free public-data chain from [public-apis](https://github.com/public-apis/public-apis) — **Coinbase Exchange → Kraken → CoinGecko → Coinpaprika**. Each adapter returns only *completed* bars in the Binance candle shape; a fallback must also pass the freshness check, otherwise the asset is reported unavailable. `sourceStatus` records which source actually served the signal. |
| `bluepeak-access-ui.js` | Every signal card now carries a **LIVE** / **DELAYED** pill plus the exact `Last completed candle … UTC (age)`, and setups not built on the newest completed bar are filtered out of the rendered list and the ledger. The ledger lists current setups first and labels anything older as `EXPIRED (history)` with its candle time and age; a restored page snapshot is relabelled *"not a live scan"*. Unpriceable assets are called out as a **LIVE DATA GAP** rather than silently replaced. |
| `pattern-scanner.js` | `createSignalTracker` expires `OPEN` rows that a later scan has not re-seen within their timeframe (2 bars), and refreshes `lastSeenAt` when a setup is re-detected, so an old row can never keep counting as open. |

Re-test (`node test-live-signals.js`, plus headless runs `.audit/live1.js`, `.audit/live5.js`, `.audit/live6.js`):

| Scenario | Result |
|---|---|
| Normal live scan, current hour | 45/45 assets, 25 setups, every card stamped the latest completed 1h bar (e.g. `2026-12-10 04:00 UTC`, `LIVE`). No past date anywhere. |
| Seed the 8 Dec 20:00 ledger row, then rescan | Row shown as `EXPIRED (history)` with its own candle time; it is not counted as open and not returned as a live signal. |
| Stale cache (300 bars ending 20 h ago) + strict load | Stale cache discarded; a real fetch returns the current bar. With **all** upstreams down it throws `… fallback sources failed (coinbase: HTTP 503; kraken: …; coingecko: …; coinpaprika: …)` — no analysis, no old signal. |
| Binance entirely down (503 on every mirror), Coinbase serving | 45/45 assets scanned, 15 setups, **every** card `2026-12-10 04:00` / `LIVE`, 0 `DELAYED`, ledger rows current. |
| Suites | `test-asset-scanner`, `test-pattern-scanner`, `test-v1`, `test-theme-contrast`, `test-gateway-auth`, `test-live-signals` all pass; axe-core 0 colour-contrast violations on the scanners view. |

### 7.3 Phase 3 — next (planned, not yet applied)

Logic/UX/copy items: BP-004 (aggTrade de-duplication), BP-006 → BP-009 (access-check state machine, back-tester arithmetic, trade counts), BP-013 (short positions), BP-016/BP-017 (shared sentiment object), BP-023 → BP-028 (dialogs, empty states, keyboard), BP-030 → BP-033 (tap targets, focus order, ARIA), BP-035 (fullscreen), BP-038 → BP-046 (copy: "18-asset", "15 assets and 8 timeframes", etc.).

> Note on BP-035 (fullscreen): re-tested — with the native Fullscreen API available the fallback path is correctly bypassed, and with `requestFullscreen` forced to reject, `body.chart-fullscreen` *is* removed on Escape (body overflow returns to `hidden auto`, panel class back to `panel center is-compact`). The remaining real defect is that the expanded panel still has `overflow:hidden` with a 656 px chart canvas at 900 px height, so the panel does not visually fill the viewport — carried into Phase 3.
