/* BluePeak Terminal — Derivatives, Journal and Data Health views.
 *
 * Original implementation. Panel content informed by TradeBobbyTerminal (MIT) and
 * HyperData Terminal (Apache-2.0) — ideas studied, code not copied.
 *
 * Everything here is READ-ONLY market data. No orders, no keys, no execution.
 */
(function () {
  'use strict';

  const $ = (selector, scope) => (scope || document).querySelector(selector);
  const $$ = (selector, scope) => [...(scope || document).querySelectorAll(selector)];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function num(value, digits) {
    if (!Number.isFinite(Number(value))) return '—';
    return Number(value).toLocaleString('en-US', {
      minimumFractionDigits: digits == null ? 2 : digits,
      maximumFractionDigits: digits == null ? 2 : digits,
    });
  }
  function compact(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    if (abs >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return (n / 1e3).toFixed(2) + 'K';
    return n.toFixed(2);
  }
  function pct(value, digits) {
    if (!Number.isFinite(Number(value))) return '—';
    const n = Number(value);
    return (n > 0 ? '+' : '') + n.toFixed(digits == null ? 3 : digits) + '%';
  }
  function ago(time) {
    if (!Number.isFinite(Number(time))) return '—';
    const seconds = Math.max(0, (Date.now() - Number(time)) / 1000);
    if (seconds < 60) return `${Math.round(seconds)}s ago`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
    return `${Math.round(seconds / 86400)}d ago`;
  }

  /* A provenance pill: the whole point is that no number is ever shown without one. */
  function pill(provenance, labelOverride) {
    const meta = (window.BPData && window.BPData.PROVENANCE[provenance]) || { label: '—', detail: '' };
    const cls = `bp-prov bp-prov-${esc(provenance || 'stale')}`;
    return `<span class="${cls}" title="${esc(meta.detail)}">${esc(labelOverride || meta.label)}</span>`;
  }

  function emptyCard(title, body) {
    return `<article class="bp-card bp-derived-card"><h3>${esc(title)}</h3><p class="bp-muted">${esc(body)}</p></article>`;
  }

  /* ------------------------------------------------------------------ derivatives */

  const DerivativesView = {
    state: { symbol: null, data: null, busy: false, error: null, refreshAt: 0, pendingSymbol: null },

    mount() {
      if ($('#bp-derivatives')) return;
      const host = document.createElement('section');
      host.id = 'bp-derivatives';
      host.className = 'bp-module bp-deriv-module';
      host.setAttribute('aria-label', 'Derivatives market context');
      host.innerHTML = `
        <div class="bp-module-head">
          <div>
            <div class="eyebrow">PERPETUAL FUTURES · PUBLIC DATA</div>
            <h2>Derivatives context</h2>
          </div>
          <div class="bp-module-actions">
            <span id="bp-deriv-symbol" class="bp-chip">—</span>
            ${pill('delayed', '—')}
            <button type="button" class="toolbtn" id="bp-deriv-refresh">Refresh</button>
          </div>
        </div>
        <p class="bp-muted">Funding rate, open interest, account long/short ratio, taker flow and recent liquidations from Binance's public futures API. Read-only context — these are observed market statistics, not predictions or recommendations.</p>
        <div id="bp-deriv-body" class="bp-deriv-grid" role="region" aria-live="polite"></div>
      `;
      const anchor = $('#view-overview') || $('#view-chart-studio');
      if (anchor) anchor.append(host);
      $('#bp-deriv-refresh').addEventListener('click', () => this.load(true));
    },

    setSymbol(symbol) {
      if (!symbol) return;
      const norm = String(symbol).toUpperCase();
      if (norm === this.state.symbol && !this.state.busy && this.state.data && this.state.data.symbol === norm) return;
      this.state.symbol = norm;
      const chip = $('#bp-deriv-symbol');
      if (chip) chip.textContent = norm;
      if (this.state.busy) {
        this.state.pendingSymbol = norm;
        return;
      }
      if ($('#bp-derivatives') && this.isVisible()) this.load();
    },

    isVisible() {
      const host = $('#bp-derivatives');
      if (!host) return false;
      const view = host.closest('.view');
      return !view || view.classList.contains('is-active');
    },

    async load(force) {
      if (this.state.busy) {
        if (force) this.state.pendingSymbol = this.state.symbol || window.__bpSelectedSymbol?.() || 'BTCUSDT';
        return;
      }
      const symbol = this.state.symbol || window.__bpSelectedSymbol?.() || 'BTCUSDT';
      const engine = window.BPDerivatives;
      if (!engine) return;
      this.state.busy = true;
      const body = $('#bp-deriv-body');
      if (body && (!this.state.data || this.state.data.symbol !== symbol)) {
        body.innerHTML = `<div class="bp-deriv-loading">Loading derivatives data…</div>`;
      }
      try {
        const eng = this._engine || (this._engine = engine.create({ symbol: () => this.state.symbol || window.__bpSelectedSymbol?.() || 'BTCUSDT' }));
        const data = await eng.snapshot(symbol, { forceRefresh: Boolean(force) });
        this.state.data = data;
        this.state.error = null;
        this.render();
        HealthView.render();
      } catch (error) {
        this.state.error = String((error && error.message) || error);
        if (body) body.innerHTML = emptyCard('Derivatives unavailable', 'No public futures feed responded. The panel will retry on the next refresh. Spot data elsewhere is unaffected.');
        HealthView.render();
      } finally {
        this.state.busy = false;
        this.state.refreshAt = Date.now();
        const queued = this.state.pendingSymbol;
        this.state.pendingSymbol = null;
        if (queued && (queued !== symbol || !this.state.data || this.state.data.symbol !== queued)) {
          if (this.isVisible() || force) this.load(force);
        }
      }
    },

    render() {
      const body = $('#bp-deriv-body');
      const data = this.state.data;
      if (!body || !data) return;
      const head = $('#bp-derivatives .bp-module-actions');
      if (head) {
        const chip = head.querySelector('.bp-prov');
        if (chip) chip.outerHTML = data.unsupported ? pill('stale', 'NO PERP') : pill(data.provenance);
      }

      if (data.unsupported) {
        body.innerHTML = emptyCard(
          `No perpetual futures for ${data.symbol}`,
          data.unsupportedReason || 'No USDT perpetual contract on Binance Futures (-1121). Spot data elsewhere is unaffected.'
        );
        return;
      }

      const f = data.funding, oi = data.openInterest, ls = data.longShort, tk = data.taker, liq = data.liquidations;
      const cards = [];

      cards.push(f ? `
        <article class="bp-card bp-derived-card">
          <header><span class="card-kicker" title="Periodic fee paid between perpetual futures longs and shorts; positive means longs pay shorts">Funding rate</span>${pill(f.provenance)}</header>
          <b class="bp-metric ${f.value.ratePct >= 0 ? 'bp-up' : 'bp-down'}">${pct(f.value.ratePct, 4)}</b>
          <p class="bp-muted">${f.value.ratePct >= 0 ? 'Longs pay shorts' : 'Shorts pay longs'} · annualised ${pct(f.value.annualisedPct, 1)}</p>
          <dl class="bp-mini-stats">
            <div><dt>Mark</dt><dd>${num(f.value.markPrice, 2)}</dd></div>
            <div><dt>Index</dt><dd>${num(f.value.indexPrice, 2)}</dd></div>
            <div><dt>Next funding</dt><dd>${f.value.nextFundingTime ? new Date(f.value.nextFundingTime).toISOString().slice(11, 16) + ' UTC' : '—'}</dd></div>
          </dl>
        </article>` : emptyCard('Funding rate', 'Public funding feed unavailable right now.'));

      cards.push(oi ? `
        <article class="bp-card bp-derived-card">
          <header><span class="card-kicker" title="Total active perpetual futures contracts currently open; rising OI means new money entering">Open interest</span>${pill(oi.provenance)}</header>
          <b class="bp-metric">${compact(oi.value.current)}</b>
          <p class="bp-muted ${oi.value.changePct >= 0 ? 'bp-up' : 'bp-down'}">${pct(oi.value.changePct)} over the last ${Math.round((oi.value.spanMs || 0) / 3600000)}h · ${compact(oi.value.currentValue)} USDT notional</p>
          ${sparkline(oi.value.series.map(x => x.oi), oi.value.changePct >= 0)}
        </article>` : emptyCard('Open interest', 'Open-interest history unavailable right now.'));

      cards.push(ls ? `
        <article class="bp-card bp-derived-card">
          <header><span class="card-kicker" title="Ratio of trader accounts positioned long versus short on perpetual futures">Account long / short</span>${pill(ls.provenance)}</header>
          <b class="bp-metric">${num(ls.value.current, 2)}</b>
          <p class="bp-muted">${(ls.value.currentLong != null ? (ls.value.currentLong * 100).toFixed(1) + '% long / ' + (ls.value.currentShort * 100).toFixed(1) + '% short' : 'Retail positioning')} · ${pct(ls.value.changePct)} vs 24h ago</p>
          <div class="bp-ls-bar" role="img" aria-label="Long versus short account share">
            <span style="width:${Math.round((ls.value.currentLong || 0.5) * 100)}%"></span>
          </div>
        </article>` : emptyCard('Long / short ratio', 'Positioning data unavailable right now.'));

      cards.push(tk ? `
        <article class="bp-card bp-derived-card">
          <header><span class="card-kicker" title="Cumulative Volume Delta — net aggressive market buys minus aggressive market sells">Taker flow (CVD)</span>${pill(tk.provenance)}</header>
          <b class="bp-metric ${(tk.value.deltaPct || 0) >= 0 ? 'bp-up' : 'bp-down'}">${pct(tk.value.deltaPct)}</b>
          <p class="bp-muted">Buy ${compact(tk.value.buy)} vs sell ${compact(tk.value.sell)} in the last hour · cumulative delta ${compact(tk.value.delta)}</p>
          ${sparkline(tk.value.series.map(x => x.ratio), (tk.value.deltaPct || 0) >= 0)}
        </article>` : emptyCard('Taker flow', 'Taker buy/sell data unavailable right now.'));

      cards.push(liq ? `
        <article class="bp-card bp-derived-card">
          <header><span class="card-kicker" title="Recently force-closed leveraged positions reported by the public futures feed">Recent liquidations</span>${pill(liq.provenance)}</header>
          <b class="bp-metric">${compact(liq.value.total)} USDT</b>
          <p class="bp-muted">${compact(liq.value.longs)} longs · ${compact(liq.value.shorts)} shorts across ${liq.value.trades.length} public force orders</p>
          <ul class="bp-liq-list">
            ${liq.value.trades.slice(0, 5).map(t => `<li><span class="${t.side === 'LONG' ? 'bp-down' : 'bp-up'}">${t.side}</span> ${compact(t.notional)} USDT @ ${num(t.price, 2)} <small>${ago(t.time)}</small></li>`).join('') || '<li class="bp-muted">No public force orders in the current window.</li>'}
          </ul>
          <p class="bp-muted bp-fineprint">Binance's public endpoint only reports a partial window of forced orders, so this is a sample, not a census.</p>
        </article>` : emptyCard('Liquidations', 'Liquidation feed unavailable right now.'));

      body.innerHTML = cards.join('');
    },
  };

  function sparkline(values, positive) {
    const data = (values || []).filter(v => Number.isFinite(Number(v)));
    if (data.length < 2) return '';
    const w = 220, h = 38, pad = 2;
    const min = Math.min(...data), max = Math.max(...data);
    const span = max - min || 1;
    const points = data.map((v, i) => {
      const x = pad + (i / (data.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const color = positive ? 'var(--bp-chart-bullish,#60A5FA)' : 'var(--bp-chart-bearish,#F87171)';
    return `<svg class="bp-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Trend sparkline"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
  }

  /* ------------------------------------------------------------------ journal */

  const JournalView = {
    serverState: { loading: false, fetchedAt: 0, metrics: null, rows: [] },

    mount() {
      if ($('#bp-journal')) return;
      const host = document.createElement('section');
      host.id = 'bp-journal';
      host.className = 'bp-module';
      host.setAttribute('aria-label', 'Signal journal and performance');
      host.innerHTML = `
        <div class="bp-module-head">
          <div>
            <div class="eyebrow">FORWARD JOURNAL · APPEND-ONLY</div>
            <h2>Signal performance</h2>
          </div>
          <div class="bp-module-actions">
            <button type="button" class="toolbtn" id="bp-journal-refresh">Recalculate</button>
          </div>
        </div>
        <p class="bp-muted">A setup is recorded the first time it is seen and never edited afterwards. Outcomes are settled by the price that followed, so these statistics cannot be improved in hindsight. Only decided trades count toward win rate and average R.</p>
        <div id="bp-journal-body" class="bp-journal-grid"></div>
      `;
      const anchor = $('#view-overview') || $('#view-chart-studio');
      if (anchor) anchor.append(host);
      $('#bp-journal-refresh')?.addEventListener('click', () => this.render(true));
    },

    normalizeServerMetrics(metrics, rows) {
      if (!metrics || typeof metrics !== 'object') return null;
      const list = Array.isArray(rows) ? rows : [];
      const decided = Number(metrics.decided) || 0;
      const open = metrics.open != null && Number.isFinite(Number(metrics.open))
        ? Number(metrics.open)
        : list.filter(r => r && r.status === 'OPEN').length;
      const expired = metrics.expired != null && Number.isFinite(Number(metrics.expired))
        ? Number(metrics.expired)
        : list.filter(r => r && r.status === 'EXPIRED').length;
      const total = metrics.total != null && Number.isFinite(Number(metrics.total))
        ? Number(metrics.total)
        : Math.max(list.length, decided + open + expired);
      return { ...metrics, decided, open, expired, total };
    },

    async fetchServerMetrics(force) {
      if (typeof fetch !== 'function') return null;
      if (this.serverState.loading) return null;
      if (!force && this.serverState.fetchedAt && Date.now() - this.serverState.fetchedAt < 30000) {
        return this.serverState.metrics;
      }
      this.serverState.loading = true;
      try {
        const res = await fetch('/api/alerts', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'metrics' }),
        });
        if (!res || !res.ok) return null;
        const data = await res.json().catch(() => null);
        if (!data || !data.metrics || typeof data.metrics !== 'object') return null;
        const serverRows = Array.isArray(data.rows) ? data.rows : [];
        this.serverState.rows = serverRows;
        this.serverState.metrics = this.normalizeServerMetrics(data.metrics, serverRows);
        if (this.serverState.metrics.total > 0 || this.serverState.metrics.decided > 0 || this.serverState.metrics.open > 0 || this.serverState.rows.length > 0) {
          this.render(false, true);
        }
        return this.serverState.metrics;
      } catch {
        return null;
      } finally {
        this.serverState.loading = false;
        this.serverState.fetchedAt = Date.now();
      }
    },

    render(forceServer, skipFetch) {
      const body = $('#bp-journal-body');
      if (!body) return;
      const journal = (window.BPJournal && window.BPJournal) || null;
      const tracker = window.BluePeakSignalTracker;
      if (!journal) { body.innerHTML = emptyCard('Journal unavailable', 'The journal module did not load.'); return; }

      if (!skipFetch) void this.fetchServerMetrics(Boolean(forceServer));

      let rows = [];
      try {
        const stored = JSON.parse(localStorage.getItem('bp_signal_journal_v1') || '[]');
        if (Array.isArray(stored) && stored.length) rows = journal.journalAsRows(stored);
      } catch { /* ignore a corrupt journal and fall back to the ledger */ }
      if (!rows.length && tracker) rows = tracker.list();

      const serverRows = Array.isArray(this.serverState.rows) ? this.serverState.rows : [];
      const srv = this.normalizeServerMetrics(this.serverState.metrics, serverRows);
      const hasServer = Boolean(srv && (srv.decided > 0 || srv.open > 0 || srv.total > 0 || serverRows.length > 0));
      const fmtR = v => (v == null ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + 'R');

      if (!rows.length && !hasServer) {
        body.innerHTML = emptyCard('No settled signals yet', 'Run a scan from Pattern Scanners. Each setup is recorded at first sight and settles automatically as price moves, then appears here.');
        return;
      }

      const m = rows.length ? journal.metrics(rows) : srv;
      const byStrategy = rows.length ? journal.breakdown(rows, 'strategy') : [];

      const cards = `
        <article class="bp-card bp-derived-card"><header><span class="card-kicker" title="Count of resolved setups (wins plus losses) settled by subsequent price action">Decided trades</span>${!rows.length && hasServer ? pill('cached', 'SERVER') : ''}</header><b class="bp-metric">${m.decided}</b><p class="bp-muted">${m.open || 0} still open · ${m.expired || 0} expired · ${m.total || 0} recorded</p></article>
        <article class="bp-card bp-derived-card"><header><span class="card-kicker" title="Percentage of decided setups that reached target before stop loss">Win rate</span></header><b class="bp-metric">${m.winRate == null ? '—' : Number(m.winRate).toFixed(1) + '%'}</b><p class="bp-muted">${m.wins || 0} wins · ${m.losses || 0} losses</p></article>
        <article class="bp-card bp-derived-card"><header><span class="card-kicker" title="Mean return per decided setup measured in units of initial risk (R)">Average R</span></header><b class="bp-metric ${(m.averageR || 0) >= 0 ? 'bp-up' : 'bp-down'}">${fmtR(m.averageR)}</b><p class="bp-muted">Expectancy per decided trade</p></article>
        <article class="bp-card bp-derived-card"><header><span class="card-kicker" title="Gross winning R divided by gross losing R; above 1.0 means gains exceed losses">Profit factor</span></header><b class="bp-metric">${m.profitFactor == null ? '—' : m.profitFactor === Infinity ? '∞' : m.profitFactor}</b><p class="bp-muted">${fmtR(m.grossProfitR)} gained vs ${fmtR(-(m.grossLossR || 0))} given back</p></article>
        <article class="bp-card bp-derived-card"><header><span class="card-kicker" title="Largest peak-to-trough drop in cumulative R across settled setups">Max drawdown</span></header><b class="bp-metric bp-down">-${(m.maxDrawdownR || 0).toFixed(2)}R</b><p class="bp-muted">Largest peak-to-trough fall</p></article>
        <article class="bp-card bp-derived-card"><header><span class="card-kicker" title="Net cumulative return in R-multiples across all decided setups">Total R</span></header><b class="bp-metric ${(m.totalR || 0) >= 0 ? 'bp-up' : 'bp-down'}">${fmtR(m.totalR)}</b><p class="bp-muted">Best ${fmtR(m.bestR)} · worst ${fmtR(m.worstR)} · streak ${m.streak > 0 ? m.streak + 'W' : m.streak < 0 ? (-m.streak) + 'L' : '—'}</p></article>
      `;

      const curve = equityCurve(m.equity);
      const serverNote = rows.length && hasServer ? `
        <article class="bp-card bp-derived-card bp-span-2">
          <header><span class="card-kicker">Server-side settled ledger</span>${pill('cached', 'SERVER')}</header>
          <p class="bp-muted">${Number(srv.decided) || 0} decided (${Number(srv.wins) || 0}W / ${Number(srv.losses) || 0}L) · ${Number(srv.open) || 0} open · Win rate ${srv.winRate == null ? '—' : Number(srv.winRate).toFixed(1) + '%'} · Avg ${fmtR(srv.averageR)} · Total ${fmtR(srv.totalR)} · Max DD -${(srv.maxDrawdownR || 0).toFixed(2)}R</p>
        </article>` : '';
      const table = `
        <article class="bp-card bp-derived-card bp-span-2">
          <header><span class="card-kicker">Equity curve (cumulative R)</span></header>
          ${curve}
        </article>
        <article class="bp-card bp-derived-card bp-span-2">
          <header><span class="card-kicker">By strategy</span></header>
          ${byStrategy.length ? `<div class="bp-table-scroll"><table class="bp-table">
            <thead><tr><th scope="col">Strategy</th><th scope="col">Decided</th><th scope="col">Win rate</th><th scope="col">Avg R</th><th scope="col">Profit factor</th><th scope="col">Total R</th><th scope="col">Max DD</th></tr></thead>
            <tbody>${byStrategy.map(row => `<tr><td>${esc(row.name)}</td><td>${row.decided}</td><td>${row.winRate == null ? '—' : row.winRate + '%'}</td><td>${fmtR(row.averageR)}</td><td>${row.profitFactor == null ? '—' : row.profitFactor === Infinity ? '∞' : row.profitFactor}</td><td class="${(row.totalR || 0) >= 0 ? 'bp-up' : 'bp-down'}">${fmtR(row.totalR)}</td><td>-${(row.maxDrawdownR || 0).toFixed(2)}R</td></tr>`).join('')}</tbody>
          </table></div>` : '<p class="bp-muted">Not enough settled signals per strategy yet.</p>'}
        </article>
        ${serverNote}
      `;
      body.innerHTML = cards + table;
    },
  };

  function equityCurve(equity) {
    if (!equity || equity.length < 2) return '<p class="bp-muted">The curve appears once at least two trades have been decided.</p>';
    const w = 640, h = 160, pad = 24;
    const values = equity.map(p => p.cumulativeR);
    const min = Math.min(0, ...values), max = Math.max(0, ...values);
    const span = max - min || 1;
    const x = i => pad + (i / (values.length - 1)) * (w - pad * 2);
    const y = v => h - pad - ((v - min) / span) * (h - pad * 2);
    const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const zeroY = y(0).toFixed(1);
    const last = values[values.length - 1];
    const color = last >= 0 ? 'var(--bp-chart-bullish,#60A5FA)' : 'var(--bp-chart-bearish,#F87171)';
    return `<svg class="bp-equity" viewBox="0 0 ${w} ${h}" role="img" aria-label="Cumulative R equity curve, ending at ${last.toFixed(2)}R">
      <line x1="${pad}" y1="${zeroY}" x2="${w - pad}" y2="${zeroY}" class="bp-equity-zero"/>
      <polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>
      <text x="${w - pad}" y="${pad}" text-anchor="end" class="bp-equity-label">${(last > 0 ? '+' : '') + last.toFixed(2)}R over ${values.length} trades</text>
    </svg>`;
  }

  /* ------------------------------------------------------------------ data health */

  const HealthView = {
    mount() {
      if ($('#bp-data-health')) return;
      const host = document.createElement('section');
      host.id = 'bp-data-health';
      host.className = 'bp-module';
      host.setAttribute('aria-label', 'Data source health');
      host.innerHTML = `
        <div class="bp-module-head">
          <div><div class="eyebrow">PROVENANCE</div><h2>Data health</h2></div>
          <div class="bp-module-actions"><button type="button" class="toolbtn" id="bp-health-refresh">Check now</button></div>
        </div>
        <p class="bp-muted">Which source served the last value, and whether it was live, delayed, cached or stale. A stale series is never used to build a signal.</p>
        <div id="bp-health-body" class="bp-health-list"></div>
      `;
      const anchor = $('#view-settings');
      if (anchor) anchor.append(host); else $('#view-overview')?.appendChild(host);
      $('#bp-health-refresh')?.addEventListener('click', () => this.checkNow());
    },

    async checkNow() {
      const btn = $('#bp-health-refresh');
      if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
      try {
        const spotProbe = typeof window.BluePeakTerminal?.probeSpotHealth === 'function'
          ? Promise.resolve().then(() => window.BluePeakTerminal.probeSpotHealth())
          : (typeof window.BPAssetScanner?.loadAllTickers === 'function'
            ? Promise.resolve().then(() => window.BPAssetScanner.loadAllTickers({ forceRefresh: true }))
            : Promise.resolve(null));
        await Promise.allSettled([
          DerivativesView.load(true),
          spotProbe,
        ]);
      } finally {
        this.render();
        if (btn) { btn.disabled = false; btn.textContent = 'Check now'; }
      }
    },

    render() {
      const body = $('#bp-health-body');
      if (!body) return;
      const scanner = window.BPAssetScanner;
      const status = scanner && scanner.sourceStatus;
      const feedStatus = window.BluePeakTerminal?.getFeedStatus?.() || null;
      const rows = [];

      if (feedStatus || status) {
        const spotSource = feedStatus?.label || (status?.lastSource === 'binance' ? 'Binance public mirrors' : status?.lastSource) || 'Binance public mirrors';
        const spotProv = feedStatus?.mode === 'demo'
          ? 'demo'
          : (feedStatus?.mode === 'fallback' || feedStatus?.fallbackUsed || (status && status.fallbacks))
            ? 'delayed'
            : 'live';
        const spotDetail = feedStatus?.lastError || status?.lastError
          ? String(feedStatus?.lastError || status?.lastError)
          : (status && status.fallbacks)
            ? `${status.fallbacks} fallback(s) used; last at ${status.lastFallbackAt ? ago(status.lastFallbackAt) : '—'}`
            : feedStatus?.mode === 'demo'
              ? 'Synthetic demo series active'
              : `Primary feed${feedStatus?.lastUpdate ? ` · updated ${ago(feedStatus.lastUpdate)}` : ''}`;
        rows.push({
          name: 'Spot REST',
          source: spotSource,
          provenance: spotProv,
          detail: spotDetail,
        });
      }

      if (feedStatus) {
        rows.push({
          name: 'Spot WebSocket',
          source: feedStatus.wsConnected ? 'Binance stream' : (feedStatus.wsState || 'disconnected'),
          provenance: feedStatus.wsConnected ? 'live' : (feedStatus.wsState === 'connecting' ? 'delayed' : 'stale'),
          detail: feedStatus.wsConnected ? 'Live ticker, kline & depth stream' : (feedStatus.lastError || 'Disconnected — REST / fallback active'),
        });
      }

      if (status || feedStatus) {
        const usedFallback = Boolean((status && status.fallbacks) || feedStatus?.fallbackUsed);
        rows.push({
          name: 'Fallback feeds',
          source: status?.lastSource && status.lastSource !== 'binance' ? status.lastSource : 'Coinbase · Kraken · CoinGecko',
          provenance: usedFallback ? 'delayed' : 'live',
          detail: usedFallback
            ? `Active (${status?.fallbacks || 1} failover(s)${status?.lastFallbackAt ? '; last ' + ago(status.lastFallbackAt) : ''})`
            : 'Standby (primary healthy)',
        });
      }

      const deriv = DerivativesView.state.data;
      if (deriv) {
        rows.push({
          name: 'Derivatives (futures)',
          source: deriv.symbol,
          provenance: deriv.unsupported ? 'stale' : deriv.provenance,
          detail: deriv.unsupported
            ? (deriv.unsupportedReason || 'No USDT perpetual contract on Binance Futures (-1121)')
            : `${deriv.coverage} responded`,
        });
        const feeds = [
          ['Funding', deriv.funding, 'funding'],
          ['Open interest', deriv.openInterest, 'openInterest'],
          ['Long / short', deriv.longShort, 'ratio'],
          ['Taker flow', deriv.taker, 'taker'],
          ['Liquidations', deriv.liquidations, 'liquidations'],
        ];
        const errs = deriv.errors || {};
        for (const [label, val, errKey] of feeds) {
          const errMsg = errs[errKey];
          if (!val || errMsg) {
            rows.push({
              name: `Derivatives · ${label}`,
              source: deriv.symbol,
              provenance: val ? val.provenance : 'stale',
              detail: errMsg || (deriv.unsupportedReason || 'Feed unavailable'),
            });
          } else {
            rows.push({
              name: `Derivatives · ${label}`,
              source: val.source || deriv.symbol,
              provenance: val.provenance || 'live',
              detail: 'OK',
            });
          }
        }
      } else if (DerivativesView.state.error) {
        rows.push({
          name: 'Derivatives (futures)',
          source: DerivativesView.state.symbol || '—',
          provenance: 'stale',
          detail: DerivativesView.state.error,
        });
      }

      body.innerHTML = rows.length ? rows.map(row => `
        <div class="bp-health-row">
          <span class="bp-health-name">${esc(row.name)}</span>
          <span class="bp-health-source">${esc(row.source)}</span>
          ${pill(row.provenance)}
          <span class="bp-health-detail">${esc(row.detail)}</span>
        </div>`).join('') : '<p class="bp-muted">No data fetched in this session yet.</p>';
    },
  };

  /* ------------------------------------------------------------------ boot */

  let booted = false;
  function boot() {
    if (booted) return;
    booted = true;
    DerivativesView.mount();
    JournalView.mount();
    HealthView.mount();
    JournalView.render();
    HealthView.render();

    /* follow the chart's selection so the panel always describes what the user is looking at */
    const sym = window.__bpSelectedSymbol;
    DerivativesView.state.symbol = (typeof sym === 'function' && sym()) || 'BTCUSDT';
    const chip = $('#bp-deriv-symbol');
    if (chip) chip.textContent = DerivativesView.state.symbol;
    DerivativesView.load();

    window.addEventListener('bp:symbol-change', event => {
      DerivativesView.setSymbol(event.detail && event.detail.symbol);
    });
    window.addEventListener('bp:signals-updated', () => {
      JournalView.render();
      HealthView.render();
    });
    window.addEventListener('storage', event => {
      if (event.key === 'bp_signal_journal_v1' || event.key === 'bp_signal_history_v1') {
        JournalView.render();
      }
    });
    const workspace = document.getElementById('view-workspace');
    if (workspace && typeof MutationObserver === 'function') {
      let wasActive = workspace.classList.contains('is-active');
      new MutationObserver(() => {
        const active = workspace.classList.contains('is-active');
        if (active && !wasActive) {
          JournalView.render();
          HealthView.render();
          const currentSym = (typeof sym === 'function' && sym()) || DerivativesView.state.symbol || 'BTCUSDT';
          if (currentSym !== DerivativesView.state.symbol) {
            DerivativesView.setSymbol(currentSym);
          } else if (!DerivativesView.state.data || DerivativesView.state.data.symbol !== currentSym || Date.now() - DerivativesView.state.refreshAt > 60000) {
            DerivativesView.load();
          }
        }
        wasActive = active;
      }).observe(workspace, { attributes: true, attributeFilter: ['class'] });
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - DerivativesView.state.refreshAt > 120000) DerivativesView.load();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  window.BPDerivUI = { DerivativesView, JournalView, HealthView, boot };
})();
