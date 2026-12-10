# Audit harness (evidence for BUG-REPORT.md)

Everything here is throwaway tooling used to reproduce the findings — it is not part of the app and can be deleted.

- `lib.js` — Playwright + bundled Chromium launcher, viewport presets (desktop 1440×900, laptop 1280×800, tablet 820×1180 touch, phone 390×844 / 360×740).
- `mock.js` — deterministic stand-in for the public Binance REST endpoints and the combined WebSocket (45 USDT pairs, completed candles, live ticks), so stale-data vs live-data behaviour can be told apart without network access.
- `run.js` — route interception wiring the mock into a page.
- `serve.js` — static server for the app (`/app`, assets) used by the browser runs.
- `genlogin.js` + `login_test.js` — render the gateway's real `landing()` HTML and serve it, for the public `/login` page audit.
- Scenario scripts: `layout.js` (all views × all viewports, overflow/clipping), `a11y.js` + `axe.js` (contrast, tap targets, axe-core), `fresh.js` (data-freshness sampling), `interact2.js` / `interact3.js` / `closing.js` (dropdowns, chart tools, dialogs, paper trade, monitor, alerts), `scanners.js` / `final.js` (scanner + back-tester), `cache.js`, `empty.js`, `guide.js`, `stale.js`, `resp.js`, `dropdowns.js`, `vis.js`, `geom.js`, `mob.js`, `logintest.js`.
- `shots/` — screenshots referenced in the report; `*.json` — raw measurements (`layout.json`, `a11y.json`, `axe.json`).

Run prerequisites (installed for the audit only, not committed): `npm i -D playwright-core @sparticuz/chromium axe-core`, then `node .audit/serve.js` in one shell and any scenario in another.
