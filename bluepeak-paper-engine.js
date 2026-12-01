/* BluePeak — shared paper-trading engine.
 *
 * One ledger, one set of rules, one persistence key. The Paper Trading desk
 * workspace (/app/paper-desk) and the Paper Trade command page in the terminal
 * both read and write this engine, so a trade placed on either surface shows
 * up in the other one immediately and survives a reload.
 *
 * Ledger records live in state.paperTrades and are persisted in sessionStorage
 * under "bp-paper-trades" (the key the desk already used), so sessions that
 * were trading before the workspace existed keep their history. Older records
 * carry no orderType/status fields and are treated as filled market orders.
 *
 * Record shape:
 *   { id, symbol, side: 'BUY'|'SELL', qty, price, time,
 *     orderType: 'MARKET'|'LIMIT', status: 'FILLED'|'WORKING'|'CANCELLED',
 *     limitPrice?, note? }
 *
 * Positions use average-cost netting in both directions:
 *   BUY  first covers open shorts, then opens/adds a long.
 *   SELL first covers open longs, then opens/adds a short.
 *
 * Money model — fully simulated, no real funds and no exchange orders:
 *   cash     = start balance - buy notionals + sell notionals
 *   balance  = cash - open short liability (free virtual USDT)
 *   equity   = balance + open long market value
 * Net P/L is equity minus the start balance and always splits into the
 * realized part (closed round trips) and the unrealized part (open exposure).
 * Opening a short needs 1:1 collateral from the virtual balance; no leverage
 * is simulated.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'bp-paper-trades';
  const START_BALANCE = 100000; /* virtual USDT */
  const MAX_QTY = 1e9;

  const state = { ticks: {}, paperTrades: [] };
  const listeners = new Set();

  /* ---------- helpers ---------- */
  const num = (value, fallback = 0) => (Number.isFinite(+value) ? +value : fallback);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function storage() {
    try { return global.sessionStorage; } catch (e) { return null; }
  }

  function readStored() {
    const s = storage();
    if (!s) return [];
    try {
      const parsed = JSON.parse(s.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function writeStored(trades) {
    const s = storage();
    if (!s) return;
    try { s.setItem(STORAGE_KEY, JSON.stringify(trades)); } catch (e) {}
  }

  function assets() {
    return global.BluePeakAssets || [];
  }

  function assetMeta(symbol) {
    return assets().find((a) => a.symbol === symbol) || { symbol, name: symbol, ticker: symbol };
  }

  function markPrice(symbol) {
    const tick = state.ticks[symbol];
    const price = num(tick && tick.lastPrice, 0);
    return price > 0 ? price : null;
  }

  function normalise(trade) {
    if (!trade || !trade.symbol) return null;
    const qty = num(trade.qty, 0);
    if (qty <= 0) return null;
    trade.id = trade.id || uid();
    trade.side = trade.side === 'SELL' ? 'SELL' : 'BUY';
    trade.qty = qty;
    trade.price = num(trade.price, 0);
    trade.time = num(trade.time, Date.now());
    trade.orderType = trade.orderType === 'LIMIT' ? 'LIMIT' : 'MARKET';
    trade.status = trade.status || 'FILLED';
    if (trade.status === 'WORKING' && trade.limitPrice === undefined) trade.limitPrice = trade.price;
    return trade;
  }

  function ledger() {
    if (!Array.isArray(state.paperTrades)) state.paperTrades = [];
    return state.paperTrades;
  }

  function persist() {
    writeStored(ledger());
    listeners.forEach((fn) => { try { fn(); } catch (e) {} });
    try { global.document.dispatchEvent(new CustomEvent('bp:paper-change')); } catch (e) {}
  }

  function onChange(fn) {
    if (typeof fn === 'function') listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /* ---------- core computation ---------- */
  function compute() {
    const trades = ledger();
    const positions = {};
    let realized = 0;
    let cash = START_BALANCE;

    for (const trade of trades) {
      if (!trade || trade.status !== 'FILLED') continue;
      cash += (trade.side === 'SELL' ? 1 : -1) * trade.qty * trade.price;

      const position = positions[trade.symbol] ||
        (positions[trade.symbol] = {
          symbol: trade.symbol,
          longQty: 0, longCost: 0, longAvg: 0, longUnrealized: 0, longValue: 0,
          shortQty: 0, shortCost: 0, shortAvg: 0, shortUnrealized: 0, shortValue: 0,
          realized: 0, unrealized: 0,
          qty: 0, cost: 0, mark: null, status: 'CLOSED', side: 'FLAT',
          firstTradeTime: trade.time, lastTradeTime: trade.time,
        });
      position.lastTradeTime = Math.max(position.lastTradeTime || 0, trade.time || 0);
      let remaining = trade.qty;

      if (trade.side === 'BUY') {
        if (position.shortQty > 0 && remaining > 0) {
          const avg = position.shortCost / position.shortQty;
          const take = Math.min(remaining, position.shortQty);
          const pnl = (avg - trade.price) * take;
          position.realized += pnl;
          realized += pnl;
          position.shortQty -= take;
          position.shortCost -= avg * take;
          remaining -= take;
        }
        if (remaining > 0) {
          position.longQty += remaining;
          position.longCost += remaining * trade.price;
        }
      } else {
        if (position.longQty > 0 && remaining > 0) {
          const avg = position.longCost / position.longQty;
          const take = Math.min(remaining, position.longQty);
          const pnl = (trade.price - avg) * take;
          position.realized += pnl;
          realized += pnl;
          position.longQty -= take;
          position.longCost -= avg * take;
          remaining -= take;
        }
        if (remaining > 0) {
          position.shortQty += remaining;
          position.shortCost += remaining * trade.price;
        }
      }
    }

    let longValue = 0;
    let shortValue = 0;
    for (const symbol of Object.keys(positions)) {
      const position = positions[symbol];
      const mark = markPrice(symbol);
      position.mark = mark;
      position.longAvg = position.longQty > 0 ? position.longCost / position.longQty : 0;
      position.shortAvg = position.shortQty > 0 ? position.shortCost / position.shortQty : 0;
      position.longUnrealized = position.longQty > 0
        ? (mark === null ? 0 : (mark - position.longAvg) * position.longQty) : 0;
      position.shortUnrealized = position.shortQty > 0
        ? (mark === null ? 0 : (position.shortAvg - mark) * position.shortQty) : 0;
      position.unrealized = position.longUnrealized + position.shortUnrealized;
      position.longValue = position.longQty > 0 ? position.longQty * (mark === null ? position.longAvg : mark) : 0;
      position.shortValue = position.shortQty > 0 ? position.shortQty * (mark === null ? position.shortAvg : mark) : 0;
      longValue += position.longValue;
      shortValue += position.shortValue;
      position.qty = position.longQty - position.shortQty;
      position.cost = position.longQty > 0 ? position.longCost : position.shortCost;
      position.side = position.longQty > 0 ? 'LONG' : position.shortQty > 0 ? 'SHORT' : 'FLAT';
      position.status = position.side === 'FLAT' ? 'CLOSED' : 'OPEN';
    }

    const balance = cash - shortValue;
    const equity = balance + longValue;
    return {
      positions,
      realized,
      unrealized: equity - START_BALANCE - realized,
      cash,
      balance,
      equity,
      netPnl: equity - START_BALANCE,
      longValue,
      shortValue,
      startBalance: START_BALANCE,
    };
  }

  /* Round-trip history derived from the same netting walk. Closed rows carry
   * entry and exit price; still-open exposure is reported as an OPEN row and
   * resting limit orders as a WORKING row. */
  function history() {
    const trades = ledger();
    const rows = [];
    const books = {};
    let index = 0;

    for (const trade of trades) {
      if (!trade) continue;
      if (trade.status === 'WORKING') {
        rows.push({
          id: trade.id,
          symbol: trade.symbol,
          side: trade.side === 'BUY' ? 'LONG' : 'SHORT',
          qty: trade.qty,
          entryPrice: num(trade.limitPrice, trade.price),
          exitPrice: null,
          pnl: null,
          time: trade.time,
          status: 'WORKING',
          orderType: trade.orderType,
          note: trade.note || '',
        });
        continue;
      }
      if (trade.status !== 'FILLED') continue;

      const book = books[trade.symbol] ||
        (books[trade.symbol] = { longQty: 0, longCost: 0, shortQty: 0, shortCost: 0 });
      let remaining = trade.qty;

      if (trade.side === 'BUY') {
        if (book.shortQty > 0 && remaining > 0) {
          const avg = book.shortCost / book.shortQty;
          const take = Math.min(remaining, book.shortQty);
          rows.push({
            id: trade.id + '-' + (index++),
            symbol: trade.symbol,
            side: 'SHORT',
            qty: take,
            entryPrice: avg,
            exitPrice: trade.price,
            pnl: (avg - trade.price) * take,
            time: trade.time,
            status: 'CLOSED',
            orderType: trade.orderType,
          });
          book.shortQty -= take;
          book.shortCost -= avg * take;
          remaining -= take;
        }
        if (remaining > 0) {
          book.longQty += remaining;
          book.longCost += remaining * trade.price;
        }
      } else {
        if (book.longQty > 0 && remaining > 0) {
          const avg = book.longCost / book.longQty;
          const take = Math.min(remaining, book.longQty);
          rows.push({
            id: trade.id + '-' + (index++),
            symbol: trade.symbol,
            side: 'LONG',
            qty: take,
            entryPrice: avg,
            exitPrice: trade.price,
            pnl: (trade.price - avg) * take,
            time: trade.time,
            status: 'CLOSED',
            orderType: trade.orderType,
          });
          book.longQty -= take;
          book.longCost -= avg * take;
          remaining -= take;
        }
        if (remaining > 0) {
          book.shortQty += remaining;
          book.shortCost += remaining * trade.price;
        }
      }
    }

    const summary = compute();
    for (const symbol of Object.keys(summary.positions)) {
      const position = summary.positions[symbol];
      if (position.longQty > 0) {
        rows.push({
          id: 'open-long-' + symbol,
          symbol,
          side: 'LONG',
          qty: position.longQty,
          entryPrice: position.longAvg,
          exitPrice: null,
          pnl: position.longUnrealized,
          time: position.firstTradeTime,
          status: 'OPEN',
          orderType: 'MARKET',
          unrealized: true,
        });
      }
      if (position.shortQty > 0) {
        rows.push({
          id: 'open-short-' + symbol,
          symbol,
          side: 'SHORT',
          qty: position.shortQty,
          entryPrice: position.shortAvg,
          exitPrice: null,
          pnl: position.shortUnrealized,
          time: position.firstTradeTime,
          status: 'OPEN',
          orderType: 'MARKET',
          unrealized: true,
        });
      }
    }

    rows.sort((a, b) => (b.time || 0) - (a.time || 0));
    return rows;
  }

  /* ---------- order placement ---------- */
  function validate(options) {
    const symbol = options.symbol;
    if (!symbol) return { ok: false, error: 'Choose an asset first.' };
    if (!assetMeta(symbol).symbol) return { ok: false, error: 'That asset is not supported.' };
    const quantity = num(options.qty, 0);
    if (!Number.isFinite(quantity) || quantity <= 0) return { ok: false, error: 'Enter a quantity greater than zero.' };
    if (quantity > MAX_QTY) return { ok: false, error: 'That quantity is out of range.' };
    const orderType = options.orderType === 'LIMIT' ? 'LIMIT' : 'MARKET';
    const price = markPrice(symbol);
    if (price === null) return { ok: false, error: 'Waiting for a live public price for ' + assetMeta(symbol).ticker + '.' };
    let limit = num(options.limitPrice, 0);
    if (orderType === 'LIMIT') {
      if (limit <= 0) return { ok: false, error: 'Enter a limit price greater than zero.' };
    } else {
      limit = price;
    }
    return { ok: true, price, limit, quantity, orderType };
  }

  /* Place an order. MARKET fills immediately at the live public price. LIMIT
   * stays WORKING until the live price crosses the limit. */
  function placeOrder(options = {}) {
    const side = options.side === 'SELL' ? 'SELL' : 'BUY';
    const check = validate(options);
    if (!check.ok) return check;

    const symbol = options.symbol;
    const summary = compute();
    const position = summary.positions[symbol];
    const heldLong = position ? position.longQty : 0;
    const heldShort = position ? position.shortQty : 0;

    /* Collateral guard: opening exposure must be covered by the free virtual
     * balance. No leverage is simulated. */
    if (side === 'BUY') {
      const opensLong = check.quantity - Math.min(check.quantity, heldShort);
      if (opensLong > 0 && opensLong * check.limit > summary.balance) {
        return { ok: false, error: 'Not enough virtual balance for that order.' };
      }
    } else {
      const opensShort = check.quantity - Math.min(check.quantity, heldLong);
      if (opensShort > 0 && opensShort * check.limit > summary.balance) {
        return { ok: false, error: 'Not enough virtual balance to open that short.' };
      }
    }

    const trade = {
      id: uid(),
      symbol,
      side,
      qty: check.quantity,
      price: check.limit,
      time: Date.now(),
      orderType: check.orderType,
      status: 'WORKING',
      limitPrice: check.limit,
      note: options.note || '',
    };

    if (check.orderType === 'MARKET') {
      trade.status = 'FILLED';
    } else {
      const marketable = side === 'BUY' ? check.price <= check.limit : check.price >= check.limit;
      if (marketable) trade.status = 'FILLED';
    }

    ledger().push(trade);
    persist();
    return { ok: true, trade, filled: trade.status === 'FILLED' };
  }

  /* Close an open position at the live public price. */
  function closePosition(symbol) {
    const summary = compute();
    const position = summary.positions[symbol];
    if (!position || position.status !== 'OPEN') {
      return { ok: false, error: 'No open position for that asset.' };
    }
    const price = markPrice(symbol);
    if (price === null) return { ok: false, error: 'Waiting for a live public price.' };
    const qty = position.longQty > 0 ? position.longQty : position.shortQty;
    const trade = {
      id: uid(),
      symbol,
      side: position.longQty > 0 ? 'SELL' : 'BUY',
      qty,
      price,
      time: Date.now(),
      orderType: 'MARKET',
      status: 'FILLED',
      limitPrice: price,
      note: 'Position close',
    };
    ledger().push(trade);
    persist();
    return { ok: true, trade };
  }

  function cancelOrder(id) {
    const trade = ledger().find((t) => t && t.id === id && t.status === 'WORKING');
    if (!trade) return { ok: false, error: 'That order is no longer working.' };
    trade.status = 'CANCELLED';
    persist();
    return { ok: true, trade };
  }

  /* Fill working limit orders whose limit the live price has crossed. Called on
   * every live tick so resting orders behave like a real order book. */
  function checkWorkingOrders() {
    let changed = false;
    for (const trade of ledger()) {
      if (!trade || trade.status !== 'WORKING') continue;
      const price = markPrice(trade.symbol);
      if (price === null) continue;
      const crossed = trade.side === 'BUY' ? price <= trade.price : price >= trade.price;
      if (!crossed) continue;
      trade.status = 'FILLED';
      trade.filledAt = Date.now();
      changed = true;
    }
    if (changed) persist();
    return changed;
  }

  function reset() {
    state.paperTrades = [];
    persist();
    return true;
  }

  /* ---------- legacy-compatible view ---------- */
  /* The Paper Trade command page renders a per-symbol ledger. Keep the shape
   * it has always used so that page keeps working unchanged. */
  function legacyLedger() {
    const summary = compute();
    return Object.keys(summary.positions).map((symbol) => {
      const position = summary.positions[symbol];
      return {
        symbol,
        qty: position.longQty > 0 ? position.longQty : -position.shortQty,
        cost: position.cost,
        avg: position.longQty > 0 ? position.longAvg : position.shortAvg,
        realized: position.realized,
        side: position.side,
        open: position.status === 'OPEN',
        mark: position.mark,
        unrealized: position.unrealized,
      };
    });
  }

  const api = {
    STORAGE_KEY,
    START_BALANCE,
    attach(hostState) {
      if (hostState) {
        const trades = Array.isArray(hostState.paperTrades) && hostState.paperTrades.length
          ? hostState.paperTrades
          : readStored();
        hostState.paperTrades = trades.map(normalise).filter(Boolean);
        state.paperTrades = hostState.paperTrades;
        state.ticks = hostState.ticks || state.ticks;
        hostState.ticks = state.ticks;
      } else {
        state.paperTrades = readStored().map(normalise).filter(Boolean);
      }
      return api;
    },
    state,
    compute,
    history,
    legacyLedger,
    placeOrder,
    closePosition,
    cancelOrder,
    checkWorkingOrders,
    reset,
    markPrice,
    assetMeta,
    setTick(symbol, tick) {
      state.ticks[symbol] = { ...(state.ticks[symbol] || {}), ...tick };
    },
    ledger,
    persist,
    onChange,
  };

  global.BluePeakPaper = api;
})(window);
