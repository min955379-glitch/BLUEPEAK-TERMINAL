/* BluePeak — Paper Trade desk (guided command bands).
   Renders the live paper-simulation summary, ledger and trade log for the
   Paper Trade view only. Every other view keeps its existing behaviour.
   Depends on the market state published by market-core.js. */
(function () {
  const $ = (selector, root = document) => root.querySelector(selector);
  const REFRESH_MS = 2500;
  let scope = 'all';
  let timer = 0;

  function meta(symbol) {
    const found = assets.find((item) => item.symbol === symbol);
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

  /* Per-symbol simulation ledger derived from the session trade log. */
  function ledger() {
    const rows = new Map();
    for (const trade of state.paperTrades || []) {
      if (!trade || !trade.symbol) continue;
      let row = rows.get(trade.symbol);
      if (!row) {
        row = { symbol: trade.symbol, qty: 0, cost: 0, realized: 0 };
        rows.set(trade.symbol, row);
      }
      const qty = Number(trade.qty) || 0;
      const price = Number(trade.price) || 0;
      if (trade.side === 'BUY') {
        row.qty += qty;
        row.cost += qty * price;
      } else {
        const sold = Math.min(qty, row.qty);
        const average = row.qty > 1e-10 ? row.cost / row.qty : 0;
        row.realized += sold * (price - average);
        row.cost -= average * sold;
        row.qty -= sold;
        if (row.qty < 1e-10) {
          row.qty = 0;
          row.cost = 0;
        }
      }
    }
    return [...rows.values()];
  }

  function inScope(row) {
    if (scope === 'open') return row.qty > 1e-10;
    if (scope === 'closed') return row.qty <= 1e-10;
    return true;
  }

  function renderSummary(rows) {
    const open = rows.filter((row) => row.qty > 1e-10);
    const closed = rows.filter((row) => row.qty <= 1e-10);
    const summary = computePaper();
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
    set('pc-kpi-trades', String((state.paperTrades || []).length));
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
      const isOpen = row.qty > 1e-10;
      const average = isOpen ? row.cost / row.qty : 0;
      const mark = Number(state.ticks[row.symbol]?.lastPrice) || average;
      const pnl = normalized(isOpen ? row.qty * (mark - average) : row.realized);
      const tone = pnl > 0 ? 'up' : pnl < 0 ? 'down' : '';
      return '<tr>' +
        '<td data-label="Asset">' + asset.ticker + '/USDT</td>' +
        '<td data-label="Quantity">' + (isOpen ? precise(row.qty) : '—') + '</td>' +
        '<td data-label="Avg entry">' + (isOpen ? money(average) : '—') + '</td>' +
        '<td data-label="Live mark · P&amp;L"><span class="pc-mark">' + money(mark) + '</span>' +
        '<em class="pc-pnl ' + tone + '">' + signed(pnl) + '</em>' +
        (isOpen ? '' : '<small class="pc-tag">realized</small>') + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderLog(rows) {
    const body = $('#pc-log');
    if (!body) return;
    const allowed = new Set(rows.filter(inScope).map((row) => row.symbol));
    const trades = (state.paperTrades || [])
      .filter((trade) => trade && allowed.has(trade.symbol))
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
    const open = rows.filter((row) => row.qty > 1e-10);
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
    document.addEventListener('bp:alerts-change', render);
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
