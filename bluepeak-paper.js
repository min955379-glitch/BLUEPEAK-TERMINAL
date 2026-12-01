/* BluePeak — Paper Trade desk summary.
 *
 * Renders the live paper-simulation summary, session ledger and trade log for
 * the Paper Trade command page in the terminal. Every number comes from the
 * shared paper engine (bluepeak-paper-engine.js), which is the same engine the
 * dedicated /app/paper-desk workspace uses, so both surfaces always agree.
 */
(function () {
  const $ = (selector, root = document) => root.querySelector(selector);
  const REFRESH_MS = 2500;
  let scope = 'all';
  let timer = 0;

  const engine = () => window.BluePeakPaper;

  function meta(symbol) {
    const found = (window.BluePeakAssets || []).find((item) => item.symbol === symbol);
    return found || { symbol, ticker: symbol, name: symbol };
  }

  function signed(value) {
    const amount = normalized(value);
    return (amount > 0 ? '+' : '') + money(amount);
  }

  function normalized(value) {
    const amount = Number(value) || 0;
    return Math.abs(amount) < 1e-6 ? 0 : amount;
  }

  /* Per-symbol session ledger straight from the shared engine. */
  function ledger() {
    return engine().legacyLedger();
  }

  function inScope(row) {
    if (scope === 'open') return row.open;
    if (scope === 'closed') return !row.open;
    return true;
  }

  function renderSummary(rows) {
    const open = rows.filter((row) => row.open);
    const closed = rows.filter((row) => !row.open);
    const summary = engine().compute();
    const realized = summary.realized;
    const unrealized = summary.unrealized;
    const net = realized + unrealized;

    const set = (id, text, tone) => {
      const node = $('#' + id);
      if (!node) return;
      node.textContent = text;
      if (tone === undefined) return;
      const amount = normalized(tone);
      node.classList.remove('up', 'down');
      if (amount > 0) node.classList.add('up');
      else if (amount < 0) node.classList.add('down');
    };
    set('pc-kpi-net', signed(net), net);
    set('pc-kpi-realized', signed(realized), realized);
    set('pc-kpi-unrealized', signed(unrealized), unrealized);
    set('pc-kpi-open', String(open.length));

    const note = (id, text) => {
      const node = $('#' + id);
      if (node) node.textContent = text;
    };
    note('pc-kpi-net-note', 'Realized + unrealized');
    note('pc-kpi-realized-note', closed.length ? closed.length + ' closed position' + (closed.length === 1 ? '' : 's') : 'No closed trades yet');
    note('pc-kpi-unrealized-note', open.length ? 'Across ' + open.length + ' open position' + (open.length === 1 ? '' : 's') : 'No open positions');
    note('pc-kpi-open-note', open.length ? open.map((row) => meta(row.symbol).ticker).join(' · ') : 'No simulated holdings');
    note('pc-kpi-trades-note', 'This browser session');
    const fills = engine().ledger().filter((trade) => trade.status === 'FILLED');
    set('pc-kpi-trades', String(fills.length));
  }

  function renderLedger(rows) {
    const body = $('#pc-ledger');
    if (!body) return;
    const visible = rows.filter(inScope);
    if (!visible.length) {
      const message = scope === 'open'
        ? 'No open simulated positions in this session.'
        : scope === 'closed'
          ? 'No closed simulated positions in this session.'
          : 'No simulated trades yet. Open the paper desk to log a practice entry.';
      body.innerHTML = '<tr><td class="pc-empty" colspan="4">' + message + '</td></tr>';
      return;
    }
    body.innerHTML = visible.map((row) => {
      const asset = meta(row.symbol);
      const avg = row.open ? row.avg : 0;
      const pnl = normalized(row.unrealized);
      const tone = pnl > 0 ? 'up' : pnl < 0 ? 'down' : '';
      const side = (row.side === 'SHORT' || row.qty < 0) ? 'short' : 'long';
      return '<tr>' +
        '<td data-label="Asset">' + asset.ticker + '/USDT<small class="pc-tag">' + side.toUpperCase() + '</small></td>' +
        '<td data-label="Quantity">' + precise(Math.abs(row.qty)) + '</td>' +
        '<td data-label="Avg entry">' + (row.open ? money(avg) : '—') + '</td>' +
        '<td data-label="Live mark · P&L"><span class="pc-mark">' + (row.mark === null || row.mark === undefined ? '—' : money(row.mark)) + '</span>' +
        '<em class="pc-pnl ' + tone + '">' + signed(pnl) + '</em>' +
        (row.open ? '' : '<small class="pc-tag">realized</small>') + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderLog(rows) {
    const body = $('#pc-log');
    if (!body) return;
    const allowed = new Set(rows.filter(inScope).map((row) => row.symbol));
    const trades = engine().ledger()
      .filter((trade) => trade.status === 'FILLED' && allowed.has(trade.symbol))
      .slice()
      .reverse()
      .slice(0, 30);
    if (!trades.length) {
      body.innerHTML = '<tr><td class="pc-empty" colspan="4">No paper trades logged in this session.</td></tr>';
      return;
    }
    body.innerHTML = trades.map((trade) => {
      const asset = meta(trade.symbol);
      const buy = trade.side === 'BUY';
      return '<tr>' +
        '<td data-label="Side"><b class="' + (buy ? 'up' : 'down') + '">' + (buy ? 'BUY' : 'SELL') + '</b></td>' +
        '<td data-label="Asset · qty">' + asset.ticker + ' · ' + precise(trade.qty) + '</td>' +
        '<td data-label="Fill">' + money(trade.price) + '</td>' +
        '<td data-label="Time">' + new Date(trade.time).toLocaleTimeString() + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderChips(rows) {
    const open = rows.filter((row) => row.open);
    const text = (id, value) => {
      const node = $('#' + id);
      if (node) node.textContent = value;
    };
    text('pc-band-positions', open.length + ' OPEN POSITION' + (open.length === 1 ? '' : 'S'));

    const alerts = state.alerts || [];
    const pending = alerts.filter((alert) => !alert.triggered).length;
    const triggered = alerts.length - pending;
    text('pc-band-alerts-text', pending ? pending + ' PENDING' : 'NO ALERTS ARMED');
    text('pc-band-signals', triggered ? triggered + ' SIGNAL' + (triggered === 1 ? '' : 'S') : 'NO SIGNALS');

    const monitor = $('#pc-band-monitor');
    const monitorText = $('#pc-band-monitor-text');
    const running = !!state.botRunning;
    if (monitor) monitor.classList.toggle('is-paused', !running);
    if (monitorText) monitorText.textContent = state.botScanInFlight ? 'SCANNING' : running ? 'RUNNING' : 'PAUSED';
    text('pc-band-cadence', 'EVERY ' + (state.botInterval || 5) + ' MIN');

    const feed = $('#pc-feed-label');
    if (feed) {
      feed.textContent = state.live ? 'LIVE PUBLIC FEED' : state.demo ? 'DEMO FEED' : 'CONNECTING TO PUBLIC FEED';
    }
    const chip = $('#pc-feed-chip');
    if (chip) chip.classList.toggle('is-paused', !state.live && !state.demo);
  }

  function render() {
    if (!isDeskActive()) return;
    const rows = ledger();
    renderSummary(rows);
    renderLedger(rows);
    renderLog(rows);
    renderChips(rows);
  }

  function isDeskActive() {
    const app = document.getElementById('app');
    return !!app && app.dataset.page === 'paper';
  }

  function start() {
    if (timer) return;
    timer = setInterval(render, REFRESH_MS);
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = 0;
  }

  function bind() {
    const select = $('#paper-scope');
    if (select && !select.dataset.bpPaperBound) {
      select.dataset.bpPaperBound = 'true';
      select.addEventListener('change', () => {
        scope = select.value === 'open' || select.value === 'closed' ? select.value : 'all';
        render();
      });
    }
    document.addEventListener('bp:view-change', (event) => {
      const page = event.detail && event.detail.page;
      if (page === 'paper') {
        render();
        start();
      } else {
        stop();
      }
    });
    document.addEventListener('bp:paper-change', render);
    document.addEventListener('bp:ticks', render);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else if (isDeskActive()) {
        render();
        start();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();
})();
