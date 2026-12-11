/* BluePeak Terminal — signal journal analytics.
 *
 * Original implementation. The *metric set* (average R, profit factor, max drawdown, equity
 * curve, forward-only journal) was studied from open-screener (AGPL-3.0) and freqtrade
 * (GPL-3.0); both are copied from in no way — the maths below is written from first
 * principles and the standard definitions.
 *
 * Definitions used (stated explicitly so the numbers can be audited):
 *   R multiple   = (exit - entry) / |entry - stop|, signed by direction. A win of 1R means
 *                  the trade made as much as it risked.
 *   Win rate     = wins / decided trades (open and expired rows are excluded).
 *   Profit factor= gross profit / gross loss, in R. 1.0 is break-even, 2.0 is strong.
 *   Expectancy   = mean R per decided trade.
 *   Max drawdown = largest peak-to-trough fall of the cumulative-R equity curve.
 *   Equity curve = cumulative R after each decided trade, in close order.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BPJournal = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DECIDED = new Set(['WIN', 'LOSS', 'BE']);

  /* R for a single row. Prefers the recorded realised P&L; falls back to levels. */
  function rMultiple(row) {
    if (!row) return null;
    const entry = Number(row.entry);
    const stop = Number(row.stop);
    if (!Number.isFinite(entry) || !Number.isFinite(stop) || entry === stop) return null;
    const risk = Math.abs(entry - stop);
    const long = String(row.side || 'LONG').toUpperCase() !== 'SHORT';
    let exitPrice = Number(row.resolvedPrice);
    if (!Number.isFinite(exitPrice)) {
      if (Number.isFinite(Number(row.realizedPnlPct))) {
        /* no exit price recorded but a percentage is: convert back through the entry */
        const pct = Number(row.realizedPnlPct) / 100;
        exitPrice = long ? entry * (1 + pct) : entry * (1 - pct);
      } else return null;
    }
    const move = long ? exitPrice - entry : entry - exitPrice;
    return move / risk;
  }

  function round(value, digits) {
    if (!Number.isFinite(value)) return null;
    const factor = 10 ** (digits == null ? 2 : digits);
    return Math.round(value * factor) / factor;
  }

  /* Ordered decided trades, oldest first. Open/EXPIRED rows never contribute to statistics —
   * that is the whole point of the ledger: only what price actually settled counts. */
  function decidedRows(rows) {
    return (Array.isArray(rows) ? rows : [])
      .filter(row => row && DECIDED.has(String(row.status)))
      .slice()
      .sort((a, b) => {
        const ta = Number(a.resolvedAt) || Number(a.time) || 0;
        const tb = Number(b.resolvedAt) || Number(b.time) || 0;
        return ta - tb;
      });
  }

  /* Aggregate metrics over a set of rows. */
  function metrics(rows) {
    const decided = decidedRows(rows);
    const rValues = [];
    let wins = 0, losses = 0, breakeven = 0, grossProfit = 0, grossLoss = 0;

    for (const row of decided) {
      const r = rMultiple(row);
      if (r == null) continue;
      rValues.push(r);
      if (r > 0) { wins += 1; grossProfit += r; }
      else if (r < 0) { losses += 1; grossLoss += Math.abs(r); }
      else breakeven += 1;
    }

    /* equity curve + drawdown (in R) */
    let cumulative = 0, peak = 0, maxDrawdown = 0;
    const equity = [];
    for (let i = 0; i < rValues.length; i++) {
      const r = rValues[i];
      cumulative += r;
      peak = Math.max(peak, cumulative);
      maxDrawdown = Math.max(maxDrawdown, peak - cumulative);
      equity.push({ index: i + 1, r: round(r, 4), cumulativeR: round(cumulative, 4) });
    }

    const count = rValues.length;
    const total = Array.isArray(rows) ? rows.length : 0;
    const open = (Array.isArray(rows) ? rows : []).filter(row => row && row.status === 'OPEN').length;
    const expired = (Array.isArray(rows) ? rows : []).filter(row => row && row.status === 'EXPIRED').length;

    /* current streak, signed: +3 means three wins in a row */
    let streak = 0;
    for (let i = rValues.length - 1; i >= 0; i--) {
      const r = rValues[i];
      if (r > 0) { if (streak >= 0) streak += 1; else break; }
      else if (r < 0) { if (streak <= 0) streak -= 1; else break; }
      else break;
    }

    const meanR = count ? rValues.reduce((sum, r) => sum + r, 0) / count : null;
    const variance = count > 1 ? rValues.reduce((sum, r) => sum + (r - meanR) ** 2, 0) / (count - 1) : null;

    return {
      total, open, expired,
      decided: count,
      wins, losses, breakeven,
      winRate: count ? round((wins / count) * 100, 1) : null,
      averageR: count ? round(meanR, 3) : null,
      expectancyR: count ? round(meanR, 3) : null,
      profitFactor: grossLoss > 0 ? round(grossProfit / grossLoss, 2) : (grossProfit > 0 ? Infinity : null),
      grossProfitR: round(grossProfit, 3),
      grossLossR: round(grossLoss, 3),
      maxDrawdownR: round(maxDrawdown, 3),
      totalR: round(cumulative, 3),
      bestR: count ? round(Math.max(...rValues), 3) : null,
      worstR: count ? round(Math.min(...rValues), 3) : null,
      streak,
      /* Sharpe-like ratio of mean to standard deviation; null below 3 samples (too noisy) */
      sharpe: count > 2 && variance > 0 ? round(meanR / Math.sqrt(variance), 2) : null,
      equity,
    };
  }

  /* Per-strategy and per-timeframe breakdowns, sorted by total R so the useful ones lead. */
  function breakdown(rows, key) {
    const field = key || 'strategy';
    const groups = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const name = row && row[field] != null ? String(row[field]) : 'unknown';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(row);
    }
    return [...groups.entries()]
      .map(([name, group]) => {
        const m = metrics(group);
        return {
          name,
          total: m.total, decided: m.decided, open: m.open,
          winRate: m.winRate, averageR: m.averageR, profitFactor: m.profitFactor,
          totalR: m.totalR, maxDrawdownR: m.maxDrawdownR,
        };
      })
      .sort((a, b) => (b.totalR || 0) - (a.totalR || 0));
  }

  /* ---------------------------------------------------------------- forward journal
   *
   * The point of a forward journal is that a setup is recorded *when it is first seen* and
   * never edited afterwards. These helpers create those append-only entries and measure
   * what price actually did, so the record cannot be improved in hindsight.
   */

  /* Build an immutable first-seen entry. Returns null if the signal is unusable. */
  function forwardEntry(signal, context) {
    if (!signal) return null;
    const entry = Number(signal.entry);
    const stop = Number(signal.stop);
    const time = Number(signal.time);
    if (!Number.isFinite(entry) || !Number.isFinite(stop) || !Number.isFinite(time)) return null;
    const ctx = context || {};
    const key = [signal.symbol || ctx.symbol, signal.strategy, signal.timeframe, time].join('|');
    return {
      key,
      symbol: signal.symbol || ctx.symbol || null,
      strategy: String(signal.strategy || 'unknown'),
      timeframe: String(signal.timeframe || '1h'),
      side: String(signal.side || 'LONG').toUpperCase(),
      signalTime: time,
      entry, stop,
      takeProfit1: Number.isFinite(Number(signal.takeProfit1)) ? Number(signal.takeProfit1) : null,
      takeProfit2: Number.isFinite(Number(signal.takeProfit2)) ? Number(signal.takeProfit2) : null,
      seenAt: Number(ctx.now) || Date.now(),
      /* the bar the setup was built on — proof it was not a repaint */
      barTime: Number.isFinite(Number(signal.barTime)) ? Number(signal.barTime) : null,
      priceAtFirstSeen: Number.isFinite(Number(ctx.price)) ? Number(ctx.price) : null,
      rank: Number.isFinite(Number(ctx.rank)) ? Number(ctx.rank) : null,
      regime: ctx.regime || null,
      liquidity: Number.isFinite(Number(ctx.liquidity)) ? Number(ctx.liquidity) : null,
      /* append-only: these are filled exactly once, later */
      outcome: null,
      exitTime: null,
      exitPrice: null,
      rMultiple: null,
      mfeR: null,
      maeR: null,
      resolved: false,
    };
  }

  /* Merge new signals into an existing append-only journal. Existing keys are never
   * modified — that is the anti-hindsight guarantee. */
  function appendForward(existing, signals, context) {
    const journal = Array.isArray(existing) ? existing.slice() : [];
    const seen = new Set(journal.map(entry => entry && entry.key));
    let added = 0;
    for (const signal of signals || []) {
      const entry = forwardEntry(signal, Object.assign({}, context, { symbol: signal && signal.symbol }));
      if (!entry || seen.has(entry.key)) continue;
      journal.push(entry);
      seen.add(entry.key);
      added += 1;
    }
    return { journal, added };
  }

  /* Settle one open journal entry against the candles that followed it. Same-candle
   * stop/target ambiguity resolves to the stop — the conservative choice.
   * Never mutates the input entry; returns a copy (or the entry unchanged if still open). */
  function settleForward(entry, candles) {
    if (!entry || entry.resolved) return entry;
    const data = (Array.isArray(candles) ? candles : []).filter(c => Number(c.time) > entry.signalTime);
    if (!data.length) return entry;
    const long = entry.side !== 'SHORT';
    const risk = Math.abs(entry.entry - entry.stop);
    if (!risk) return entry;
    const target = entry.takeProfit1;

    let mfe = 0, mae = 0;
    for (const candle of data) {
      const favorable = long ? candle.high - entry.entry : entry.entry - candle.low;
      const adverse = long ? entry.entry - candle.low : candle.high - entry.entry;
      mfe = Math.max(mfe, favorable / risk);
      mae = Math.max(mae, adverse / risk);

      const hitStop = long ? candle.low <= entry.stop : candle.high >= entry.stop;
      const hitTarget = target != null && (long ? candle.high >= target : candle.low <= target);
      if (hitStop || hitTarget) {
        const exit = hitStop ? entry.stop : target;
        const move = long ? exit - entry.entry : entry.entry - exit;
        return Object.assign({}, entry, {
          resolved: true,
          outcome: hitStop ? 'LOSS' : 'WIN',
          exitTime: Number(candle.time),
          exitPrice: exit,
          rMultiple: round(move / risk, 3),
          mfeR: round(mfe, 3),
          maeR: round(mae, 3),
          exitReason: hitStop ? 'stop' : 'target',
        });
      }
    }
    /* still running: record how far it has travelled, but do not resolve it */
    return Object.assign({}, entry, { mfeR: round(mfe, 3), maeR: round(mae, 3), lastChecked: Number(data[data.length - 1].time) });
  }

  /* Settle every entry for one symbol. Returns { journal, resolved } with a count of what
   * changed, so callers can persist only when something actually moved. */
  function settleJournal(journal, symbol, candles) {
    let resolved = 0;
    const next = (Array.isArray(journal) ? journal : []).map(entry => {
      if (!entry || entry.resolved || entry.symbol !== symbol) return entry;
      const settled = settleForward(entry, candles);
      if (settled !== entry && settled.resolved) resolved += 1;
      return settled;
    });
    return { journal: next, resolved };
  }

  /* Convert resolved journal entries into ledger-shaped rows for metrics(). */
  function journalAsRows(journal) {
    return (Array.isArray(journal) ? journal : []).map(entry => ({
      symbol: entry.symbol,
      strategy: entry.strategy,
      timeframe: entry.timeframe,
      side: entry.side,
      time: entry.signalTime,
      entry: entry.entry,
      stop: entry.stop,
      takeProfit1: entry.takeProfit1,
      status: entry.resolved ? (entry.outcome === 'WIN' ? 'WIN' : 'LOSS') : 'OPEN',
      resolvedAt: entry.exitTime,
      resolvedPrice: entry.exitPrice,
      realizedPnlPct: entry.exitPrice != null
        ? ((entry.side === 'SHORT' ? entry.entry - entry.exitPrice : entry.exitPrice - entry.entry) / entry.entry) * 100
        : null,
    }));
  }

  return {
    rMultiple, metrics, breakdown, decidedRows,
    forwardEntry, appendForward, settleForward, settleJournal, journalAsRows,
  };
});
