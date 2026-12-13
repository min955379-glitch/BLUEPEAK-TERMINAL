/* Tests for the Phase-C data layer, derivatives engine, journal and chart maths.
 *
 * These modules are UMD and run unchanged in Node, which is what makes the browser
 * behaviour testable without a DOM. Run with: node test-data-layer.js
 */
const assert = require('node:assert/strict');
const BPData = require('./data-layer.js');
const BPDerivatives = require('./derivatives.js');
const BPJournal = require('./journal.js');
const BPChart = require('./bluepeak-chart.js');

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`  ok ${name}`);
}

/* ------------------------------------------------------------------ data layer */

check('provenance labels are ranked', () => {
  const p = BPData.PROVENANCE;
  for (const key of ['live', 'delayed', 'cached', 'stale', 'demo']) {
    assert.equal(typeof p[key].label, 'string', `${key} has a label`);
  }
  const live = BPData.stamp('live', 'live', { source: 'test' });
  assert.equal(live.provenance, 'live');
  assert.ok(live.label && live.label.length);
  assert.ok(live.detail && live.detail.length);
});

check('classifyAge buckets by wall clock', () => {
  assert.equal(BPData.classifyAge(0, 1000, 5000), 'live');
  assert.equal(BPData.classifyAge(600, 1000, 5000), 'delayed');
  assert.equal(BPData.classifyAge(4000, 1000, 5000), 'cached');
  assert.equal(BPData.classifyAge(60_000, 1000, 5000), 'stale');
  assert.equal(BPData.classifyAge(NaN, 1000, 5000), 'stale');
});

check('stamp never reports a future fetch as fresher than it is', () => {
  const stale = BPData.stamp('x', 'stale', { asOf: Date.now() - 60_000 });
  assert.equal(stale.provenance, 'stale');
  assert.equal(stale.label, 'STALE');
  const unknown = BPData.stamp('x', 'nonsense');
  assert.equal(unknown.label, BPData.PROVENANCE.delayed.label, 'unknown provenance falls back to delayed');
});

check('latestCompletedBar ignores the forming candle', () => {
  const now = Date.UTC(2026, 0, 1, 12, 30);
  assert.equal(BPData.latestCompletedBar('1h', now), Date.UTC(2026, 0, 1, 11, 0), 'the 12:00 candle is still forming');
  assert.equal(BPData.latestCompletedBar('1h', Date.UTC(2026, 0, 1, 12, 0)), Date.UTC(2026, 0, 1, 11, 0));
  assert.equal(BPData.latestCompletedBar('1d', now), Date.UTC(2025, 11, 31));
});

check('candleFreshness flags a series that stopped updating', () => {
  const now = Date.UTC(2026, 0, 1, 15, 5);
  const live = [{ time: Date.UTC(2026, 0, 1, 14, 0) }, { time: Date.UTC(2026, 0, 1, 15, 0), close: 2 }];
  const fresh = BPData.candleFreshness(live, '1h', now);
  assert.equal(fresh.fresh, true);
  assert.equal(fresh.missingBars, 0);

  const stale = BPData.candleFreshness([{ time: Date.UTC(2026, 0, 1, 8, 0) }], '1h', now);
  assert.equal(stale.fresh, false);
  assert.ok(stale.missingBars >= 6, `reports ${stale.missingBars} missing bars`);

  const empty = BPData.candleFreshness([], '1h', now);
  assert.equal(empty.fresh, false);
  assert.equal(empty.lastTime, null);
});

check('fallback chain falls through a failing provider', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    if (url === 'a') throw new Error('a down');
    return { ok: true, json: async () => ({ v: 7 }) };
  };
  const chain = BPData.createChain('test', [
    { id: 'a', label: 'A', url: () => 'a', parse: r => r },
    { id: 'b', label: 'B', url: () => 'b', parse: r => r },
  ]);
  const outcome = await chain.run({ fetchImpl });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.provider, 'b');
  assert.deepEqual(outcome.value, { v: 7 });
  assert.deepEqual(calls, ['a', 'b'], 'tried in order and stopped on success');
  const stats = chain.stats();
  assert.equal(stats.a.fail, 1);
  assert.equal(stats.b.ok, 1);
  assert.ok(Array.isArray(outcome.attempts));
});

/* ------------------------------------------------------------------ derivatives */

check('funding rate is parsed and annualised', () => {
  const engine = BPDerivatives.create({
    symbol: () => 'BTCUSDT',
    fetchImpl: async url => ({
      ok: true,
      json: async () => (/premiumIndex/.test(url)
        ? { symbol: 'BTCUSDT', lastFundingRate: '0.00012', markPrice: '104250.5', indexPrice: '104240.1', nextFundingTime: '1796900000000' }
        : {}),
    }),
  });
  return engine.funding('BTCUSDT').then(result => {
    assert.ok(result, 'funding result returned');
    assert.equal(result.value.ratePct.toFixed(4), '0.0120');
    assert.equal(result.value.markPrice, 104250.5);
    assert.ok(result.value.annualisedPct > 0);
    assert.equal(result.provenance, 'live');
  });
});

check('open interest parser normalises its payload', () => {
  const oi = BPDerivatives.parseOpenInterest([
    { timestamp: 1, sumOpenInterest: '100', sumOpenInterestValue: '1000' },
    { timestamp: 2, sumOpenInterest: '110', sumOpenInterestValue: '1100' },
  ]);
  assert.equal(oi.series.length, 2);
  assert.equal(oi.current, 110);
  assert.equal(oi.changePct, 10);
});

check('long/short ratio parser keeps both sides', () => {
  const ratio = BPDerivatives.parseRatio([
    { timestamp: 1, longAccount: '0.6', shortAccount: '0.4', longShortRatio: '1.5' },
  ]);
  assert.equal(ratio.currentLong, 0.6);
  assert.equal(ratio.currentShort, 0.4);
  assert.equal(ratio.current, 1.5);
});

check('taker flow parser reports the buy/sell delta', () => {
  const taker = BPDerivatives.parseTaker([
    { timestamp: 1, buyVol: '120', sellVol: '80', buySellRatio: '1.5' },
  ]);
  assert.equal(taker.buy, 120);
  assert.equal(taker.sell, 80);
  assert.equal(taker.delta, 40);
  assert.ok(taker.deltaPct > 0);
});

check('liquidation parser splits longs and shorts by notional', () => {
  const parsed = BPDerivatives.parseLiquidations([
    { time: 1, side: 'SELL', price: '100', qty: '2', avgPrice: '100' },
    { time: 2, side: 'BUY', price: '90', qty: '1', avgPrice: '90' },
  ]);
  assert.equal(parsed.trades.length, 2);
  assert.equal(parsed.longs, 200, 'a SELL force order closes a long');
  assert.equal(parsed.shorts, 90);
  assert.equal(parsed.total, 290);
  assert.equal(parsed.trades[0].time, 2, 'newest first');
});

check('an unreachable feed returns null instead of throwing', () => {
  const engine = BPDerivatives.create({
    symbol: () => 'BTCUSDT',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  return engine.snapshot('BTCUSDT').then(snapshot => {
    assert.ok(snapshot);
    assert.equal(snapshot.funding, null);
    assert.ok(snapshot.errors && snapshot.errors.funding, 'the failure reason is retained');
  });
});

/* ------------------------------------------------------------------ journal */

const settled = [
  { status: 'WIN', side: 'LONG', entry: 100, stop: 95, resolvedPrice: 110, resolvedAt: 1, strategy: 'pump' },
  { status: 'LOSS', side: 'LONG', entry: 100, stop: 95, resolvedPrice: 95, resolvedAt: 2, strategy: 'pump' },
  { status: 'WIN', side: 'SHORT', entry: 100, stop: 105, resolvedPrice: 90, resolvedAt: 3, strategy: 'smc' },
  { status: 'OPEN', side: 'LONG', entry: 100, stop: 95, strategy: 'smc' },
];

check('journal metrics: win rate, average R, profit factor, drawdown', () => {
  const m = BPJournal.metrics(settled);
  assert.equal(m.decided, 3);
  assert.equal(m.wins, 2);
  assert.equal(m.losses, 1);
  assert.equal(m.open, 1);
  assert.equal(m.winRate, 66.7);
  assert.equal(m.averageR, 1);
  assert.equal(m.profitFactor, 4);
  assert.equal(m.totalR, 3);
  assert.equal(m.maxDrawdownR, 1);
  assert.equal(m.bestR, 2);
  assert.equal(m.worstR, -1);
  assert.equal(m.equity.length, 3, 'one equity point per decided row');
  assert.deepEqual(m.equity.map(p => p.cumulativeR), [2, 1, 3]);
});

check('journal metrics on an empty ledger do not divide by zero', () => {
  const m = BPJournal.metrics([]);
  assert.equal(m.decided, 0);
  assert.equal(m.winRate, null);
  assert.equal(m.averageR, null);
  assert.equal(m.totalR, 0);
});

check('journal breakdown groups by strategy and sorts by average R', () => {
  const rows = BPJournal.breakdown(settled, 'strategy');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'smc', 'best average R first');
  for (const row of rows) {
    assert.ok('winRate' in row && 'averageR' in row && 'totalR' in row && 'maxDrawdownR' in row);
  }
});

check('rMultiple is signed by side and never divides by a zero stop', () => {
  assert.equal(BPJournal.rMultiple({ side: 'LONG', entry: 100, stop: 95, resolvedPrice: 110 }), 2);
  assert.equal(BPJournal.rMultiple({ side: 'SHORT', entry: 100, stop: 105, resolvedPrice: 90 }), 2);
  assert.equal(BPJournal.rMultiple({ side: 'LONG', entry: 100, stop: 100, resolvedPrice: 110 }), null);
});

check('forward journal is append-only and deduplicates', () => {
  const signal = { symbol: 'BTCUSDT', strategy: 'pump', timeframe: '1h', side: 'LONG', entry: 100, stop: 95, takeProfit1: 110, time: 1000 };
  const first = BPJournal.appendForward([], [signal], { now: 1, price: 101, rank: 1 });
  assert.equal(first.added, 1);
  assert.equal(first.journal.length, 1);
  const again = BPJournal.appendForward(first.journal, [signal], { now: 2 });
  assert.equal(again.added, 0, 'the same signal is never journalled twice');
  assert.equal(again.journal.length, 1);
});

check('a forward entry records what was knowable at the time', () => {
  const entry = BPJournal.forwardEntry(
    { symbol: 'BTCUSDT', strategy: 'pump', timeframe: '1h', side: 'LONG', entry: 100, stop: 95, takeProfit1: 110, time: 1000 },
    { now: 5, price: 102, rank: 3, regime: 'trend' }
  );
  assert.equal(entry.key, 'BTCUSDT|pump|1h|1000');
  assert.equal(entry.priceAtFirstSeen, 102);
  assert.equal(entry.rank, 3);
  assert.equal(entry.resolved, false);
  assert.equal(entry.outcome, null);
});

check('settling a forward entry inside one candle is a loss, not a win', () => {
  const H = 3_600_000;
  const entry = BPJournal.forwardEntry({ symbol: 'BTCUSDT', strategy: 'pump', timeframe: '1h', side: 'LONG', entry: 100, stop: 95, takeProfit1: 110, time: 1000 });
  const ambiguous = BPJournal.settleForward(entry, [{ time: 1000 + H, high: 112, low: 94 }]);
  assert.equal(ambiguous.outcome, 'LOSS', 'when the stop and target share a candle the loss is booked');
  assert.equal(ambiguous.rMultiple, -1);
  assert.equal(ambiguous.resolved, true);

  const clean = BPJournal.settleForward(entry, [{ time: 1000 + H, high: 104, low: 99 }, { time: 1000 + 2 * H, high: 112, low: 100 }]);
  assert.equal(clean.outcome, 'WIN');
  assert.equal(clean.rMultiple, 2);
  assert.ok(clean.mfeR >= clean.rMultiple - 1e-9, 'MFE is at least the realised R');
});

check('journal rows map to the ledger shape the UI reads', () => {
  const H = 3_600_000;
  const entry = BPJournal.forwardEntry({ symbol: 'BTCUSDT', strategy: 'pump', timeframe: '1h', side: 'LONG', entry: 100, stop: 95, takeProfit1: 110, time: 1000 });
  const done = BPJournal.settleForward(entry, [{ time: 1000 + H, high: 112, low: 100 }]);
  const [row] = BPJournal.journalAsRows([done]);
  assert.equal(row.status, 'WIN');
  assert.equal(row.symbol, 'BTCUSDT');
  assert.ok(Number.isFinite(row.realizedPnlPct));
  assert.ok(row.realizedPnlPct > 0);
});

/* ------------------------------------------------------------------ chart maths */

function candlesFor(count = 300) {
  const out = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    const drift = Math.sin(i / 9) * 1.4 + (i % 17 === 0 ? 0.8 : 0);
    const open = price;
    price = Math.max(1, price + drift);
    out.push({
      time: Date.UTC(2026, 0, 1) + i * 3_600_000,
      open,
      high: Math.max(open, price) + 1,
      low: Math.min(open, price) - 1,
      close: price,
      vol: 100 + (i % 13) * 7,
    });
  }
  return out;
}

check('indicators produce aligned series with defined tail values', () => {
  const candles = candlesFor();
  const all = BPChart.computeAll(candles);
  for (const key of ['sma20', 'sma50', 'sma200', 'ema21', 'ema50', 'vwap', 'rsi14', 'atr14']) {
    assert.ok(Array.isArray(all[key]), `${key} is a series`);
    assert.equal(all[key].length, candles.length, `${key} is aligned`);
  }
  assert.ok(all.bollinger.upper.length === candles.length);
  assert.ok(all.macd.line.length === candles.length);
  assert.ok(Number.isFinite(all.sma200[candles.length - 1]));
  assert.ok(Number.isFinite(all.rsi14[candles.length - 1]));
});

check('RSI saturates on a monotonic series', () => {
  const up = Array.from({ length: 80 }, (_, i) => ({ time: i, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, vol: 1 }));
  const down = Array.from({ length: 80 }, (_, i) => ({ time: i, open: 200 - i, high: 201 - i, low: 199 - i, close: 200 - i, vol: 1 }));
  assert.equal(BPChart.rsi(up.map(c => c.close), 14).at(-1), 100);
  assert.equal(BPChart.rsi(down.map(c => c.close), 14).at(-1), 0);
});

check('Bollinger bands straddle the middle band', () => {
  const closes = candlesFor().map(c => c.close);
  const bb = BPChart.bollinger(closes, 20, 2);
  const i = closes.length - 1;
  assert.ok(bb.upper[i] >= bb.middle[i]);
  assert.ok(bb.middle[i] >= bb.lower[i]);
});

check('toBars drops duplicates, sorts by time and converts to seconds', () => {
  const bars = BPChart.toBars([
    { time: 3000, open: 1, high: 2, low: 0.5, close: 1.5, vol: 1 },
    { time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, vol: 1 },
    { time: 3000, open: 1, high: 2, low: 0.5, close: 1.5, vol: 1 },
    { time: 2000, open: 'x', high: 2, low: 0.5, close: 1.5, vol: 1 },
  ]);
  assert.equal(bars.length, 2, 'one duplicate and one invalid row removed');
  assert.deepEqual(bars.map(b => b.time), [1, 3]);
});

check('a symbol switch does not leave a discontinuous price series', () => {
  /* market-core can briefly hold two symbols' candles; the chart must not draw them */
  const a = candlesFor(50).map(c => ({ ...c, close: c.close + 100_000, open: c.open + 100_000, high: c.high + 100_000, low: c.low + 100_000 }));
  const b = candlesFor(50);
  const mixed = [...b, ...a];
  const bars = BPChart.toBars(mixed);
  const spread = Math.max(...bars.map(x => x.close)) / Math.min(...bars.map(x => x.close));
  assert.ok(spread < 2, `series stayed continuous (spread ${spread.toFixed(2)})`);
});

check('indicator definitions cover the eight required studies', () => {
  const keys = BPChart.INDICATOR_DEFS.map(d => d.key);
  for (const key of ['sma50', 'sma200', 'ema21', 'ema50', 'vwap', 'bollingerUpper', 'bollingerMiddle', 'bollingerLower', 'rsi14', 'macd']) {
    assert.ok(keys.includes(key), `${key} is toggleable`);
  }
});

check('flat-market RSI returns neutral 50 instead of 100', () => {
  const flat = Array.from({ length: 30 }, () => 100);
  assert.equal(BPChart.rsi(flat, 14).at(-1), 50);
});

check('daily VWAP anchors by UTC month instead of single-bar typical price', () => {
  const day = 86_400_000;
  const start = Date.UTC(2026, 2, 1); // March 1, 2026
  const bars = [
    { time: start, open: 100, high: 102, low: 98, close: 100, vol: 1000 },
    { time: start + day, open: 110, high: 112, low: 108, close: 110, vol: 1000 },
    { time: start + 2 * day, open: 120, high: 122, low: 118, close: 120, vol: 1000 },
  ];
  const v = BPChart.vwap(bars);
  assert.ok(Math.abs(v[2] - 110) < 0.01, `expected cumulative monthly VWAP ~110, got ${v[2]}`);
});

check('toBars tolerates a 2-bar maintenance gap without discarding earlier history', () => {
  const H = 3_600_000;
  const base = Date.UTC(2026, 0, 1);
  const series = [];
  for (let i = 0; i < 20; i++) {
    const gapShift = i >= 10 ? 3 * H : 0; // 3-hour maintenance gap
    series.push({ time: base + i * H + gapShift, open: 100 + i * 0.1, high: 101 + i * 0.1, low: 99 + i * 0.1, close: 100 + i * 0.1, vol: 50 });
  }
  const bars = BPChart.toBars(series);
  assert.equal(bars.length, 20, 'short exchange maintenance gap must not truncate prior candles');
});

check('SWR cache clears inflight on success so subsequent forceRefresh calls reload', async () => {
  const cache = BPData.createCache('swr-inflight-test');
  let calls = 0;
  const loader = async () => ({ value: { v: ++calls }, source: 'test' });
  const first = await cache.swr('k1', loader, { softMs: 1000, hardMs: 5000 });
  assert.equal(first.value.v, 1);
  const second = await cache.swr('k1', loader, { softMs: 1000, hardMs: 5000, forceRefresh: true });
  assert.equal(second.value.v, 2, 'forceRefresh must invoke loader again instead of returning stale inflight promise');
  assert.equal(calls, 2);
});

check('derivatives engine caches independently per symbol and records chainStats', async () => {
  const engine = BPDerivatives.create({
    symbol: () => 'BTCUSDT',
    fetchImpl: async url => {
      const m = /symbol=([A-Z0-9]+)/.exec(url);
      const sym = m ? m[1] : 'BTCUSDT';
      return {
        ok: true,
        json: async () => (/premiumIndex/.test(url)
          ? { symbol: sym, lastFundingRate: sym === 'ETHUSDT' ? '0.0002' : '0.0001', markPrice: sym === 'ETHUSDT' ? '3200' : '100000', indexPrice: sym === 'ETHUSDT' ? '3199' : '99990', nextFundingTime: '1796900000000' }
          : []),
      };
    },
  });
  const btc = await engine.funding('BTCUSDT');
  const eth = await engine.funding('ETHUSDT');
  assert.equal(btc.value.markPrice, 100000);
  assert.equal(eth.value.markPrice, 3200, 'ETHUSDT must not return BTCUSDT cached funding');
  const snap = await engine.snapshot('BTCUSDT');
  assert.ok(snap.chainStats && snap.chainStats.funding && Object.values(snap.chainStats.funding).some(s => s.ok > 0), 'chainStats reflects completed provider requests');
});

console.log(`\n${checks} check groups passed`);
