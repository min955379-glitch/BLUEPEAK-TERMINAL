# Local Preview Harness

A local preview of the **real** product — the same `api/gateway.js` that Vercel
runs, the same `index.html`, the same CSS and the same browser JavaScript — with
Supabase replaced by a mock so the whole thing works with no outbound network
access and no real credentials.

Nothing in the product source tree is modified by the harness. The preview
banner is injected into the HTML response at serve time.

---

## Run it

```bash
cd /path/to/BLUEPEAK-TERMINAL        # MUST be the repository root
SUPABASE_URL=http://127.0.0.1:4321 \
SUPABASE_ANON_KEY=mock-anon-key \
  node /tmp/harness/server.js
```

Then open **http://127.0.0.1:4321/login**.

### The two requirements that fail silently

Both of these look like "the preview is just broken" and cost the most time to
diagnose, so they are called out explicitly.

| Requirement | What happens if it is wrong |
|---|---|
| **`cwd` must be the repository root** | `api/gateway.js` resolves static assets with `ROOT = path.resolve(process.cwd())`. Started from anywhere else, every stylesheet and script 404s and the app renders as unstyled HTML. |
| **`SUPABASE_URL` must point back at the harness** | Otherwise the gateway calls the real Supabase project. The sandbox has no egress to it, so every login returns `503 Authentication service is temporarily unavailable` and the login form appears to reject valid credentials. |

### Adding a new script or stylesheet

The gateway serves an **allowlist**, not a directory listing. A new file has to
be registered in three places or it 404s (and, if the gateway module is
already loaded, the preview must be restarted to pick the change up):

| File | What to add |
|---|---|
| `api/gateway.js` | `privateFiles` entry, e.g. `'/bluepeak-paper.js':'bluepeak-paper.js'` |
| `gateway.js` | The identical entry — the two files are kept byte-identical |
| `vercel.json` | The file name in `functions["api/gateway.js"].includeFiles` |

`bluepeak-design-system.css` and `bluepeak-ui.js` are `publicFiles` instead:
they are served before the session check so the sign-in page can render.

---

## Demo credentials

| Role | Username | Password | MFA code |
|---|---|---|---|
| Customer | `saaaaaddKhan1121` | `saaaaaddKhan1121` | — |
| Administrator | `admin` | `saaaaaddKhan1121` | any 6 digits |

## Routes

| Route | Purpose |
|---|---|
| `/login` | Customer sign-in → redirects to `/app` |
| `/app` | The protected terminal (45-asset market monitor, scanners, backtester, paper trading) |
| `/admin` | Administrator sign-in → redirects to `/admin/dashboard` |
| `/admin/dashboard` | Administrator dashboard |
| `/admin/users` | User management |

## Diagnostics

The harness exposes its own endpoints (they are handled before the gateway and
are never routed into it):

| Endpoint | Returns |
|---|---|
| `/__preview` | Preview URL, demo credentials, routes, counters, uptime |
| `/__health` | Liveness probe |
| `/__counters` | Edge Function call counters |
| `/__requests` | Recent requests with `Host`, `Origin` and forwarded-IP headers |
| `/__attributions` | Which Edge Function each call was attributed to |
| `/__hits` | Requested paths |
| `/__reset` | Clears all counters and logs |

---

## What the preview does and does not exercise

**Exercised for real:** the gateway's routing, static file serving, the origin /
Host CSRF check, session cookies (`bp_at` / `bp_rt`, `HttpOnly; Secure;
SameSite=Lax`), the login and logout flows, the admin role gate and AAL2
check, every page's CSS and JavaScript, both themes, and the custom-select
widget.

**Mocked:** Supabase Edge Functions (`secure-bluepeak-auth`,
`bluepeak-access`, `secure-bluepeak-admin`, `secure-bluepeak-bootstrap`) and
the `/auth/v1/token` refresh endpoint. The mock reproduces the real action
lists, including which actions require `role==='admin' && aal2===true` and
which return `404 {"error":"Unknown action."}`.

**Not exercised:** real Supabase row-level security, the real auth provider's
MFA enrolment, password reset e-mail delivery, and the per-IP rate limiter.
Those need the live project.

## Notes

* The preview proxy preserves the original `Host` header, so the gateway's
  origin check still behaves correctly through it — a same-origin browser
  request is accepted and a cross-origin one is rejected with `403`.
* The dashboard's Binance market data is fetched by the **browser**, not the
  server, so it resolves normally from a real client. Automated browser
  checks should stub it (see `/tmp/harness/lib.mjs`).

---

## Browser regression suites

Run against the preview on port 4321 (Puppeteer needs
`LD_LIBRARY_PATH=/tmp/chromium-libs/lib`):

```bash
cd /tmp/harness
LD_LIBRARY_PATH=/tmp/chromium-libs/lib node paper-check.mjs   # 53 checks — Paper Trade function
LD_LIBRARY_PATH=/tmp/chromium-libs/lib node paper-a11y.mjs    # 39 checks — semantics, keyboard, contrast
LD_LIBRARY_PATH=/tmp/chromium-libs/lib node paper-cta.mjs     # 190 checks — desk CTAs stay in-page
```

`paper-cta.mjs` is the guard for the desk popups. For every command-band CTA
(`#pc-open-paper`, `#pc-open-alerts`, `#pc-open-monitor`) at five viewports it
asserts that a real mouse click opens the matching `<dialog>` **inside the
current page**: the URL never changes, no new tab or popup is created, the
page behind the modal does not scroll, the modal stays inside the viewport,
its body scrolls internally, focus moves into it, Escape closes it, and the
page scroll lock is released. It also re-checks that the toolbar triggers
(`#open-paper`, `#open-alerts`, `#open-monitor`, `#alert-count`) still work.

