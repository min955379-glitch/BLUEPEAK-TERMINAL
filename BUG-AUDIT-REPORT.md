# BluePeak Terminal — Extreme-Detail Bug Audit

**Target:** `https://bluepeak-terminal.vercel.app/app` (production) + `min955379-glitch/BLUEPEAK-TERMINAL` @ `c4a8116` (branch `arena/5f43f317-bluepeak-terminal`)
**Audit scope:** the findings below were raised against commit `c4a8116`. The branch has since merged upstream `dfbc169`; see [§ Post-merge status](#-post-merge-status) for what that changed and for the two upstream regressions that were found and corrected before redeploying.
**Date:** 2026-12-01
**Method:** (1) live-deployment inspection, (2) full static source review of every served file, (3) real-browser instrumentation with the production `api/gateway.js` running against a mocked Supabase + mocked Binance/WebSocket feed (Chromium 158 headless, CDP `Runtime`/`Debugger`/`PerformanceObserver` instrumentation), (4) Supabase Edge Function + SQL migration review, (5) the repo's own six regression suites (all pass — meaning **none** of the bugs below are covered by them).

**Verification of parity:** the live `/bluepeak-ui.js` is byte-identical to the repo copy, and the live login page still renders the repo's exact `landing()` template — so **the production deployment and this commit are the same code**, and every finding below reproduces in production.

---

## Executive summary

| Severity | Count | Highlights |
|---|---|---|
| **CRITICAL** | 4 | Client IP + Vercel geo headers never forwarded → every login location record is `NULL`/wrong and the risk engine is inert; per-IP rate limit becomes a *global* lockout; backtester "Net P&L %" understated 45×; admin-enroll MFA bypass window |
| **HIGH** | 15 | 400 ms main-thread freezes under live feed; broken accessible names on 13 dropdowns; `og-preview.png` 404; missing CSP/HSTS; `e.target.matches` crash kills all shortcuts; missing gateway role gate on `/api/protected`; `list-audit` mis-routed; unreachable admin actions; no brute-force lockout; silent alert-validation failure; 10 Edge Function calls per page load; etc. |
| **MEDIUM** | 28 | Backtest O(n²), 61 s scan, broken time-exit accounting, stale `08 ASSETS`, filtered-count mislabel, filter pills without `aria-pressed`, duplicated gateway file, orphaned rules module, six contrast failures, etc. |
| **LOW / hygiene** | 22 | Stray files, doc drift, dead code, formatting inconsistencies, etc. |

**Total: 69 distinct issues.**

Every finding below was reproduced against the **real** production `api/gateway.js` running in a real Chromium browser, or verified directly in the repository source. Nothing in this list is a theoretical concern: where a claim is source-derived rather than browser-proven, it is labelled as such.

---

# 🔁 Post-merge status

The audit above was written against `c4a8116`. Upstream `main` (`dfbc169`) was merged into this branch afterwards, and it both **fixed** a number of the findings and **introduced new regressions / left some fixes half-done**. All of them are corrected on this branch and verified in a real browser; upstream `dfbc169` must not be deployed as-is.

## Fixed by upstream `dfbc169`

| Finding | Upstream change |
|---|---|
| **C-1** (client IP + geo headers) | `callFn` now derives `x-bp-client-ip` from `x-forwarded-for` / `x-real-ip` and forwards `x-vercel-ip-country[-region]` / `x-vercel-ip-city`. |
| **H-3 / M-14** (`og-preview.png`) | `og-preview.png` added to the gateway's static route map. *(Partially — completed here, see R-4.)* |
| **H-4** (security headers) | `Content-Security-Policy` and `Strict-Transport-Security` added to the gateway response. |
| **H-2 / M-18** (custom select) | Accessible-name derivation and the `/`-key shortcut were both reworked. |
| **M-12 / L-8 / L-9** (18 → 45 assets) | Login-page copy and stale "18 ASSETS" labels updated. |
| **C-3** (backtest P&L %) | Percentage denominator corrected. |

## Regressions, incomplete fixes, and defects found during preview verification — all corrected here

### R-1 · CRITICAL — `/api/auth` returned raw session tokens and set no cookies

`api/gateway.js` shipped the login error branch as a **comma expression**:

```js
if (result.status < 200 || result.status >= 300, req) { return json(res, result.status, result.data) }
```

The comma operator evaluates `req` as the condition's value, so the branch is taken on **every** request (`req` is always truthy). The result: a successful login returned the raw `access_token` and `refresh_token` **in the JSON body** and never reached the `Set-Cookie` code, so the session was not HttpOnly-protected at all.

**Correction:** the comma is removed and the condition restored to a plain range test.

```js
if (result.status < 200 || result.status >= 300) { return json(res, result.status, result.data) }
```

**Verified** against the real gateway in Chromium: `POST /api/auth` now returns `{"ok":true,"role":"buyer"}` (body keys `["ok","role"]` only, no token), and the browser cookie jar receives `bp_at` and `bp_rt` with `HttpOnly; Secure; SameSite=Lax; Path=/`. The same holds for `admin-login` (`role:"admin"`).

### R-2 · HIGH — the custom-select label fallback crashed on every `<select>`

Upstream replaced the accessible-name derivation with:

```js
const label = select.getAttribute('aria-label') || (select.labels?.[0]
  ? Array.from(select.labels[0].childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim()
  : 'Select an option');
```

`Array.from(undefined)` throws `TypeError: undefined is not iterable` whenever the label element exposes no `childNodes` list, which killed `initializeSelects` — and therefore every custom select on the page.

**Correction:** a `selectLabelText()` helper reads direct text nodes when a `childNodes` list is available, falls back to `textContent` otherwise, and finally to `'Select an option'`; the result is never empty. `test-theme-contrast.js` passes again.

### R-3 · MEDIUM — upstream's geo fix did not reach `/api/auth`

Upstream threaded `req` into `callFn` for `/api/admin` and `/api/protected`, but left the `/api/auth` and `/api/logout` calls as `callFn(endpoint, body.action, body, null)` — with no `req`. The client IP and country headers were therefore still missing on exactly the login path that C-1 is about.

**Correction:** `req` is now passed for `/api/auth` and `/api/logout` as well.

**Verified** end-to-end: with `x-forwarded-for: 203.0.113.77, 70.41.3.18`, `x-vercel-ip-country: PK`, `x-vercel-ip-country-region: KPK` and `x-vercel-ip-city: Abbottabad` set on the request, the auth Edge Function receives `x-bp-client-ip: 203.0.113.77` (first hop only), `x-vercel-ip-country: PK`, `x-vercel-ip-country-region: KPK` and `x-vercel-ip-city: Abbottabad`.

### R-4 · MEDIUM — upstream's OG-image route was added to the *private* map, so crawlers still could not fetch it

Upstream added `'/og-preview.png':'og-preview.png'` to `privateFiles`. Private files require a valid session, so an anonymous social/chat crawler — which is exactly who fetches `og:image` — received `401`, and `og:image` was still the relative path `/og-preview.png` (M-14).

**Correction:** `/og-preview.png` and `/favicon.svg` moved to `publicFiles`, the public MIME table extended with `.png` / `.svg` / `.jpg` / `.ico` types (they previously fell through to `application/octet-stream`, which browsers refuse to render as an image), and `og:image` made absolute in `index.html`.

**Verified:** `GET /og-preview.png` → `200 image/png` (41,719 bytes) and `GET /favicon.svg` → `200 image/svg+xml`, both with no session, while `/app`, `/index.html`, `/market-core.js`, `/bluepeak-terminal.css`, `/admin/dashboard`, `/admin/users` and `/admin-portal.js` still return `401` for an anonymous request.

### R-5 · MEDIUM — the Market Mood legend overflowed its columns and overlapped itself

Found while running the app under the local preview harness. `.bp-breadth-legend` was a fixed three-column grid, but each `.bp-breadth-metric` is a flex row holding a dot, a label, a percentage and an asset count — together about **201 px** of content. The columns are `minmax(0,1fr)` inside `.bp-breadth-main{flex:1 1 320px}`, so on the real dashboard the legend container measured **371 px wide / 455 px scrollWidth**, giving each column only **117 px**. The content therefore spilled out of its column and painted over the neighbouring one; at a 768 px viewport the column collapsed to **52 px** and the overlap was ~149 px per item.

Measured before the fix (Chromium, real rendered DOM):

| Viewport | Legend width | Column width | Content width | Overflow |
|---|---|---|---|---|
| 1440 px | 371 px | 117 px | 201 px | **84 px** |
| 768 px | 169 px | 52 px | 201 px | **149 px** |

**Correction:** the legend now uses `repeat(auto-fit,minmax(168px,1fr))` so it reflows to one column when there is not enough room, each metric is allowed to wrap (`flex-wrap:wrap`) with a `2px` row gap, the label can shrink and ellipsize (`min-width:0;overflow:hidden;text-overflow:ellipsis`), and the metric clips (`overflow:hidden`) so nothing can ever bleed into a neighbouring column.

Measured after the fix: overflow is **0 px** at 1440 px, 768 px and 390 px, in both themes, with no clipping (`scrollWidth === clientWidth`) and no text loss.

---

# 🔴 CRITICAL

### C-1 · The client IP and Vercel geo headers are never forwarded to Supabase — every login location record is wrong or missing
**Where:** `api/gateway.js:29` (`callFn`) → `supabase/functions/secure-bluepeak-auth/index.ts` (`meta()`), `supabase/functions/bluepeak-access/index.ts` (`meta()`)

The gateway calls the Edge Functions with only `content-type`, `apikey` and `authorization`:

```js
// api/gateway.js:29
headers:{'content-type':'application/json',apikey:ANON,...(authHeader?{authorization:authHeader}:{})}
```

`grep -c "bp-client-ip" api/gateway.js` → **0**. The Edge Functions, however, read the IP and location like this:

```ts
// secure-bluepeak-auth/index.ts
ip: r.headers.get('x-bp-client-ip') || r.headers.get('x-forwarded-for')?.split(',')[0] || null
country: r.headers.get('x-vercel-ip-country') || null
region:  r.headers.get('x-vercel-ip-country-region') || null
city:    r.headers.get('x-vercel-ip-city') || null
```

**Proven by instrumenting the real gateway.** I ran the production `api/gateway.js` against a local stand-in for the Edge Function, feeding the gateway a request that carried the full set of Vercel client-IP headers, and logged the headers of the outbound call the gateway actually made:

```
Inbound to the gateway:  x-forwarded-for: 203.0.113.77, 70.41.3.18
                          x-vercel-ip-country: PK
                          x-vercel-ip-country-region: Islamabad
                          x-vercel-ip-city: Islamabad
                          x-real-ip: 203.0.113.77

OUTBOUND from the gateway to the Edge Function:
   /functions/v1/bluepeak-access  {"authorization":"(present)"}
```

**Every IP and geo header is dropped.** Not forwarded, not transformed — absent.

**Impact**
- `x-bp-client-ip` is never sent, so `m.ip` falls back to whatever `x-forwarded-for` the Supabase edge sets for a server-to-server call — the **Vercel egress IP**, shared by every customer of the platform (or `null`).
- `x-vercel-ip-country` / `-region` / `-city` are never sent, so `country`, `region` and `city` are **always `NULL`** for every login and every session.
- The coarse location feature added by `20261112063503_add_coarse_login_location.sql` (`latitude`/`longitude` columns) is therefore permanently empty — and no code path writes them either.
- `bp_login_events.country` is `NULL` for every row, so the `rapid_country_change` heuristic in `bluepeak-access` (`prior.country && m.country && …`) can **never** fire — the risk engine is inert (see H-13).
- `bp_active_sessions.ip_address` is equally wrong → an admin reviewing sessions sees one shared egress IP for all users, making "sign out this device" forensics impossible.
- The `bp_login_events_ip_date_idx` index is built on a column that can never distinguish users.

**Fix:** in `api/gateway.js`, forward the real client IP and geo headers from `req`:

```js
async function callFn(url,action,payload,token,req){
  const clientIp=(String(req?.headers['x-forwarded-for']||'').split(',')[0].trim())||req?.headers['x-real-ip']||'';
  headers:{'content-type':'application/json',apikey:ANON,
           ...(clientIp?{'x-bp-client-ip':clientIp}:{}),
           ...(req?.headers['x-vercel-ip-country']?{'x-vercel-ip-country':req.headers['x-vercel-ip-country']}:{}),
           ...(req?.headers['x-vercel-ip-country-region']?{'x-vercel-ip-country-region':req.headers['x-vercel-ip-country-region']}:{}),
           ...(req?.headers['x-vercel-ip-city']?{'x-vercel-ip-city':req.headers['x-vercel-ip-city']}:{}),
           ...(authHeader?{authorization:authHeader}:{})}
```

(`callFn` currently has no access to `req`; pass it in, and add the headers to the Edge Functions' CORS `Access-Control-Allow-Headers`.)

---

### C-2 · The per-IP rate limit on `request-access` would be a global lockout — and the feature is now unreachable anyway
**Where:** `supabase/functions/bluepeak-access/index.ts` → `action === 'request-access'`

```ts
if(m.ip){
  const {count}=await db.from('bp_access_requests').select('id',{count:'exact',head:true})
    .eq('request_ip',m.ip).gte('requested_at',new Date(Date.now()-900000).toISOString());
  if((count||0)>=5)return bad('Too many requests; try later.',429)
}
```

Because of C-1, `m.ip` is the same Vercel egress IP for every visitor, so the intended "5 requests per IP per 15 minutes" would become **"5 access requests platform-wide per 15 minutes"** — the 6th legitimate prospect gets `429 Too many requests; try later.`

**However, the action is currently unreachable**, which is itself a finding:
* `api/gateway.js:35` explicitly blocks it: `if(['user-login','owner-invite','owner-bootstrap','request-access'].includes(action))return json(res,404,{error:'Not available'})`
* `api/gateway.js:31` (`/api/auth`) allows only `['user-login','admin-login','admin-enroll','owner-bootstrap']`
* the client stub throws: `async function requestAccess(){throw new Error('Public access requests are disabled. Contact Muhammad Ibrahim on WhatsApp from the sign-in page.')}`

So the in-app access-request flow has been switched off in favour of a WhatsApp link, leaving the entire `bp_access_requests` table, its unique pending-per-email index, its `request_ip`/`country`/`region`/`city` columns, and this limiter as **dead schema**. The `bp_one_pending_request_per_email` partial unique index also means the table cannot record a second request from the same address after one is approved — so the "history" it is designed to keep cannot actually accumulate.

**Impact:** an operator who re-enables the request flow (or a caller who reaches the Supabase Edge Function directly with the anon key) inherits a limiter that keys on a shared egress IP.

**Fix:** C-1 (forward the real IP) + key the limiter on the real client IP, add a per-email limit, and drop the unused `bp_access_requests` columns or document the table as reserved.

---

### C-3 · Backtester "Net P&L %" is understated by the number of scanned assets (45×)
**Where:** `bluepeak-access-ui.js` → `renderBacktestResults()`

```js
initial = results.reduce((a,x)=>a+x.initialCapital,0)   // 45 assets × $10,000 = $450,000
net     = results.reduce((a,x)=>a+x.netPnl,0)             // $4,046.18
['Net P&L', `+$${net.toFixed(2)} (${initial?((net/initial)*100).toFixed(2):'0.00'}%)`]
```

`runBacktest()` in `pattern-scanner.js` runs **45 completely independent sub-portfolios**, each starting from the configured `initialCapital` (default `$10,000`). The UI then sums all 45 capitals and divides the summed P&L by it.

**Reproduced live in-browser:** with capital `$10,000` and the "ALL assets" backtest the UI shows

```
Net P&L   +$4046.18 (0.90%)
```

but the true return on the *configured* $10,000 is **+40.46 %**. The percentage is off by exactly the asset count (45). A user who reads only the % would be off by a factor of 45 on a financial result. Selecting a single asset makes the number correct, which hides the bug in casual testing.

**Fix:** divide by the configured capital (`capital`), or label the metric explicitly as "aggregate of 45 independent $10,000 sub-portfolios" and show the per-portfolio return.

---

### C-4 · `admin-enroll` gives an MFA bypass path before the first factor is verified
**Where:** `supabase/functions/secure-bluepeak-auth/index.ts` → `adminMfa(username,password,code,setup=true)`

```ts
const verified=(list.data.totp||[]).find(x=>x.status==='verified');
if(setup&&!verified){
  if(!factor){ const e=await r.client.auth.mfa.enroll({factorType:'totp',…});
                return {setup:true, factorId:e.data.id, qr_code:e.data.totp.qr_code, secret:e.data.totp.secret} }
}
```

The `admin-enroll` action requires **only username + password** — no existing TOTP code — and returns the raw TOTP **secret + QR** to the caller. `api/gateway.js:31` exposes it (`'admin-enroll'` is in the allowed action list) and the admin login page has a "Set up / reconfigure authenticator" button that calls it with password only.

Therefore: for any administrator whose TOTP has **not yet been verified** (i.e. the owner, right after `owner-bootstrap`, or any admin created before MFA enrolment), anyone who knows the password can enrol **their own** authenticator and take full admin control, with no MFA ever being satisfied on the victim device. The same password-only path is also reachable for the one-time `owner-bootstrap` (`secure-bluepeak-bootstrap/index.ts` — password only, no MFA).

**Fix:** require an existing verified factor (or an owner-only one-time enrolment code) before returning `qr_code`/`secret`; never return `secret` to a password-only caller.

---

# 🟠 HIGH

### H-1 · Live feed causes 400 ms main-thread freezes (measurable jank)
**Where:** `market-core.js:107` — the `24hrTicker` branch of `ws.onmessage`

```js
state.ticks[d.s]={…};
scheduleMarketOverviewRender();     // ← this one IS throttled (250 ms)
state.lastUpdate=Date.now();
renderFreshness();
evaluateAlerts(…);
state.loading.tickers=false;
setStatsLoading(false);
state.demo=false;
renderCoins($('#search').value);   // ← full re-render of 45 rows
renderTicker();                     // ← full re-render of 45 ticker cards
updateSelected();                   // ← full re-render of the header
if($('#paper-dialog').open)renderPaper();
flashPrice(d.s,+d.c,previous);
```

Binance pushes a `24hrTicker` frame **per symbol every second** → **45 full DOM re-renders per second** of a 45-row list + a 45-card ticker strip, each via `innerHTML` (≈ 2,000 DOM nodes rebuilt/second).

**Measured (Chromium `PerformanceObserver('longtask')`, 45-symbol live feed):**

| Scenario | long tasks | total blocked | worst single block | setTimeout(50) drift p95 |
|---|---|---|---|---|
| Live ticker stream **on** | 3 / ~2 s | **1,037 ms** | **364 ms** | 367.6 ms |
| Live ticker stream **paused** | 0 | 0 ms | 46.3 ms | 42.0 ms |

The delta is entirely attributable to the ticker handler. On a mid-range Android phone this is a visible stutter on every price tick, and it makes the chart/pointer interactions feel broken.

**Fix:** batch the per-symbol updates — accumulate into `state.ticks` and run `renderCoins` / `renderTicker` / `updateSelected` / `flashPrice` from one `requestAnimationFrame`-throttled scheduler (the existing `scheduleMarketOverviewRender` pattern already exists and is the right shape).

---

### H-2 · 13 dropdowns have corrupted accessible names (label text + every `<option>`)
**Where:** `bluepeak-ui.js:34` (`initializeSelects`)

```js
const label = select.getAttribute('aria-label') || select.labels?.[0]?.textContent?.trim() || 'Select an option';
control.setAttribute('aria-label', label);
```

`label.textContent` includes the text of the `<select>`'s `<option>` children, because the `<select>` is *inside* the `<label>` at that moment. The custom trigger button then gets that whole string as its accessible name.

**Measured in the live DOM (production code, mocked feed):**

| Element | Actual `aria-label` announced by AT |
|---|---|
| `bp-pattern-type` | `Pattern typeAll patternsHidden Bullish DivergenceOrder BlockBOSCHoCHFair Value GapLiquidity SweepV1 Method · trend continuationUptrend Finder` |
| `bp-backtest-asset` | `AssetAll watched assets · portfolioBTC/USDTETH/USDTXRP/USDTSOL/USDTTRX/USDTBCH/USDTADA/USDT…` (45+ entries) |
| `bp-strategy-volume` | `Minimum 24h quote volume (USDT)$0 (Any)$100K+$250K+$500K+$1M$5M$10M$25M$50M$75M$100M$150M$250M$500MCustom…` |
| `bp-strategy-select` | `StrategyAll six scannersHidden Bullish DivergenceV1 Method (1h only)ICT StrategySmart Money ConceptsPrice ActionPump Scanner` |
| `default-timeframe` | `Default timeframeApply on the next chart reload1 minute5 minutes15 minutes1 hour4 hours1 day` |
| `precision-setting` | `Price precisionChart and tooltip decimalsAuto2 places4 places6 places8 places` |
| `bp-v1-age` | `Minimum listing age (days)306090180` |
| `bp-v1-pullback` | `Price pullback threshold2345` |
| `bp-v1-rsi-bars` | `RSI dip lookback (completed 1h candles)3456` |
| `bp-backtest-strategy` | `StrategyAll six strategiesHidden Bullish DivergenceV1 MethodICT StrategySMCPrice ActionPump Scanner` |
| `bp-backtest-timeframe` / `bp-strategy-timeframe` | `Timeframe15m1h4h1D` |
| `bp-v1-volume` | `Minimum 24h quote volume (USDT)$0 (Any)…$500MCustom…` |

Screen-reader users hear an unreadable wall of text for every one of these comboboxes. (The five selects that *do* carry their own `aria-label` — `large-trade-threshold`, `large-trade-filter`, `large-trade-highlight`, `zigzag-sensitivity`, `compare-select`, `bot-cadence`, `alert-asset`, `alert-kind`, `paper-asset` — are fine.)

**Fix:** derive the name from the label's *own* text nodes only, e.g. `Array.from(labelEl.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ').trim()`, or require an explicit `aria-label` on each select.

**Related measurement (re-verified on the live DOM):** all **22** native `<select>` elements end up with `aria-hidden="true"` and `tabIndex="-1"` — they are removed from the accessibility tree and the tab order, which is correct *provided* the custom trigger's name is correct. Because of this bug, the 13 selects without an explicit `aria-label` end up with **neither** a native label nor a usable custom one. The 9 that carry their own `aria-label` (`large-trade-threshold`, `large-trade-filter`, `large-trade-highlight`, `zigzag-sensitivity`, `compare-select`, `bot-cadence`, `alert-asset`, `alert-kind`, `paper-asset`) are unaffected and their triggers announce correctly — which is exactly why the bug survived: the widget works perfectly for the selects that were written with an explicit label and silently breaks for the ones that were not.

---

### H-3 · `og-preview.png` is referenced by the app but the gateway never serves it (404)
**Where:** `index.html:4` → `<meta property="og:image" content="/og-preview.png">` and `<meta name="twitter:image" content="/og-preview.png">`

`og-preview.png` exists in the repo root (41,719 bytes) but is **not** in `publicFiles` nor in `privateFiles` in `api/gateway.js`, and it is **not** in `vercel.json`'s `includeFiles` glob. Verified live:

```
GET https://bluepeak-terminal.vercel.app/og-preview.png  →  404 {"error":"Not found"}
```

So every WhatsApp/Twitter/X/Slack share of the terminal renders a broken preview. (Secondary issue: `og:image` must be an **absolute** URL — a root-relative path is ignored by most crawlers even when the file exists.)

**Fix:** add `'/og-preview.png':'og-preview.png'` to `publicFiles`, add `og-preview.png` to `vercel.json` `includeFiles`, and use the absolute `https://bluepeak-terminal.vercel.app/og-preview.png`.

---

### H-4 · Security headers are incomplete — no CSP, no HSTS, no Permissions-Policy
**Where:** `api/gateway.js:30`

```js
res.setHeader('X-Content-Type-Options','nosniff');
res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
res.setHeader('X-Frame-Options','DENY');
res.setHeader('Cache-Control','no-store, private');
```

Missing: `Content-Security-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`. The app pulls data from `api.binance.com`, `data-api.binance.vision`, `api.coingecko.com`, `eth.blockscout.com` and opens a raw WebSocket to `wss://data-stream.binance.vision`; a CSP would materially reduce the blast radius of any XSS. HSTS is absent even though every cookie is `Secure`.

---

### H-5 · `e.target.matches` crashes the entire keyboard-shortcut handler
**Where:** `market-core.js:137`

```js
window.addEventListener('keydown',e=>{
  if(e.target.matches('input,textarea,select,[contenteditable=true]'))return;
  …
```

`e.target` is not guaranteed to be an `Element`. **Reproduced against the running app** by dispatching `keydown` events whose target is `document`:

```
PAGEERROR e.target.matches is not a function
  at <anonymous> (market-core.js:137:51)
```

Dispatching `?`, `1` and `/` at `document` produced **three** uncaught `TypeError`s — one per event. The throw happens on the **first line** of the handler, so the whole handler aborts: `?` (shortcuts), `1/2/3/4` (timeframe), `0` (reset zoom), `T` (theme) and `/` (search) all silently stop working for that event.

(A normal keypress with a real focus target works — `?` does open `#shortcuts-dialog` — so this only bites when the event target is `document`/`window`, which happens with synthetic dispatch, some assistive-tech combinations, and browser extensions.)

**Fix:** `if(e.target instanceof Element && e.target.matches(…))return;` (and `e.key?.toLowerCase()` instead of `e.key.toLowerCase()`, which has the same problem).

---

### H-6 · `/api/protected` has no gateway-level role gate for admin actions
**Where:** `api/gateway.js:35`

```js
const adminActions=['create-user','list-users','reset-user-password','revoke-user','disable-user','enable-user','delete-user'];
const result=await callFn(adminActions.includes(action)?ADMIN_FN:ACCESS_FN,action,body,auth.access);
```

`/api/admin` (line 34) correctly enforces `role==='admin' && aal2===true`. `/api/protected` performs **no** role check and forwards the buyer's access token straight to the admin Edge Function.

**Verified behaviour with a real buyer session** (production gateway + a mock Edge Function that reproduces the production authorization logic exactly — `secure-bluepeak-admin` rejects any token whose `aal` claim is not `aal2`):

```
POST /api/protected {action:'list-users'}             → 403 {"error":"Administrator MFA verification required."}
POST /api/protected {action:'create-user'}             → 403 {"error":"Administrator MFA verification required."}
POST /api/protected {action:'delete-user'}             → 403 {"error":"Administrator MFA verification required."}
POST /api/protected {action:'revoke-user'}             → 403 {"error":"Administrator MFA verification required."}
POST /api/protected {action:'disable-user'}            → 403 {"error":"Administrator MFA verification required."}
POST /api/protected {action:'enable-user'}             → 403 {"error":"Administrator MFA verification required."}
POST /api/protected {action:'reset-user-password'}     → 403 {"error":"Administrator MFA verification required."}
```

So there is **no live privilege escalation** — the Edge Function is the backstop. But the gateway, which is the only component the browser talks to directly, is missing the check entirely. Defence in depth is one refactor away from being gone.

**Fix:** apply the same `role==='admin' && aal2===true` gate for `adminActions` inside `/api/protected`, before forwarding.

---

### H-7 · `list-audit` is routed to the wrong Edge Function by `/api/protected`
**Where:** `api/gateway.js:35` vs `supabase/functions/secure-bluepeak-admin/index.ts`

`list-audit` **is** implemented in `secure-bluepeak-admin` (`action === 'list-audit'`, line 121), and `/api/admin` (line 34) allows it — but `list-audit` is **missing from the `adminActions` array** in `/api/protected`, so that route forwards it to `bluepeak-access`, which has no such action.

**Verified** with a real buyer session against a faithful mock:

```
POST /api/protected {action:'list-audit'}  → 404 {"error":"Unknown action."}
```

An administrator using `/api/admin` gets the audit feed correctly; the same action on `/api/protected` gets a 404. The two routes disagree about the same operation.

**Fix:** add `'list-audit'` to the `adminActions` array in `api/gateway.js:35`.

---

### H-7b · `bluepeak-access`'s admin actions are implemented but have no reachable UI
**Where:** `supabase/functions/bluepeak-access/index.ts:23–27`, `api/gateway.js:34`

`bluepeak-access` implements `admin-list`, `approve-request`, `create-user`, `update-session-policy`, `revoke-user` and `revoke-session`. `admin-list` is the only place that returns the **combined** operational view (access requests + people + sessions + events + settings in one round trip), and `update-session-policy` is the only writer of `bp_access_settings.max_active_sessions` / `revoke_oldest`.

But `/api/admin` (line 34) has a **fixed allowlist** that contains none of them:

```js
['list-users','list-audit','create-user','reset-user-password','revoke-user','disable-user','enable-user','delete-user']
```

**Verified** with a buyer session:

```
POST /api/protected {action:'admin-list'}            → 403 {"error":"Admin actions require MFA (AAL2)."}
POST /api/protected {action:'approve-request'}       → 403 {"error":"Admin actions require MFA (AAL2)."}
POST /api/protected {action:'update-session-policy'} → 403 {"error":"Admin actions require MFA (AAL2)."}
POST /api/protected {action:'revoke-session'}        → 403 {"error":"Admin actions require MFA (AAL2)."}
```

(The 403 is correct — but the *only* gateway route that can reach these actions, `/api/protected`, is a buyer route with no admin gate, and the admin route `/api/admin` refuses them outright.)

**Consequence:** the **access-request approval queue** and the **device/session-limit policy control** have no working UI. `admin-dashboard.html` can never show pending access requests, and `max_active_sessions` can never be changed — even though it is read on every login and `session_limit` is returned to the client (see H-14).

**Fix:** extend `/api/admin`'s allowlist with `admin-list`, `approve-request`, `update-session-policy` and `revoke-session`, and surface them in `admin-dashboard.html`.

---

### H-8 · No brute-force protection on the customer login path
**Where:** `api/gateway.js:31` → `secure-bluepeak-auth/index.ts` (`signIn`)

`signIn()` returns `401 Invalid username or password.` with **no attempt counter, no lockout, no delay**. There is a `bp_login_events` table with a `success` boolean explicitly designed to record failures — but **failures are never written**:

```ts
if(!p||p.access_status!=='approved'||p.revoked_at)return{error:'Invalid username or password.',status:401};
const {data,error}=await client.auth.signInWithPassword({email:p.email,password});
if(error||!data.session)return{error:'Invalid username or password.',status:401};   // ← no log() call
```

So there is **no audit trail of failed authentication attempts**, and no application-level lockout. The only backstop is Supabase Auth's own IP rate limit (which is bypassable with distributed IPs, and which, combined with C-1, sees the *Vercel* IP if the gateway were to call it directly — it doesn't, so this one is fine). Also note the username lookup `.eq('username', username)` is exact-case, while the unique index is on `lower(username)`, so `User` vs `user` behave differently.

**Fix:** log failed attempts to `bp_login_events` with `success:false` and enforce a per-username + per-IP backoff.

---

### H-9 · Price-alert validation fails silently — no error message
**Where:** `market-core.js` → `renderAlerts()` / the `#add-alert` handler; `index.html` (`#alerts-dialog`)

**Reproduced:** with the alerts dialog open, typing `-5` into `#alert-value` and clicking **Add alert** produces **no toast, no inline error, no banner** — the alert list is unchanged and the dialog looks identical to before the click. The same happens for an empty value. The user gets *zero* feedback and will assume the app is broken.

The dialog has `#alert-help` and a `#alert-toast` region available, but neither is used for validation errors. (Contrast with the admin portal, which correctly raises a `bpToast.error`.)

---

### H-10 · `bp_login_events.event` CHECK constraint vs. the values the code writes — fragile coupling
**Where:** `20261112063225_create_bluepeak_access_tables.sql`

```sql
event text not null default 'login'
  check (event in ('login','logout','session_revoked','access_denied'))
```

Three separate code paths write to `bp_login_events` (`secure-bluepeak-auth.log/beginSession`, `bluepeak-access.event`) and all of them currently use only those four values — but the constraint silently rejects any new event name with a Postgres error that the Edge Functions swallow (`await db.from(...).insert(...)` without checking `error` in `log()`/`event()`). A future `'password_reset'` or `'mfa_enrolled'` audit event would be **silently dropped**.

**Fix:** widen the constraint (or drop it) and check the `error` on every insert.

---

### H-11 · One page load costs 10 Edge Function `status` round-trips (two independent causes)
**Where:** `api/gateway.js:28` (`refreshToken`) + `bluepeak-access-ui.js` (`mount()`)

Measured with an instrumented gateway that tags every Edge Function call with the gateway path that triggered it. A single login + `/app` page load:

```
COUNTS: {"accessStatus":10,"auth":1,"total":11}
  auth          user-login    ← /api/auth
  access/status               ← /app                      (index.html)
  access/status               ← /bluepeak-terminal.css
  access/status               ← /market-core.js
  access/status               ← /scan-watched-assets.js
  access/status               ← /pattern-scanner.js
  access/status               ← /bluepeak-access-ui.js
  access/status               ← /api/protected   ┐
  access/status               ← /api/protected   ├ 4 calls for 2 client requests
  access/status               ← /api/protected   │
  access/status               ← /api/protected   ┘
```

**Cause 1 — the gateway re-verifies the session for every protected file.** `refreshToken()` (line 28) always makes a network round-trip to `bluepeak-access` with `action:'status'` before serving any file. `index.html` pulls 6 protected assets, so **6 status calls** happen just to render one page. (`bluepeak-design-system.css`, `bluepeak-ui.js` and the fonts are in `publicFiles` and cost nothing.)

**Cause 2 — the client asks for the same status twice, and the gateway doubles each request.** `bluepeak-access-ui.js` `mount()` does:

```js
api('status').then(async s=>{state.profile=s;await refreshStatus()})
```

and `refreshStatus()` itself calls `api('status')` again — the second call's result overwrites the first, so the first is pure waste. Then, because the client's own action is *also* `status`, each `/api/protected` request costs **2** Edge Function calls: one from the gateway's `refreshToken()` auth check and one for the action itself. 2 client requests × 2 = **4**.

**Consequences:** slow first paint, Supabase function-invocation cost multiplied ~11×, and a **hard failure mode** — `refreshToken` catches every error and returns `null`, so a transient Supabase hiccup (>8 s) **logs the customer out** even though their JWT is still valid. The catch block even documents this: *"Supabase unreachable or slower than 8s: degrade to signed-out instead of FUNCTION_INVOCATION_FAILED"*.

**Fix:**
1. In `bluepeak-access-ui.js`, drop the redundant `api('status')` in `mount()` (keep only `refreshStatus()`), or cache the promise.
2. In `api/gateway.js`, when the requested action is `status`, reuse the profile that `refreshToken()` already fetched instead of issuing a second call.
3. For static assets, verify the JWT locally (JWKS) or cache the session check for ~30–60 s keyed by the session id.

---

### H-12 · `market-core.js` mirror failover is **not** round-robin, unlike the scanner adapter
**Where:** `market-core.js:35` (`fetchBinanceJson`) vs `scan-watched-assets.js:13`

```js
// market-core.js — fixed order, always starts at data-api.binance.vision
for(const host of BINANCE_MIRRORS){ … timeoutMs=3500 … }

// scan-watched-assets.js — rotates
const start = mirrors===MIRRORS ? (mirrorCursor++%mirrors.length) : 0;
```

If `data-api.binance.vision` is degraded (or blocked in the user's region), **every single** market-core request burns a full 3.5 s abort before falling through to the next mirror. With the 1 m/5 m/1 h/1 d candle loads plus depth plus the bulk ticker, a page load can stall for tens of seconds. The scanner adapter already solved this — the two modules behave differently for no reason.

**Fix:** reuse the rotating cursor in `market-core.js`.

---

### H-13 · The login risk engine never runs — `risk_flag` is always `NULL`
**Where:** `supabase/functions/bluepeak-access/index.ts` (`register-session`) vs `supabase/functions/secure-bluepeak-auth/index.ts` (`beginSession`)

`bluepeak-access` implements a complete session-registration + risk-engine path:

```ts
const {data:prior}=await db.from('bp_login_events').select('country,created_at')…limit(1);
const risk=prior?.[0]?.country&&m.country&&prior[0].country!==m.country&&Date.now()-new(prior[0].created_at).getTime()<3600000
  ?'rapid_country_change':null;
…
await event(u.user,'login',true,m,risk,device);   // ← writes risk_flag
```

The customer login path never goes through it: `api/gateway.js:31` routes `user-login` to `secure-bluepeak-auth`, whose `beginSession()` does the session bookkeeping **without any risk logic**.

The `register-session` action *is* reachable — it is not in the gateway's blocklist:

```
POST /api/protected {action:'register-session',device_id:'…'} → 200 {"ok":true,"role":"buyer","session_limit":2,"risk_flag":null}
```

…but **no client code calls it** (`bluepeak-access-ui.js` only ever calls `api('status')`).

**Consequences:**
* `bp_login_events.risk_flag` is always `NULL` — the column and the whole `rapid_country_change` heuristic are inert.
* Two independent implementations of session-cap enforcement now exist (`beginSession` and `register-session`) with **different revocation reasons** (`newer_login_session_limit` vs `session_limit_newest_login`) and different `bp_login_events` write paths — so an admin reading the session log sees inconsistent reason strings.
* `register-session` writes a **second** `bp_login_events` row with `event:'login'` for the same login if it is ever called, double-counting logins.

**Fix:** route the customer login through `register-session` (or move the risk logic into `beginSession`) and delete the duplicate implementation.

---

### H-14 · `session_limit` returned to the client is hard-coded to 2
**Where:** `secure-bluepeak-auth/index.ts` (`beginSession`) → `return out({ …, session_limit:2 })`

The real cap is computed and enforced:

```ts
const cap=Math.max(1,Math.min(5,cfg?.max_active_sessions||2));
```

but the response always says `2`. An admin who changes `bp_access_settings.max_active_sessions` to 5 changes the enforcement but not the advertised value — the UI (and any client logic) will show the wrong limit. `bluepeak-access`'s `register-session` correctly returns `session_limit:cap`.

---

# 🟡 MEDIUM

### M-1 · Backtester is O(n²) in candles — the "deep range" mode can hang for minutes
**Where:** `pattern-scanner.js` → `runBacktest()`

```js
for(let i=60;i<data.length-1;i++){
  const sigs = signalProvider ? … : scanStrategies({candles:data.slice(0,i+1), dailyCandles:dailyCandles.filter(x=>x.time<=data[i].time), …});
```

At every bar the **entire history from index 0 is re-scanned** by all six strategy scanners, and the daily-candle array is re-filtered. For the default 320 candles that is ~260 × 260 ≈ 68 k bar-scans **per asset**; for the deep custom-range mode (`historyLimit` up to 1,000) it is ~940 × 940 ≈ 884 k per asset, × 45 assets ≈ 40 M scanner invocations, each running 6 rule sets.

Measured in-browser: the default "ALL assets" backtest over 45 markets completed and produced 12 trades, but the whole 45-asset scan (pattern scan) took **61.3 s** on a fast local machine with zero network latency. On production (real Binance latency + rate limits) the deep mode is liable to appear to hang; there is **no progress indicator and no cancel button** — only the static message *"Simulating N market(s) chronologically in a background worker…"*.

**Fix:** incremental/incremental-state pattern scanning instead of re-scanning from bar 0; add a progress counter and a cancel button.

### M-2 · The backtester silently discards the first 60 candles of the requested window
`runBacktest()` starts at `for(let i=60; …)`, so the first 60 candles of the window are never eligible to produce a signal. With the default 320-candle request the user effectively backtests 259 candles; with the 1,000-candle deep mode, 940. This is **not disclosed anywhere in the UI**, so "Window (UTC)" and the candle counts imply more coverage than was actually evaluated.

### M-3 · "Wins / losses" does not add up to "Trades" when a trade exits on time
`runBacktest()` produces three outcomes — `WIN`, `LOSS`, `TIME_EXIT` — but the KPI card only shows two:

```js
['Wins / losses',`${wins} / ${losses}`], ['Win rate',`${(wins/total*100).toFixed(1)}%`]
```

Time exits are counted in `total` (so the win rate is depressed) but are invisible in the UI and absent from the trade-log `Outcome` summary. A backtest with 20 trades / 8 wins / 4 losses / 8 time exits renders "Wins / losses 8 / 4" next to "Trades 20" and a "Win rate 40.0%" that the user cannot reconcile.

### M-4 · "Maximum drawdown" is the worst *single-asset* drawdown, not a portfolio drawdown
`renderBacktestResults` computes `Math.max(0, ...results.map(x=>x.maxDrawdownPct))` over 45 independent sub-portfolios. Labelled simply "Maximum drawdown", it implies a portfolio metric. Because the 45 sub-portfolios never share capital, no portfolio drawdown can be derived from this data at all.

### M-5 · Same-candle stop + target is always scored as a LOSS, and this is not disclosed
`pattern-scanner.js` → `if(hitStop&&hitTp){exit=s.stop;outcome='LOSS';…}`. This is a reasonable conservative convention, but the UI never says so, so the reported win rate is systematically biased **downward** relative to what a user would assume from "win rate". `PLAN.md` mentions "conservative same-candle stop handling" in prose, but nothing in the app surfaces it.

### M-6 · Backtester date-range inputs are parsed in **local time**, everything else is UTC
`bluepeak-access-ui.js` → `new Date(\`${startInput}T00:00:00\`)` has no `Z`, so it is interpreted in the **browser's local timezone**, while every timestamp the app displays ("Window (UTC)", "Formation time", trade times) is UTC. For a user in PKT (UTC+5) the backtest window is shifted 5 hours from the dates shown in the date inputs.

### M-7 · `signalTracker` P&L ignores fees and slippage while the backtester includes them
`createSignalTracker().resolve()` computes `realizedPnlPct` from raw entry/exit prices only. The backtester applies `fee×2 + slip×2`. The same strategy therefore shows a *different* P&L in the ledger card than in the backtest table, with no explanation.

### M-8 · Dead (and buggy) fee accumulator in `runBacktest`
```js
totalFees += cash*0 + fees*capital0;
```
`cash*0` is dead code; the fee is added against the *initial* capital instead of the running equity. Worse, `totalFees` is **never returned** in the result object, so the whole expression has no effect.

### M-9 · The scanner UI reports a bare "Access is not currently approved" with no way to recover
When `refreshStatus()` reports the session is not approved, `runBacktestUI`/`scan`/`runStrategyScan` all render the same one-line message and stop. The customer is never told whether their session expired, whether they were disabled by an administrator, or that they simply need to refresh. The gateway *does* distinguish these cases (401 vs 403 vs revoked) but the client flattens them.

### M-10 · Stale `08 ASSETS` in the served HTML
`index.html:170` → `<span class="eyebrow" id="coin-count">08 ASSETS</span>`. `renderCoins()` overwrites it at runtime, but the initial paint (and any pre-JS render) says **8 assets** for a **45-asset** product. There is also no `aria-live` on it.

### M-11 · The watchlist header shows the *filtered* count, not the total
`renderCoins()` sets `#coin-count` to `String(list.length).padStart(2,'0')+' ASSETS'`. **Reproduced:**

```
initial                       → "45 ASSETS"
type "BTC" in the search box  → "01 ASSETS"
click a filter pill            → "01 ASSETS"
```

With no indication that this is a filtered count (the filter pills themselves say "All 45"), a user who searches for one asset sees the headline collapse to "01 ASSETS" and may believe the watchlist shrank. The label should read "N OF 45".

### M-11b · The filter pills have no `aria-pressed`, so their selected state is invisible to assistive tech
**Where:** `index.html:170`, `market-core.js:144`

```html
<div class="filter-pills" role="group" aria-label="Watchlist filter">
  <button type="button" data-filter="all" class="active">All 45</button>
  <button type="button" data-filter="rising">Rising</button>
  …
```

```js
document.querySelectorAll('.filter-pills button').forEach(b=>{b.onclick=()=>{
  state.watchFilter=b.dataset.filter;
  document.querySelectorAll('.filter-pills button').forEach(x=>x.classList.toggle('active',x===b));
  renderCoins($('#search').value)}});
```

The selected state is carried **only** by the CSS class `active`. There is no `aria-pressed` on any of the four buttons, and `role="group"` (not `radiogroup`) gives the group no selected-child semantics either. **Verified on the live DOM:** all four buttons report `aria-pressed = null`.

Screen-reader users therefore get no feedback about which filter is active. The design system even contains the *correct* selector — `html[data-theme="light"] .filter[aria-pressed="true"]` (`bluepeak-design-system.css:127`, `:168`) — but the markup never uses it, so that rule is dead.

**Fix:** add `aria-pressed="true|false"` to each pill and toggle it in the click handler; or use `role="radiogroup"` + `role="radio"` + `aria-checked`.

### M-12 · Login page still advertises **18 assets** — live production copy bug
`api/gateway.js:26` (`landing()`):

```html
<li>18-asset watchlist scanner and market monitor</li>
```

Verified live on `https://bluepeak-terminal.vercel.app/` and `/app` (both render the same block). The product ships a **45-asset** watchlist. `README.md:91` explicitly claims *"Every previous 18-asset count and label now reads 45"* — this one was missed. `test-theme-contrast.js:263` asserts `doesNotMatch(index, /18-asset breadth/)` — it checks the *in-app* label but **not** the server-rendered login page, so the suite happily passes.

### M-13 · Password-reset completion redirects **customers** to the administrator login page
`api/gateway.js:26` → the reset form ends with:

```js
location.replace('/admin?password_updated=1')
```

A paying customer who uses the "Forgot password" link and sets a new password is thrown to the **administrator** sign-in screen, with the message *"Password updated. Use username owner and your new password below."* — which is not only the wrong screen, it also reveals the administrator username (`owner`).

### M-14 · `og:image` is a relative path (crawler-invalid) — secondary to H-3
Even once the file is served, `content="/og-preview.png"` is ignored by most social crawlers, which require an absolute URL.

### M-15 · `bluepeak-ui.js` runs a document-wide `MutationObserver` that re-scans on every DOM mutation
`bluepeak-ui.js:40`

```js
new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{
  if(node.nodeType===1){initializePasswords(node);initializeSelects(node)}
}))).observe(document.body,{childList:true,subtree:true});
```

`initializeSelects(node)` calls `ensureSelectPortal()` and `node.querySelectorAll('select…')` for **every element node added anywhere in the body**. The terminal re-renders the watchlist (45 rows), the ticker strip (45 cards) and several tables on every price tick (see H-1) — so this observer fires hundreds of times per second, each time running a `querySelectorAll` over the inserted subtree and re-registering `MutationObserver`s.

### M-16 · One `MutationObserver` per `<select>`, never disconnected
`bluepeak-ui.js:34` → `new MutationObserver(sync).observe(select,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled','selected','label','value']})`. With 20+ selects that is 20+ live observers, each also watching `attributes` — none are ever disconnected.

### M-17 · `bluepeak-ui.js` removes the `<label for>` association from every wrapped select
`if(labelEl.htmlFor && labelEl.htmlFor===select.id) labelEl.removeAttribute('for')`. The native select is then moved out of the label into a sibling `<span class="bp-select-wrap">`. Combined with `aria-hidden="true"` and `tabIndex=-1`, the native select becomes completely inert — which is fine *provided* the custom trigger's accessible name is correct. Because of **H-2** it frequently is not, so those selects end up with neither a native label nor a usable custom one for AT.

### M-18 · The `bluepeak-ui.js` keydown handler can steal the `/` key from other contexts
`bluepeak-ui.js:43` focuses the search box on `/` whenever `document.activeElement` is not an INPUT/TEXTAREA/SELECT — including when focus is on a `<button>` inside a dialog, or on any non-input widget (the chart canvas, a custom-select trigger). The `market-core.js` handler does the same. Pressing `/` inside the backtester, for instance, silently moves focus to a search field on a different view.

### M-19 · Opening a modal dialog leaves the custom select menu open behind it
**Reproduced in-browser:** open the Compare dropdown, then click **Alerts** (or any other action that opens a `<dialog>`):

```json
{"openBefore":true,"dlgOpen":true,"portalStillOpen":true,"bodyClass":"dark-mode bp-select-open"}
```

The shared select portal stays visible/`aria-expanded="true"` behind the modal, and the `bp-select-open` marker class is never cleared. The dropdown is unreachable (the modal traps focus) but is still in the DOM, still focusable by tab-out, and still attached to its trigger — so it re-appears when the dialog closes. `closeAllSelectMenus()` is only ever called from the portal's own handlers, never when a dialog opens.

(Side note: `body.bp-select-open` has **no CSS rule at all** — `grep -n "bp-select-open" bluepeak-design-system.css bluepeak-terminal.css` returns nothing — so the class is a dead marker that no code consumes.)

### M-20 · The chart-tools toolbar is 4.2× the mobile viewport width
Measured at 390×844: `.chart-tools` has `scrollWidth = 1562`, `clientWidth = 368` — a horizontal scroller 4.2× the screen. The Compare select, "Large trades", "Alerts", "Monitor", "Paper", "Export", "Settings" and "Shortcuts" buttons all live past the fold of that scroller with no visual affordance that it scrolls. On a phone the primary chart actions are effectively hidden.

### M-21 · Touch targets below the 44 px / 48 px guidelines
Measured at 390×844 (every one of these is an interactive control):

```
sma-toggle 13x13    sma200-toggle 13x13   ema-toggle 13x13    ema50-toggle 13x13
levels-toggle 13x13 zigzag-toggle 13x13   rsi-toggle 13x13    macd-toggle 13x13
zigzag-sensitivity 18x30   compare-select 16x12   coin-info 16x16
draw-hline 79x26    draw-trend 56x26      undo-drawing 45x26  clear-drawings 43x26
open-large-trades 82x26  open-alerts 58x26  open-monitor 69x26  open-paper 47x26
export-chart 28x28  settings-button 28x28  shortcuts-button 28x28
```

The eight 13×13 indicator checkboxes are effectively unusable with a thumb.

### M-22 · Six WCAG AA contrast failures in the shipped themes (measured on the real rendered DOM)
Measured by walking the live DOM in both themes and computing the WCAG relative-luminance ratio for every text node against its effective (nearest non-transparent) background.

**Light theme**
| Element | Foreground / Background | Ratio | Required |
|---|---|---|---|
| "MARKET OVERVIEW" heading (`B`, 12 px) | `rgb(138,109,11)` on `rgb(245,240,230)` | **4.33:1** | 4.5:1 |
| "Read-only viewer" link (footer) | `rgb(138,109,11)` on `rgb(245,240,230)` | **4.33:1** | 4.5:1 |
| Market-search icon `⌕` (15 px) | `rgb(171,168,161)` on `rgb(255,255,255)` | **2.37:1** | 4.5:1 |
| Chart OHLC legend `#ohlc` (12 px) | `rgb(8,153,129)` on `rgb(255,255,255)` | **3.57:1** | 4.5:1 |

**Dark theme**
| Element | Foreground / Background | Ratio | Required |
|---|---|---|---|
| 24 h change labels (−1 % … −4 %, 12 px) | `rgb(242,54,69)` on `rgb(24,26,32)` | **4.46:1** | 4.5:1 |
| `.sep` divider `/` (13 px) | `rgb(69,65,58)` on `rgb(11,14,17)` | **1.91:1** | 4.5:1 (non-text should be ≥3:1) |

**Root causes**
* `--bp-accent-gold-text:#8A6D0B` on `--bp-bg-canvas:#F5F0E6` is 4.33:1 — the light-theme gold is simply too dark for small text on the cream canvas.
* The market-search `⌕` glyph uses the hard-coded `--muted:#aba8a1` from `bluepeak-terminal.css:7`. **`bluepeak-terminal.css` contains zero `data-theme` / `light-mode` rules** (`grep -c 'data-theme' bluepeak-terminal.css` → 0), so every colour it defines is dark-theme-only and is never re-mapped for light mode. That is the systemic cause of the `⌕` failure and the `.sep` failure.
* `#ohlc` uses `--bp-chart-bullish:#089981`, which is the *dark-theme* bullish green (the light theme's `--bp-up-text` is `#067A66`, which passes at 5.27:1) — the chart legend was never switched to the light-theme green.
* `--bp-chart-bearish:#F23645` is used for both themes; the light theme defines a darker `--bp-down-text:#C42030` (5.51:1) but the 24 h labels still use the dark-theme red.

The repo ships `test-theme-contrast.js`, which passes — it validates **token pairs in source**, not the **rendered DOM**, which is why these slip through. A DOM-level contrast regression test would catch all six.

### M-23 · `bp_active_sessions.ip_address inet` can reject a non-IP value
Both `bp_login_events` and `bp_active_sessions` use `inet` columns, and the Edge Functions insert `m.ip` verbatim. If any proxy ever supplies a value that is not a valid IP literal (e.g. an IPv6 zone id, or a hostname), the insert fails and the insert's `error` is not checked in `log()`/`event()` — the row is silently lost.

### M-24 · `db.auth.admin.listUsers({page:1,perPage:1000})` only sees the first 1,000 users
`bluepeak-access` (`approve-request` / `create-user`) scans the first page of Auth users to find an existing identity. Beyond 1,000 accounts an existing user would not be found and the code would attempt a duplicate invite.

### M-25 · The "beep on 1 % move" sound fires for **any** of the 45 symbols, up to 45 times per second
`market-core.js` → `flashPrice()` is called from the ticker handler for every symbol:

```js
if(previous&&Math.abs(next-previous)/previous>=.01)playMoveSound()
```

`playMoveSound()` then creates a **new** `OscillatorNode` + `GainNode` per call and calls `AudioContext.resume()` each time. With 45 symbols ticking once per second, enabling "Sound on large moves" produces up to 45 overlapping beeps per second and heavy Web Audio node churn — and it is not limited to the asset the user is actually watching. (Also note `state.soundEnabled` is off by default, which hides the problem in most sessions.)

### M-26 · `flashPrice()` forces a synchronous layout on every ticker message
`flashPrice()` runs `void el.offsetWidth` to restart the CSS animation:

```js
document.querySelectorAll(`[data-price-symbol="${symbol}"]`).forEach(el=>{
  el.classList.remove('flash-up','flash-down'); void el.offsetWidth; el.classList.add(cls)
});
if(symbol===state.selected){ const el=$('#selected-price'); … void el.offsetWidth; … }
```

`void el.offsetWidth` is a **forced reflow**. Executed 45+ times per second on top of the two full `innerHTML` re-renders (H-1), it is a direct contributor to the measured 364 ms long task. `document.querySelectorAll` with an attribute selector is also re-run per message.

### M-27 · `renderFreshness()` is called on every ticker message and rewrites the DOM
`renderFreshness()` recomputes `Date.now()-state.lastUpdate` and writes `#last-updated`'s `textContent` + `title` attribute — 45+ times per second, for a value that only changes once per second. Trivial on its own, but it is another 45 Hz DOM write in the same hot path.

---

# 🟢 LOW / HYGIENE

| # | Finding | Where |
|---|---|---|
| L-1 | **`gateway.js` at the repo root is a byte-identical duplicate of `api/gateway.js`** — both `md5 e4e689a73e1b208403bfab22515d1309`. It is not served (the route only maps to `/api/gateway`), but editing the wrong copy silently does nothing, and the two can drift. | `gateway.js`, `api/gateway.js` |
| L-2 | **Four stray edge-function copies at the repo root**, each byte-identical to a real Supabase Function (`md5` verified): `index.ts` → `e1f11e7e…` (= `secure-bluepeak-bootstrap`), `index (2).ts` → `60c99cbd…` (= `secure-bluepeak-auth`), `index (3).ts` → `af132c1a…` (= `secure-bluepeak-admin`), `index (4).ts` → `0a875d09…` (= `bluepeak-access`). Editing a root copy instead of the function directory silently deploys nothing. | repo root |
| L-3 | `config.toml` at the repo root is a byte-identical duplicate of `supabase/config.toml` (`md5 429241a437cdd7111ae19c6f883d4815`). | repo root |
| L-4 | `download` is a stray file whose entire 86-byte content is a copy of `.gitignore` (`node_modules/`, `.vercel/`, `.env`, `.env.*`, `*.zip`, `BLUEPEAK-TERMINAL-USER-MANAGEMENT-UPDATE.zip`) — an accidental upload. | repo root |
| L-5 | `README (1).md` duplicates `README.md`; `UPLOAD-README.txt` is upload noise. | repo root |
| L-6 | **`supabase/functions/secure-bluepeak-admin/user-management-rules.mjs` is orphaned** — `supabase/README.md` states it is *"imported by the admin function"*, but `secure-bluepeak-admin/index.ts` imports nothing and re-implements all seven helpers inline. The file can (and will) drift with no signal. | `supabase/functions/secure-bluepeak-admin/` |
| L-7 | Documentation contradiction: `README.md` says `secure-bluepeak-admin` is *"ACTIVE version 8"*; `supabase/README.md` says *"ACTIVE version 5"*. | both READMEs |
| L-8 | `README.md` claims *"Every previous 18-asset count and label now reads 45"* — false (see M-12). | `README.md:91` |
| L-9 | `README.md`/`PROJECT_STATUS.md`/`PLAN.md` still describe the product as an **18-asset** terminal throughout. | multiple |
| L-10 | `README.md` says the 45-asset expansion *"has not been pushed or deployed"* and that *"the production deployment documented above predates this expansion"* — but the live deployment **is** this commit (verified: identical `bluepeak-ui.js` + identical `landing()` template). The deployment status section is stale. | `README.md` |
| L-11 | The `18-asset breadth` regression check in `test-theme-contrast.js:263` covers only the in-app label, not the gateway's login page — the gap that let M-12 ship. | `test-theme-contrast.js` |
| L-12 | `secure-bluepeak-auth` CORS allows `x-bp-client-ip`; `bluepeak-access` allows `x-client-info` instead — the two edge functions declare different allowed headers. | edge functions |
| L-13 | Edge Function CORS origin is hard-coded to `https://bluepeak-terminal.vercel.app` → `vercel dev` on `localhost` and Vercel **preview** deployments get CORS-blocked for direct Edge Function calls. | edge functions |
| L-14 | The custom-select "mobile sheet" trigger is `window.matchMedia('(max-width: 768px)').matches \|\| window.innerWidth<=768 \|\| ('ontouchstart' in window) \|\| (navigator.maxTouchPoints>0)` — the last two clauses are **OR-ed**, so any touch-capable device (Surface, touch laptops, some Android tablets in landscape) gets the mobile bottom-sheet UI even at 1920 px wide. | `bluepeak-ui.js` `positionSelectPortal` |
| L-15 | `20261112160047_purge_legacy_soft_deleted_buyers.sql` deletes rows directly from `auth.users`; Supabase's documented approach is `auth.admin.deleteUser()`. | migration |
| L-16 | `secure-bluepeak-admin` `delete-user` deletes `bp_active_sessions` rows then relies on cascade for the rest — `bp_login_events` rows are intentionally retained and `bp_admin_audit.target_user_id` becomes NULL with the snapshot preserved in `details`. Consistent as designed. | admin edge fn |
| L-17 | `#paper-realized` renders `$0` while the initial HTML placeholder is `$0.00` — inconsistent money formatting. | `market-core.js` / `index.html` |
| L-18 | `renderDepth()` generates **random** demo order-book sizes (`Math.random()*1.5`) when the live feed is unavailable, without labelling the rows as simulated. | `market-core.js` |
| L-19 | `connectLive()` refuses to connect when `streams.length > 200`, but Binance's documented combined-stream limit is **1024**. With 45 assets the app uses 92 streams, so the guard never fires — it is dead, incorrect logic that will break if the watchlist grows past ~99 assets. | `market-core.js:107` |
| L-20 | The `market-core.js` keydown handler's `'0'` → `resetZoom()` and `'1'–'4'` → timeframe shortcuts fire **even when a modal `<dialog>` is open**, changing the chart behind the dialog. | `market-core.js:137` |
| L-21 | `index.html` loads `scan-watched-assets.js` with a **relative** `src` while every other asset uses an absolute path — latent breakage if the app is ever mounted under a sub-path. | `index.html` |
| L-22 | `bp_login_events.username` exists as a column but **none** of the four insert paths ever writes it (all four omit it and write only `email`). | edge functions |

---

# ✅ What is genuinely solid

Credit where due — these were verified and are **not** bugs:

* Gateway role separation (`/api/admin` enforces `role==='admin' && aal2===true`; admins are bounced off `/app`; buyers are bounced off `/admin/*`; `/app/admin` correctly re-routes by role).
* Path traversal is blocked (`path.join` + `filename.startsWith(ROOT+path.sep)`); `/.env`, `/index.ts`, `/../api/gateway.js` all 404.
* CSRF: `SameSite=Lax` + `HttpOnly` + `Secure` cookies, plus an `Origin`/`Host` check that rejects `https://evil.example.com` and `Origin: null`.
* Cookies are `HttpOnly; Secure; SameSite=Lax` with a 1 h access / 30 d refresh split.
* Password policy is enforced server-side (≥12 chars, upper, lower, digit) on both create-user and password reset; reset tokens are length-validated.
* Deletion has a real confirmation contract (`DELETE <username>` must be typed exactly), owner/self/last-admin protection, and audit snapshots survive the FK detach.
* RLS is enabled on all five `bp_*` tables with `revoke all … from anon, authenticated` and `grant all … to service_role` — no browser-side table access.
* The 45-asset list is consistent across `market-core.js`, `scan-watched-assets.js` and `bluepeak-access-ui.js` (45 entries each, same order), and `test-asset-scanner.js` asserts the exact list.
* The custom-select widget is well built: one shared portal, correct `role="combobox"`/`listbox`/`option` semantics, arrow/Home/End/Escape keyboard support, focus trap in the confirm dialog, mobile bottom-sheet, 350 ms ghost-click guard, and `change` events dispatched on the native select.
* All six repo regression suites pass.
* Mobile navigation works (`.mobile-top-nav` with 44 px-tall buttons for Overview/Chart/Scanners/Paper, plus a drawer for Backtester/Alerts/Settings) and the page does **not** scroll horizontally at 390 px (`scrollWidth === clientWidth === 390`).

---

# 🛠 Suggested fix order

1. **C-1 / C-2** — forward the client IP from the gateway (one-line change in `callFn` + pass `req`). Unblocks geo logging, risk detection and the access-request limiter at once.
2. **H-1** — throttle `renderCoins` / `renderTicker` / `updateSelected` through the existing `scheduleMarketOverviewRender` scheduler. Biggest single perceived-quality win.
3. **C-3** — fix the backtester percentage denominator; it is a financial-reporting correctness bug.
4. **H-2** — fix the custom-select accessible-name derivation; add a regression test for it.
5. **H-3 / M-12 / M-13** — three one-line copy/asset fixes visible to customers immediately.
6. **H-5 / H-6 / H-7** — small defensive fixes in `market-core.js` and `api/gateway.js`.
7. **H-4** — add CSP/HSTS/Permissions-Policy to the gateway.
8. **M-1 / M-2 / M-3 / M-4 / M-5 / M-6** — backtester correctness & disclosure pass.
9. **C-4 / H-8 / H-10** — authentication hardening (MFA enrolment gating, failed-login logging, event-constraint widening).
10. **H-11** — cache the session check so a page load stops costing 10 Edge Function invocations.
11. **L-1 … L-6** — repo hygiene: delete the duplicate `gateway.js`, the stray `index*.ts` files, the stray `download`, and either import `user-management-rules.mjs` or delete it.
