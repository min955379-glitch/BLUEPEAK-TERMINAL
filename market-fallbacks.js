/* BluePeak fallback market-data adapters.
 * Source list: https://github.com/public-apis/public-apis → Cryptocurrency (key-free entries only).
 *
 * The scanner must always build its setups on the newest *completed* candle. Binance is the
 * primary feed; if it is unreachable or lagging, these key-free public APIs are tried in order:
 *
 *   1. Coinbase Exchange   https://api.exchange.coinbase.com   (public, no key, 300 candles/request)
 *   2. Kraken              https://api.kraken.com/0/public      (public, no key, OHLC up to 720 bars)
 *   3. CoinGecko           https://api.coingecko.com/api/v3    (public, no key, OHLC for 1-90 days)
 *   4. Coinpaprika         https://api.coinpaprika.com/v1      (public, no key, OHLC for 1-90 days)
 *
 * Every adapter returns the same shape as the Binance adapter:
 *   { time, open, high, low, close, vol, quoteVol }   (time = candle OPEN time, ms, UTC)
 * and only *completed* candles are returned — the still-forming bar is always dropped.
 */
(function (root) {
  'use strict';

  var BAR_MS = { '1m': 60000, '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 };

  /* Binance symbol → exchange-specific symbol. Only bases listed here are supported by an adapter;
     anything else simply falls through to the next source. */
  var COINBASE = {
    BTC: 'BTC-USD', ETH: 'ETH-USD', XRP: 'XRP-USD', SOL: 'SOL-USD', ADA: 'ADA-USD', DOT: 'DOT-USD',
    LTC: 'LTC-USD', AVAX: 'AVAX-USD', LINK: 'LINK-USD', XLM: 'XLM-USD', HBAR: 'HBAR-USD', SUI: 'SUI-USD',
    NEAR: 'NEAR-USD', ETC: 'ETC-USD', FIL: 'FIL-USD', ATOM: 'ATOM-USD', ALGO: 'ALGO-USD', APT: 'APT-USD',
    ARB: 'ARB-USD', OP: 'OP-USD', STX: 'STX-USD', TIA: 'TIA-USD', SEI: 'SEI-USD', GRT: 'GRT-USD',
    RENDER: 'RENDER-USD', PYTH: 'PYTH-USD', IOTA: 'IOTA-USD', NEO: 'NEO-USD', LPT: 'LPT-USD', POL: 'POL-USD',
    THETA: 'THETA-USD', BAT: 'BAT-USD', ZRO: 'ZRO-USD', MASK: 'MASK-USD'
  };
  var KRAKEN = {
    BTC: 'XBTUSD', ETH: 'ETHUSD', XRP: 'XRPUSD', SOL: 'SOLUSD', TRX: 'TRXUSD', BCH: 'BCHUSD', ADA: 'ADAUSD',
    DOT: 'DOTUSD', LTC: 'LTCUSD', AVAX: 'AVAXUSD', LINK: 'LINKUSD', XLM: 'XLMUSD', SUI: 'SUIUSD', TON: 'TONUSD',
    NEAR: 'NEARUSD', ETC: 'ETCUSD', FIL: 'FILUSD', ATOM: 'ATOMUSD', ALGO: 'ALGOUSD', APT: 'APTUSD', ARB: 'ARBUSD',
    OP: 'OPUSD', STX: 'STXUSD', TIA: 'TIAUSD', SEI: 'SEIUSD', GRT: 'GRTUSD', PYTH: 'PYTHUSD', IOTA: 'IOTAUSD',
    NEO: 'NEOUSD', LPT: 'LPTUSD', POL: 'POLUSD', BAT: 'BATUSDT', ZRO: 'ZROUSD', MASK: 'MASKUSD', HBAR: 'HBARUSD'
  };
  /* CoinGecko / Coinpaprika identify coins by id, not by ticker. */
  var CG_ID = {
    BTC: 'bitcoin', ETH: 'ethereum', XRP: 'ripple', SOL: 'solana', TRX: 'tron', BCH: 'bitcoin-cash',
    ADA: 'cardano', DOT: 'polkadot', LTC: 'litecoin', AVAX: 'avalanche-2', LINK: 'chainlink', XLM: 'stellar',
    HBAR: 'hedera-hashgraph', SUI: 'sui', TON: 'the-open-network', NEAR: 'near', ETC: 'ethereum-classic',
    FIL: 'filecoin', ATOM: 'cosmos', VET: 'vechain', ALGO: 'algorand', APT: 'aptos', ARB: 'arbitrum',
    OP: 'optimism', STX: 'blockstack', TIA: 'celestia', SEI: 'sei-network', JASMY: 'jasmycoin', GRT: 'the-graph',
    RENDER: 'render-token', PYTH: 'pyth-network', IOTA: 'iota', ZIL: 'zilliqa', CKB: 'nervos-network',
    XEC: 'ecash', TAO: 'bittensor', BAT: 'basic-attention-token', LPT: 'livepeer', POL: 'polygon-ecosystem-token',
    THETA: 'theta-token', TWT: 'trust-wallet-token', ZRO: 'layerzero', MASK: 'mask-network', NEO: 'neo',
    EGLD: 'elrond-erd-2'
  };
  var CG_DAYS = { '1h': 1, '4h': 30, '1d': 90 }, PAPRIKA_DAYS = { '1h': 1, '4h': 30, '1d': 90 };

  function baseOf(symbol) {
    var s = String(symbol || '').toUpperCase().replace(/USDT$/, '').replace(/USD$/, '');
    return s || null;
  }
  function barMs(interval) { return BAR_MS[interval] || 3600000; }
  function completed(rows, interval, now) {
    var ms = barMs(interval);
    return (rows || []).filter(function (c) {
      return c && Number.isFinite(c.time) && Number.isFinite(c.close) && c.time + ms <= now;
    });
  }
  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : null; }

  async function getJson(fetchImpl, url, timeoutMs) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 12000) : null;
    try {
      var res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: ctrl ? ctrl.signal : undefined });
      if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'network'));
      return await res.json();
    } finally { if (timer) clearTimeout(timer); }
  }

  /* 1. Coinbase Exchange — granularity in seconds, max 300 candles. */
  async function coinbaseCandles(symbol, interval, limit, fetchImpl, now) {
    var product = COINBASE[baseOf(symbol)];
    if (!product) return null;
    var gran = Math.round(barMs(interval) / 1000), byTime = new Map(), endSec = Math.floor(now / 1000);
    var want = Math.min(300, Math.max(60, limit || 300));
    var windowSec = gran * 300;
    /* Coinbase caps a response at 300 candles, so page backwards until we have enough
       history or the exchange stops returning older data. */
    for (var page = 0; page < 6 && byTime.size < want; page++) {
      var startSec = endSec - windowSec;
      var url = 'https://api.exchange.coinbase.com/products/' + product + '/candles?granularity=' + gran +
        '&start=' + new Date(startSec * 1000).toISOString() + '&end=' + new Date(endSec * 1000).toISOString();
      var data = await getJson(fetchImpl, url);
      if (!Array.isArray(data) || !data.length) break;
      var added = 0;
      for (var k = 0; k < data.length; k++) {
        var r = data[k], t = Number(r[0]) * 1000;
        if (!Number.isFinite(t) || byTime.has(t)) continue;
        byTime.set(t, { time: t, open: num(r[3]), high: num(r[2]), low: num(r[1]), close: num(r[4]), vol: num(r[5]), quoteVol: null });
        added++;
      }
      if (!added) break;
      endSec = startSec - gran;
    }
    var rows = Array.from(byTime.values()).sort(function (a, b) { return a.time - b.time; });
    return completed(rows, interval, now);
  }

  /* 2. Kraken — public OHLC, returns [time, open, high, low, close, vwap, volume, count]. */
  async function krakenCandles(symbol, interval, limit, fetchImpl, now) {
    var pair = KRAKEN[baseOf(symbol)];
    if (!pair) return null;
    var mins = { '1m': 1, '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 }[interval] || 60;
    var data = await getJson(fetchImpl, 'https://api.kraken.com/0/public/OHLC?pair=' + pair + '&interval=' + mins);
    if (!data || data.error && data.error.length) throw new Error((data.error && data.error[0]) || 'Kraken error');
    var key = Object.keys(data.result || {}).filter(function (k) { return k !== 'last'; })[0];
    if (!key) return null;
    var rows = (data.result[key] || []).map(function (r) {
      return { time: Number(r[0]) * 1000, open: num(r[1]), high: num(r[2]), low: num(r[3]), close: num(r[4]), vol: num(r[6]), quoteVol: null };
    });
    return completed(rows, interval, now);
  }

  /* 3. CoinGecko — OHLC buckets (granularity is chosen server-side per day range). */
  async function coingeckoCandles(symbol, interval, limit, fetchImpl, now) {
    var id = CG_ID[baseOf(symbol)];
    if (!id) return null;
    var days = CG_DAYS[interval] || 1;
    var data = await getJson(fetchImpl, 'https://api.coingecko.com/api/v3/coins/' + id +
      '/ohlc?vs_currency=usd&days=' + days);
    if (!Array.isArray(data) || !data.length) return null;
    var rows = data.map(function (r) {
      return { time: Number(r[0]), open: num(r[1]), high: num(r[2]), low: num(r[3]), close: num(r[4]), vol: null, quoteVol: null };
    });
    return completed(rows, interval, now);
  }

  /* 4. Coinpaprika — OHLCV with explicit interval buckets. */
  async function coinpaprikaCandles(symbol, interval, limit, fetchImpl, now) {
    var id = CG_ID[baseOf(symbol)];
    if (!id) return null;
    var minutes = { '1h': 60, '4h': 240, '1d': 1440 }[interval] || 60;
    var start = new Date(now - Math.min(365, PAPRIKA_DAYS[interval] || 30) * 86400000).toISOString().slice(0, 10);
    var data = await getJson(fetchImpl, 'https://api.coinpaprika.com/v1/coins/' + id +
      '/ohlcv/?start=' + start + '&interval=' + minutes + 'm&quote=usd');
    if (!Array.isArray(data) || !data.length) return null;
    var rows = data.map(function (r) {
      return { time: +new Date(r.time_open), open: num(r.open), high: num(r.high), low: num(r.low), close: num(r.close), vol: num(r.volume), quoteVol: null };
    }).filter(function (c) { return Number.isFinite(c.time); });
    return completed(rows, interval, now);
  }

  var SOURCES = [
    { id: 'coinbase', label: 'Coinbase Exchange', covers: Object.keys(COINBASE), load: coinbaseCandles },
    { id: 'kraken', label: 'Kraken', covers: Object.keys(KRAKEN), load: krakenCandles },
    { id: 'coingecko', label: 'CoinGecko', covers: Object.keys(CG_ID), load: coingeckoCandles },
    { id: 'coinpaprika', label: 'Coinpaprika', covers: Object.keys(CG_ID), load: coinpaprikaCandles }
  ];

  /* Try every source that can serve this pair; return the freshest non-empty series,
     or null when none of them returns a usable history. */
  async function loadFallbackCandles(symbol, interval, limit, fetchImpl, now) {
    var attempt = [];
    for (var i = 0; i < SOURCES.length; i++) {
      var src = SOURCES[i];
      if (src.covers.indexOf(baseOf(symbol)) === -1) continue;
      try {
        var rows = await src.load(symbol, interval, limit, fetchImpl, now);
        if (rows && rows.length >= 60) return { rows: rows, source: src.id, label: src.label, attempts: attempt };
        attempt.push(src.id + ': insufficient history');
      } catch (e) { attempt.push(src.id + ': ' + (e && e.message ? e.message : 'failed')); }
    }
    return { rows: null, source: null, label: null, attempts: attempt };
  }

  /* 24h quote volume (USD) — CoinGecko total_volume, keyed by the same coin ids. */
  async function loadFallbackQuoteVolume(symbols, fetchImpl) {
    var ids = [], byId = {};
    (symbols || []).forEach(function (s) { var id = CG_ID[baseOf(s)]; if (id) { ids.push(id); byId[id] = s; } });
    if (!ids.length) return new Map();
    var data = await getJson(fetchImpl, 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=' +
      encodeURIComponent(ids.join(',')) + '&per_page=' + ids.length + '&page=1');
    var out = new Map();
    (Array.isArray(data) ? data : []).forEach(function (row) {
      var symbol = byId[row.id];
      if (symbol) out.set(symbol, {
        symbol: symbol, lastPrice: num(row.current_price), priceChangePercent: num(row.price_change_percentage_24h),
        highPrice: num(row.high_24h), lowPrice: num(row.low_24h), quoteVolume: num(row.total_volume),
        volume: num(row.total_volume), source: 'coingecko'
      });
    });
    return out;
  }

  var api = {
    SOURCES: SOURCES, BAR_MS: BAR_MS, COINBASE: COINBASE, KRAKEN: KRAKEN, CG_ID: CG_ID,
    loadFallbackCandles: loadFallbackCandles, loadFallbackQuoteVolume: loadFallbackQuoteVolume,
    supports: function (symbol) { return SOURCES.some(function (s) { return s.covers.indexOf(baseOf(symbol)) !== -1; }); }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BPMarketFallbacks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
