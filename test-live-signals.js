/* Regression tests for live-vs-stale signals.
 * The reported bug: a scan kept showing a setup from 8 Dec 2026 20:00 because a cached
 * (or lagging) candle series was accepted as "fresh", so the newest bar was an old one.
 */
const assert = require('assert');
const S = require('./scan-watched-assets');
const F = require('./market-fallbacks');
const P = require('./pattern-scanner');

const HOUR = 3600000;
const now = 1796900000000;                     // fixed clock: 2026-12-10 05:33 UTC
const lastCompleted = Math.floor(now / HOUR) * HOUR - HOUR;

function series(count, endTime, step = HOUR) {
  return Array.from({ length: count }, (_, i) => {
    const t = endTime - (count - 1 - i) * step;
    return { time: t, open: 100, high: 101, low: 99, close: 100 + (i % 5), vol: 10 + i, quoteVol: 1000 + i };
  });
}

// ---------------------------------------------------------------- freshness core
{
  const fresh = series(300, lastCompleted);
  const r = S.candleFreshness(fresh, '1h', now);
  assert.equal(r.fresh, true, 'a series ending on the latest completed bar is fresh');
  assert.equal(r.missingBars, 0);

  for (const behind of [1, 2, 8, 20, 37]) {
    const stale = series(300, lastCompleted - behind * HOUR);
    const s = S.candleFreshness(stale, '1h', now);
    assert.equal(s.fresh, false, `${behind} missing bar(s) must not count as fresh`);
    assert.equal(s.missingBars, behind, 'missingBar count is exact');
  }
  // the exact bug report: a setup timstamped 8 Dec 20:00, evaluated much later
  const dec8 = Date.UTC(2026, 11, 8, 20, 0, 0);
  const s = S.candleFreshness(series(300, dec8), '1h', now);
  assert.equal(s.fresh, false, 'an 8 Dec series evaluated on 10 Dec is stale');
  assert.ok(s.missingBars >= 30, 'the gap is measured in whole bars');
}

// every timeframe must reject its own version of "one bar behind"
for (const [tf, ms] of Object.entries({ '1m': 60000, '5m': 300000, '15m': 900000, '1h': HOUR, '4h': 4 * HOUR, '1d': 86400000 })) {
  const last = Math.floor(now / ms) * ms - ms;
  assert.equal(S.candleFreshness(series(120, last, ms), tf, now).fresh, true, `${tf} on-time series is fresh`);
  assert.equal(S.candleFreshness(series(120, last - ms, tf === '1d' ? ms : ms), tf, now).fresh, false, `${tf} one bar behind is stale`);
}

// ---------------------------------------------------------------- strict cache contract
(async () => {
  // A previously cached series that is now behind must be discarded in strict mode (signals)
  // instead of being served as if it were current.
  const staleSeries = series(300, lastCompleted - 20 * HOUR);
  const key = 'bp_klines_v1:BTCUSDT:1h';
  const store = {
    map: new Map([[key, JSON.stringify({ savedAt: now, limit: 1000, data: staleSeries })]]),
    getItem(k) { return this.map.get(k) ?? null; },
    setItem(k, v) { this.map.set(k, v); }
  };
  const prev = { sessionStorage: global.sessionStorage, localStorage: global.localStorage };
  global.sessionStorage = store; global.localStorage = store;
  try {
    let servedFromCache = false;
    const networkSeries = series(300, lastCompleted);
    const fetchImpl = async () => ({
      ok: true,
      json: async () => networkSeries.map(c => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), String(c.vol), '0', String(c.quoteVol)])
    });
    const got = await S.loadCandles('BTCUSDT', { interval: '1h', limit: 1000, now, fetchImpl, strict: true });
    servedFromCache = got.at(-1).time === staleSeries.at(-1).time;
    assert.equal(servedFromCache, false, 'strict mode never returns the stale cached series');
    assert.equal(got.at(-1).time, lastCompleted, 'strict mode returns the latest completed bar');
  } finally {
    if (prev.sessionStorage === undefined) delete global.sessionStorage; else global.sessionStorage = prev.sessionStorage;
    if (prev.localStorage === undefined) delete global.localStorage; else global.localStorage = prev.localStorage;
  }
  console.log('  ✓ freshness core + strict cache contract');

  // ---------------------------------------------------------------- fallback adapters
  const coinbaseRows = series(300, lastCompleted + HOUR)      // newest entry is the still-forming bar
    .map(c => [c.time / 1000, c.low, c.high, c.low, c.close, c.vol]);
  const fakeFetch = (payload) => async (url) => ({ ok: true, json: async () => payload(url) });

  const cb = await F.loadFallbackCandles('BTCUSDT', '1h', 300, fakeFetch(() => coinbaseRows), now);
  assert.equal(cb.source, 'coinbase', 'Coinbase is attempted first');
  assert.equal(cb.rows.at(-1).time, lastCompleted, 'Coinbase open time is normalised to ms');
  assert.ok(cb.rows.every(r => r.time + HOUR <= now), 'the forming candle is never returned');

  // Kraken: [time, open, high, low, close, vwap, volume, count] and a {result:{PAIR:[]}} envelope
  const krakenPayload = { error: [], result: { ETHUSD: series(300, lastCompleted).map(c => [c.time / 1000, String(c.open), String(c.high), String(c.low), String(c.close), '100', String(c.vol), 10]), last: 1 } };
  const kr = await F.loadFallbackCandles('ETHUSDT', '1h', 300, fakeFetch(() => krakenPayload), now);
  assert.equal(kr.source, 'kraken', 'Kraken serves pairs Coinbase does not list');

  // CoinGecko/Kraken return [ts, o, h, l, c] → close must be element 4, not element 3
  const cgPayload = Array.from({ length: 80 }, (_, i) => [lastCompleted - (79 - i) * HOUR, 1, 3, 0.5, 2]);
  const cg = await F.loadFallbackCandles('TAOUSDT', '1h', 300, fakeFetch(() => cgPayload), now);
  assert.equal(cg.source, 'coingecko');
  assert.equal(cg.rows.at(-1).close, 2, 'OHLC close is mapped from index 4');

  // a chain where everything fails must report every attempt, not throw a bare error
  const failed = await F.loadFallbackCandles('BTCUSDT', '1h', 300, async () => ({ ok: false, status: 429 }), now);
  assert.equal(failed.rows, null);
  assert.ok(failed.attempts.length >= 3, 'each attempted source is recorded');

  // a fallback the whole way through: Binance down, Coinbase serving live candles
  {
    const prev2 = { sessionStorage: global.sessionStorage, localStorage: global.localStorage };
    const mem = new Map();
    global.sessionStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
    global.localStorage = global.sessionStorage;
    const prevFB = global.BPMarketFallbacks;
    global.BPMarketFallbacks = F;
    try {
      const live = series(300, lastCompleted);
      const only = async (url) => {
        if (String(url).includes('binance')) return { ok: false, status: 503 };
        if (String(url).includes('coinbase')) return { ok: true, json: async () => live.map(c => [c.time / 1000, c.low, c.high, c.low, c.close, c.vol]) };
        throw new Error('unexpected ' + url);
      };
      const rows = await S.loadCandles('SOLUSDT', { interval: '1h', limit: 1000, now, fetchImpl: only, strict: true });
      assert.equal(rows.at(-1).time, lastCompleted, 'Binance down → live signal still possible via fallback');
      assert.notEqual(S.sourceStatus.lastSource, 'binance', 'the source actually used is recorded');
    } finally {
      global.BPMarketFallbacks = prevFB;
      if (prev2.sessionStorage === undefined) delete global.sessionStorage; else global.sessionStorage = prev2.sessionStorage;
      if (prev2.localStorage === undefined) delete global.localStorage; else global.localStorage = prev2.localStorage;
    }
  }
  console.log('  ✓ fallback adapters (Coinbase, Kraken, CoinGecko, all-fail, Binance-down rescue)');

  // ---------------------------------------------------------------- scan rejects stale markets
  {
    const prevP = global.BPPatterns;
    global.BPPatterns = P;   // scanAssets reads the engine off globalThis
    const staleOnly = async () => ({ ok: true, json: async () => series(300, lastCompleted - 20 * HOUR).map(c => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), '1', '0', '1']) });
    const prevFB = global.BPMarketFallbacks;
    global.BPMarketFallbacks = { loadFallbackCandles: async () => ({ rows: null, attempts: ['coinbase: down'] }) };
    // use a symbol not already warmed by an earlier test so the module cache cannot mask it
    const results = await S.scanAssets([{ symbol: 'XRPUSDT', name: 'XRP', ticker: 'XRP' }], { interval: '1h', limit: 100, dailyLimit: 60, fetchImpl: staleOnly, now });
    global.BPMarketFallbacks = prevFB; global.BPPatterns = prevP;
    assert.ok(results[0].error, 'a stale market is reported as an error, not as a scan result');
    assert.match(results[0].error, /Stale market data/i);
    assert.equal(results[0].analysis, null, 'no analysis is produced from a stale series');
  }
  console.log('  ✓ the scan refuses stale markets instead of analysing them');

  // ---------------------------------------------------------------- ledger expiry
  {
    const mem = new Map();
    const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) };
    const tracker = P.createSignalTracker({ storage, key: 't' });
    const stale = { strategy: 'pump', timeframe: '1h', time: Date.now() - 30 * 24 * HOUR, side: 'LONG', entry: 100, stop: 95, takeProfit1: 110 };
    tracker.add([stale], 'BTCUSDT');
    const rows = JSON.parse(mem.get('t'));
    rows[0].createdAt = Date.now() - 30 * 24 * HOUR;   // recorded 30 days ago
    rows[0].lastSeenAt = rows[0].createdAt;
    mem.set('t', JSON.stringify(rows));
    const listed = tracker.list();
    assert.equal(listed[0].status, 'EXPIRED', 'a setup not refreshed for its timeframe becomes history');
    assert.equal(tracker.analytics().open, 0, 'expired setups are not counted as open/live');

    // a signal re-seen by a fresh scan stays OPEN
    const mem2 = new Map();
    const storage2 = { getItem: k => mem2.get(k) ?? null, setItem: (k, v) => mem2.set(k, v) };
    const tracker2 = P.createSignalTracker({ storage: storage2, key: 't2' });
    const t = Date.now() - HOUR;
    tracker2.add([{ strategy: 'pump', timeframe: '1h', time: t, side: 'LONG', entry: 100, stop: 95, takeProfit1: 110 }], 'ETHUSDT');
    tracker2.add([{ strategy: 'pump', timeframe: '1h', time: t, side: 'LONG', entry: 100, stop: 95, takeProfit1: 110 }], 'ETHUSDT');
    assert.equal(tracker2.list()[0].status, 'OPEN', 'a setup on the current bar stays open');
    assert.equal(tracker2.list().length, 1, 're-scanning the same bar does not duplicate rows');
  }
  console.log('  ✓ signal ledger expires old setups and keeps current ones open');

  console.log('live-signal regression tests passed');
})().catch(err => { console.error(err); process.exit(1); });
