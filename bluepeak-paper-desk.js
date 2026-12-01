/* BluePeak — Paper Trading desk workspace.
 *
 * A dedicated, full-viewport trading workspace served at /app/paper-desk.
 * It shares one ledger, one asset catalogue and one dropdown component with
 * the terminal shell, so a trade placed here is visible in the terminal's
 * session ledger and vice versa.
 *
 * Data sources:
 *   - prices: the same public Binance spot API the terminal uses (REST 24h
 *     ticker snapshot plus the combined WebSocket ticker stream). No price is
 *     ever invented locally.
 *   - simulation: bluepeak-paper-engine.js (average-cost long/short netting,
 *     virtual balance, market and limit orders).
 *   - session: sessionStorage, same key the terminal desk uses.
 */
(function () {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const ASSETS = window.BluePeakAssets || [];
  const engine = window.BluePeakPaper;
  const desk = {
    symbol: 'BTCUSDT',
    side: 'BUY',
    orderType: 'MARKET',
    qty: 0.01,
    limitPrice: null,
    pending: null,
    filter: { symbol: 'ALL', side: 'ALL', status: 'ALL' },
    sort: 'time-desc',
    feed: { status: 'CONNECTING', lastUpdate: 0, handle: null, attempt: 0 },
  };

  /* ---------- formatting ---------- */
  const num = (value) => (Number.isFinite(+value) ? +value : 0);
  const money = (value) => {
    const amount = num(value);
    return '$' + amount.toLocaleString('en-US', { maximumFractionDigits: Math.abs(amount) < 1 ? 5 : 2 });
  };
  const signed = (value) => {
    const amount = num(value);
    return (amount > 0 ? '+' : '') + money(amount);
  };
  const precise = (value) => num(value).toLocaleString('en-US', { maximumFractionDigits: 8 });
  const pct = (value) => (num(value) > 0 ? '+' : '') + num(value).toFixed(2) + '%';
  const assetOf = (symbol) => ASSETS.find((a) => a.symbol === symbol) || { symbol, name: symbol, ticker: symbol };
  const clockOf = (time) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  /* ---------- market data (public Binance spot, same provider as the terminal) ---------- */
  const market = window.BluePeakMarket;

  async function loadSnapshot() {
    try {
      const rows = await market.fetchJson('/api/v3/ticker/24hr');
      const wanted = new Set(ASSETS.map((a) => a.symbol));
      for (const row of rows) {
        if (!wanted.has(row.symbol)) continue;
        engine.setTick(row.symbol, {
          lastPrice: +row.lastPrice,
          priceChangePercent: +row.priceChangePercent,
          highPrice: +row.highPrice,
          lowPrice: +row.lowPrice,
          quoteVolume: +row.quoteVolume,
        });
      }
      desk.feed.lastUpdate = Date.now();
      setFeedStatus(desk.feed.handle ? 'LIVE STREAM' : 'REST SNAPSHOT');
      render();
    } catch (error) {
      setFeedStatus('FALLBACK');
    }
  }

  function connectStream() {
    if (desk.feed.handle) return;
    const symbols = ASSETS.map((asset) => asset.symbol);
    desk.feed.handle = market.connectTickers(symbols, (tick) => {
      engine.setTick(tick.symbol, {
        lastPrice: tick.lastPrice,
        priceChangePercent: tick.priceChangePercent,
        highPrice: tick.high,
        lowPrice: tick.low,
        quoteVolume: tick.quoteVolume,
      });
      desk.feed.lastUpdate = Date.now();
      engine.checkWorkingOrders();
      scheduleRender();
    }, (status) => {
      if (status === 'LIVE') {
        desk.feed.attempt = 0;
        desk.feed.lastUpdate = Date.now();
        setFeedStatus('LIVE STREAM');
      } else {
        setFeedStatus('RECONNECTING');
        const delay = Math.min(15000, 1000 * Math.pow(2, desk.feed.attempt++));
        setTimeout(() => {
          if (desk.feed.handle) { desk.feed.handle.close(); desk.feed.handle = null; }
          connectStream();
        }, delay);
      }
    });
  }

  function setFeedStatus(status) {
    desk.feed.status = status;
    const node = $('#pd-feed-label');
    if (node) node.textContent = status;
    const chip = $('#pd-feed');
    if (chip) chip.classList.toggle('is-paused', status !== 'LIVE STREAM');
  }

  /* ---------- rendering ---------- */
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  function render() {
    renderHeader();
    renderTicket();
    renderPositions();
    renderHistory();
  }

  function renderHeader() {
    const asset = assetOf(desk.symbol);
    const tick = engine.state.ticks[desk.symbol] || {};
    const change = num(tick.priceChangePercent);
    const price = $('#pd-price');
    const delta = $('#pd-change');
    const name = $('#pd-asset-name');
    if (name) name.textContent = asset.name + ' / USDT';
    if (price) price.textContent = tick.lastPrice ? money(tick.lastPrice) : '—';
    if (delta) {
      delta.textContent = tick.priceChangePercent === undefined ? '—' : pct(change) + ' · 24h';
      delta.className = 'pd-quote-change ' + (change >= 0 ? 'up' : 'down');
    }
    const updated = $('#pd-updated');
    if (updated) {
      const seconds = desk.feed.lastUpdate ? Math.max(0, Math.floor((Date.now() - desk.feed.lastUpdate) / 1000)) : null;
      updated.textContent = seconds === null ? 'Waiting' : seconds < 2 ? 'just now' : seconds < 60 ? seconds + 's ago' : Math.floor(seconds / 60) + 'm ago';
    }
    const summary = engine.compute();
    const balance = $('#pd-balance');
    if (balance) balance.textContent = money(summary.balance);
    const equity = $('#pd-equity');
    if (equity) {
      equity.textContent = signed(summary.netPnl);
      equity.className = 'pd-metric-value ' + (summary.netPnl > 0 ? 'up' : summary.netPnl < 0 ? 'down' : '');
    }
    const count = $('#pd-open-count');
    if (count) count.textContent = String(openPositions().length);
  }

  function currentPrice(symbol) {
    const tick = engine.state.ticks[symbol] || {};
    return num(tick.lastPrice);
  }

  function renderTicket() {
    const price = currentPrice(desk.symbol);
    const priceNode = $('#pd-ticket-price');
    if (priceNode) priceNode.textContent = price ? money(price) : 'Waiting for live price';
    const limitField = $('#pd-limit-field');
    if (limitField) limitField.hidden = desk.orderType !== 'LIMIT';
    const limitInput = $('#pd-limit-price');
    if (limitInput && desk.orderType === 'LIMIT' && !limitInput.value && price) limitInput.value = price.toFixed(2);
    const effective = desk.orderType === 'LIMIT' ? num(desk.limitPrice, price) : price;
    const value = $('#pd-est-value');
    if (value) value.textContent = effective && desk.qty ? money(desk.qty * effective) : '—';
    const qtyInput = $('#pd-qty');
    if (qtyInput && document.activeElement !== qtyInput && String(desk.qty) !== qtyInput.value) qtyInput.value = String(desk.qty);
    const amountInput = $('#pd-amount');
    if (amountInput && document.activeElement !== amountInput && effective && desk.qty) {
      amountInput.value = (desk.qty * effective).toFixed(2);
    }
    $$('.pd-side-btn').forEach((button) => {
      const active = button.dataset.side === desk.side;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    $$('.pd-type-btn').forEach((button) => {
      const active = button.dataset.type === desk.orderType;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    const submit = $('#pd-submit');
    if (submit) submit.textContent = desk.side === 'BUY' ? 'Review buy order' : 'Review sell order';
  }

  function openPositions() {
    const summary = engine.compute();
    return Object.keys(summary.positions)
      .map((symbol) => summary.positions[symbol])
      .filter((position) => position.status === 'OPEN')
      .sort((a, b) => (b.lastTradeTime || 0) - (a.lastTradeTime || 0));
  }

  function renderPositions() {
    const body = $('#pd-positions-body');
    if (!body) return;
    const positions = openPositions();
    if (!positions.length) {
      body.innerHTML = '<tr><td class="pd-empty" colspan="9">No open positions. Buy or short an asset to open one.</td></tr>';
      return;
    }
    body.innerHTML = positions.map((position) => {
      const asset = assetOf(position.symbol);
      const pnl = position.unrealized;
      const tone = pnl > 0 ? 'up' : pnl < 0 ? 'down' : '';
      const qty = position.side === 'LONG' ? position.longQty : position.shortQty;
      const entry = position.side === 'LONG' ? position.longAvg : position.shortAvg;
      return '<tr>' +
        '<td data-label="Asset"><b>' + asset.ticker + '/USDT</b><small>' + asset.name + '</small></td>' +
        '<td data-label="Side"><span class="pd-side-tag ' + position.side.toLowerCase() + '">' + position.side + '</span></td>' +
        '<td data-label="Entry price">' + money(entry) + '</td>' +
        '<td data-label="Current price">' + (position.mark === null ? '—' : money(position.mark)) + '</td>' +
        '<td data-label="Quantity">' + precise(qty) + '</td>' +
        '<td data-label="Unrealized P/L"><em class="' + tone + '">' + signed(pnl) + '</em></td>' +
        '<td data-label="Realized P/L"><em class="' + (position.realized > 0 ? 'up' : position.realized < 0 ? 'down' : '') + '">' + signed(position.realized) + '</em></td>' +
        '<td data-label="Status"><span class="pd-status-tag open">OPEN</span></td>' +
        '<td data-label="Action"><button type="button" class="pd-btn pd-btn-small" data-close-position="' + position.symbol + '">Close</button></td>' +
        '</tr>';
    }).join('');
  }

  function historyRows() {
    const rows = engine.history();
    const filtered = rows.filter((row) => {
      if (desk.filter.symbol !== 'ALL' && row.symbol !== desk.filter.symbol) return false;
      if (desk.filter.side !== 'ALL' && row.side !== desk.filter.side) return false;
      if (desk.filter.status !== 'ALL' && row.status !== desk.filter.status) return false;
      return true;
    });
    const direction = desk.sort.endsWith('asc') ? 1 : -1;
    const key = desk.sort.split('-')[0];
    filtered.sort((a, b) => {
      if (key === 'time') return ((a.time || 0) - (b.time || 0)) * direction;
      if (key === 'pnl') return (num(a.pnl) - num(b.pnl)) * direction;
      if (key === 'qty') return (num(a.qty) - num(b.qty)) * direction;
      return 0;
    });
    return filtered;
  }

  function renderHistory() {
    const body = $('#pd-history-body');
    if (!body) return;
    const rows = historyRows();
    if (!rows.length) {
      body.innerHTML = '<tr><td class="pd-empty" colspan="8">No trades match the current filters.</td></tr>';
      return;
    }
    body.innerHTML = rows.map((row) => {
      const asset = assetOf(row.symbol);
      const pnl = row.pnl === null ? null : num(row.pnl);
      const tone = pnl === null ? '' : pnl > 0 ? 'up' : pnl < 0 ? 'down' : '';
      const cancel = row.status === 'WORKING'
        ? '<button type="button" class="pd-btn pd-btn-small" data-cancel-order="' + row.id + '">Cancel</button>'
        : '';
      return '<tr>' +
        '<td data-label="Time"><span class="pd-time">' + clockOf(row.time) + '</span><small>' + new Date(row.time).toLocaleDateString() + '</small></td>' +
        '<td data-label="Asset"><b>' + asset.ticker + '/USDT</b></td>' +
        '<td data-label="Side"><span class="pd-side-tag ' + row.side.toLowerCase() + '">' + row.side + '</span></td>' +
        '<td data-label="Entry price">' + money(row.entryPrice) + '</td>' +
        '<td data-label="Exit price">' + (row.exitPrice === null ? '—' : money(row.exitPrice)) + '</td>' +
        '<td data-label="Quantity">' + precise(row.qty) + '</td>' +
        '<td data-label="P/L">' + (pnl === null ? '—' : '<em class="' + tone + '">' + signed(pnl) + '</em>') + '</td>' +
        '<td data-label="Status"><span class="pd-status-tag ' + row.status.toLowerCase() + '">' + row.status + '</span>' + cancel + '</td>' +
        '</tr>';
    }).join('');
  }

  /* ---------- order flow ---------- */
  function describe(order) {
    const summary = engine.compute();
    const position = summary.positions[order.symbol];
    const heldLong = position ? position.longQty : 0;
    const heldShort = position ? position.shortQty : 0;
    const parts = [];
    if (order.side === 'BUY') {
      const covers = Math.min(order.qty, heldShort);
      const opens = order.qty - covers;
      if (covers > 0) parts.push('covers ' + precise(covers) + ' short');
      if (opens > 0) parts.push('opens ' + precise(opens) + ' long');
    } else {
      const closes = Math.min(order.qty, heldLong);
      const opens = order.qty - closes;
      if (closes > 0) parts.push('closes ' + precise(closes) + ' long');
      if (opens > 0) parts.push('opens ' + precise(opens) + ' short');
    }
    return parts.length ? parts.join(' and ') : 'no position change';
  }

  function reviewOrder() {
    const qty = num(desk.qty);
    const price = desk.orderType === 'LIMIT' ? num(desk.limitPrice) : currentPrice(desk.symbol);
    if (!qty || qty <= 0) {
      setStatus('Enter a quantity greater than zero.', true);
      return;
    }
    if (!price) {
      setStatus('Waiting for a live public price for ' + assetOf(desk.symbol).ticker + '.', true);
      return;
    }
    if (desk.orderType === 'LIMIT' && num(desk.limitPrice) <= 0) {
      setStatus('Enter a limit price greater than zero.', true);
      return;
    }
    desk.pending = { symbol: desk.symbol, side: desk.side, qty, price, orderType: desk.orderType };
    renderConfirm();
    setStatus('');
  }

  function renderConfirm() {
    const panel = $('#pd-confirm');
    if (!panel) return;
    if (!desk.pending) {
      panel.hidden = true;
      panel.innerHTML = '';
      return;
    }
    const order = desk.pending;
    const asset = assetOf(order.symbol);
    panel.hidden = false;
    panel.innerHTML =
      '<div class="pd-confirm-head"><b>' + (order.side === 'BUY' ? 'Confirm buy' : 'Confirm sell') + '</b><span>' + asset.ticker + '/USDT</span></div>' +
      '<dl class="pd-confirm-list">' +
      '<div><dt>Order type</dt><dd>' + order.orderType + '</dd></div>' +
      '<div><dt>Quantity</dt><dd>' + precise(order.qty) + '</dd></div>' +
      '<div><dt>' + (order.orderType === 'LIMIT' ? 'Limit price' : 'Live price') + '</dt><dd>' + money(order.price) + '</dd></div>' +
      '<div><dt>Estimated value</dt><dd>' + money(order.qty * order.price) + '</dd></div>' +
      '<div><dt>Effect</dt><dd>' + describe(order) + '</dd></div>' +
      '</dl>' +
      '<div class="pd-confirm-actions">' +
      '<button type="button" class="pd-btn" id="pd-confirm-cancel">Cancel</button>' +
      '<button type="button" class="pd-btn pd-btn-primary" id="pd-confirm-ok">Confirm order</button>' +
      '</div>';
    $('#pd-confirm-cancel').addEventListener('click', () => { desk.pending = null; renderConfirm(); setStatus('Order cancelled.'); });
    $('#pd-confirm-ok').addEventListener('click', confirmOrder);
  }

  function confirmOrder() {
    const order = desk.pending;
    if (!order) return;
    const result = engine.placeOrder({
      symbol: order.symbol,
      side: order.side,
      qty: order.qty,
      orderType: order.orderType,
      limitPrice: order.orderType === 'LIMIT' ? order.price : null,
    });
    desk.pending = null;
    renderConfirm();
    if (!result.ok) {
      setStatus(result.error || 'That order could not be placed.', true);
      return;
    }
    const asset = assetOf(order.symbol);
    const side = order.side === 'BUY' ? 'Bought' : 'Sold';
    const type = order.orderType === 'LIMIT' ? (result.filled ? 'limit order filled' : 'limit order working') : 'filled';
    setStatus(side + ' ' + precise(order.qty) + ' ' + asset.ticker + ' — ' + type + ' at ' + money(order.price) + '.');
    if (window.bpToast) {
      window.bpToast.success('Paper order ' + type, side + ' ' + precise(order.qty) + ' ' + asset.ticker + ' at ' + money(order.price));
    }
    desk.qty = 0.01;
    render();
  }

  function setStatus(message, isError) {
    const node = $('#pd-status');
    if (!node) return;
    node.textContent = message || '';
    node.className = 'pd-status' + (isError ? ' is-error' : '');
  }

  /* ---------- asset selector (shared dropdown component) ---------- */
  function populateAssets() {
    const select = $('#pd-asset');
    if (!select) return;
    select.innerHTML = '';
    for (const asset of ASSETS) {
      select.appendChild(new Option(asset.name + ' (' + asset.ticker + ')', asset.symbol));
    }
    select.value = desk.symbol;
    /* Keep the shared dropdown control in sync with the native selection. */
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function onAssetChange() {
    const select = $('#pd-asset');
    if (!select || !select.value) return;
    desk.symbol = select.value;
    desk.limitPrice = null;
    render();
  }

  /* ---------- wiring ---------- */
  function bind() {
    populateAssets();

    const select = $('#pd-asset');
    if (select) select.addEventListener('change', onAssetChange);

    $$('.pd-side-btn').forEach((button) => {
      button.addEventListener('click', () => {
        desk.side = button.dataset.side;
        desk.pending = null;
        renderConfirm();
        render();
      });
    });

    $$('.pd-type-btn').forEach((button) => {
      button.addEventListener('click', () => {
        desk.orderType = button.dataset.type;
        desk.pending = null;
        renderConfirm();
        render();
      });
    });

    const qty = $('#pd-qty');
    if (qty) {
      qty.addEventListener('input', () => {
        desk.qty = num(qty.value);
        render();
      });
    }

    const amount = $('#pd-amount');
    if (amount) {
      amount.addEventListener('input', () => {
        const price = desk.orderType === 'LIMIT' ? num(desk.limitPrice) : currentPrice(desk.symbol);
        if (!price) return;
        desk.qty = num(amount.value) / price;
        const qtyInput = $('#pd-qty');
        if (qtyInput) qtyInput.value = String(desk.qty);
        render();
      });
    }

    const limit = $('#pd-limit-price');
    if (limit) {
      limit.addEventListener('input', () => {
        desk.limitPrice = num(limit.value);
        render();
      });
    }

    const submit = $('#pd-submit');
    if (submit) submit.addEventListener('click', reviewOrder);

    document.addEventListener('click', (event) => {
      const close = event.target.closest && event.target.closest('[data-close-position]');
      if (close) {
        const symbol = close.getAttribute('data-close-position');
        const result = engine.closePosition(symbol);
        if (result.ok) {
          setStatus('Closed ' + assetOf(symbol).ticker + ' position at ' + money(result.trade.price) + '.');
          render();
        } else {
          setStatus(result.error, true);
        }
        return;
      }
      const cancel = event.target.closest && event.target.closest('[data-cancel-order]');
      if (cancel) {
        const result = engine.cancelOrder(cancel.getAttribute('data-cancel-order'));
        setStatus(result.ok ? 'Working order cancelled.' : result.error, !result.ok);
        render();
      }
    });

    const filters = {
      '#pd-filter-symbol': 'symbol',
      '#pd-filter-side': 'side',
      '#pd-filter-status': 'status',
    };
    for (const selector of Object.keys(filters)) {
      const node = $(selector);
      if (!node) continue;
      node.addEventListener('change', () => {
        desk.filter[filters[selector]] = node.value;
        renderHistory();
      });
    }
    const sort = $('#pd-sort');
    if (sort) {
      sort.addEventListener('change', () => { desk.sort = sort.value; renderHistory(); });
    }

    const reset = $('#pd-reset');
    if (reset) {
      reset.addEventListener('click', () => {
        if (reset.dataset.armed === 'true') {
          engine.reset();
          reset.dataset.armed = 'false';
          reset.textContent = 'Reset simulation';
          setStatus('Simulation reset. All paper trades were cleared.');
          render();
        } else {
          reset.dataset.armed = 'true';
          reset.textContent = 'Confirm reset';
          setTimeout(() => {
            if (reset.dataset.armed === 'true') {
              reset.dataset.armed = 'false';
              reset.textContent = 'Reset simulation';
            }
          }, 4000);
        }
      });
    }

    engine.onChange(() => { render(); });
  }

  function fillFilterOptions() {
    const symbolFilter = $('#pd-filter-symbol');
    if (symbolFilter && !symbolFilter.options.length) {
      symbolFilter.appendChild(new Option('All assets', 'ALL'));
      for (const asset of ASSETS) symbolFilter.appendChild(new Option(asset.ticker + ' / ' + asset.name, asset.symbol));
    }
  }

  function init() {
    if (!engine || !ASSETS.length) return;
    engine.attach({ ticks: {}, paperTrades: [] });
    fillFilterOptions();
    bind();
    setFeedStatus('CONNECTING');
    loadSnapshot();
    connectStream();
    setInterval(loadSnapshot, 60000);
    setInterval(renderHeader, 1000);
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
