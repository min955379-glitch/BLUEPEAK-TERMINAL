/* BluePeak Terminal — derivatives data (funding rate, open interest, long/short ratio,
 * taker flow, liquidations).
 *
 * Original implementation. The panel layout and the "verify every feed" habit were studied
 * from TradeBobbyTerminal (MIT) and HyperData Terminal (Apache-2.0); no code was copied.
 *
 * All endpoints are Binance's public futures API and need no key:
 *   /fapi/v1/premiumIndex      funding rate + mark price (primary)
 *   /futures/data/openInterestHist   open interest history (primary)
 *   /futures/data/takerlongshortRatio taker buy/sell volume (primary)
 *   /futures/data/globalLongShortAccountRatio  retail long/short (primary)
 *   /fapi/v1/forceOrders       recent public liquidations (best effort; may be empty)
 * Every metric is served through a fallback chain, and every value carries provenance.
 */
(function (root, factory) {
  const api = factory(() => (root.BPData || (typeof require === 'function' ? require('./data-layer.js') : null)));
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BPDerivatives = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (getData) {
  'use strict';

  /* Binance runs several public futures hosts; if one is blocked or throttled the next is
   * tried. Spot is served from data-api.binance.vision, which has no futures endpoints, so
   * futures has its own list. */
  const FUTURES_HOSTS = [
    'https://fapi.binance.com',
    'https://fapi1.binance.com',
    'https://fapi2.binance.com',
    'https://fapi3.binance.com',
    'https://fapi4.binance.com',
  ];

  function hostChain(pathOrFn, label) {
    return FUTURES_HOSTS.map((host, index) => ({
      id: `binance-${index + 1}`,
      label: `${label} · Binance futures ${index + 1}`,
      url: ctx => host + (typeof pathOrFn === 'function' ? pathOrFn(ctx) : pathOrFn),
      parse: raw => raw,
    }));
  }

  function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  /* --------------------------------------------------------------- funding rate */

  function parseFunding(raw) {
    if (!raw || typeof raw !== 'object' || raw.lastFundingRate == null) return null;
    const rate = num(raw.lastFundingRate);
    if (rate == null) return null;
    return {
      symbol: raw.symbol,
      rate,
      ratePct: rate * 100,
      markPrice: num(raw.markPrice),
      indexPrice: num(raw.indexPrice),
      nextFundingTime: num(raw.nextFundingTime),
      /* annualised, on the standard 8h funding cycle */
      annualisedPct: rate * 3 * 365 * 100,
    };
  }

  /* --------------------------------------------------------------- open interest */

  function parseOpenInterest(raw) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const series = raw
      .map(row => ({ time: num(row.timestamp), oi: num(row.sumOpenInterest), oiValue: num(row.sumOpenInterestValue) }))
      .filter(row => row.time != null && row.oi != null)
      .sort((a, b) => a.time - b.time);
    if (series.length < 2) return null;
    const first = series[0], last = series[series.length - 1];
    const changePct = first.oi ? ((last.oi - first.oi) / first.oi) * 100 : null;
    return { series, current: last.oi, currentValue: last.oiValue, changePct, spanMs: last.time - first.time };
  }

  /* --------------------------------------------------------------- long/short */

  function parseRatio(raw) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const series = raw
      .map(row => ({
        time: num(row.timestamp),
        longAccount: num(row.longAccount != null ? row.longAccount : row.buySellRatio),
        shortAccount: num(row.shortAccount),
        ratio: num(row.longShortRatio),
      }))
      .filter(row => row.time != null)
      .sort((a, b) => a.time - b.time);
    if (!series.length) return null;
    const last = series[series.length - 1];
    const first = series[0];
    return {
      series, current: last.ratio,
      currentLong: last.longAccount, currentShort: last.shortAccount,
      changePct: first.ratio && last.ratio ? ((last.ratio - first.ratio) / first.ratio) * 100 : null,
    };
  }

  /* --------------------------------------------------------------- taker flow */

  function parseTaker(raw) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const series = raw
      .map(row => ({
        time: num(row.timestamp),
        buy: num(row.buyVol), sell: num(row.sellVol), ratio: num(row.buySellRatio),
      }))
      .filter(row => row.time != null)
      .sort((a, b) => a.time - b.time);
    if (!series.length) return null;
    const last = series[series.length - 1];
    const totalBuy = series.reduce((sum, row) => sum + (row.buy || 0), 0);
    const totalSell = series.reduce((sum, row) => sum + (row.sell || 0), 0);
    return {
      series,
      buy: last.buy, sell: last.sell, ratio: last.ratio,
      /* cumulative volume delta over the window, in the base asset */
      delta: totalBuy - totalSell,
      deltaPct: totalBuy + totalSell ? ((totalBuy - totalSell) / (totalBuy + totalSell)) * 100 : null,
    };
  }

  /* --------------------------------------------------------------- liquidations */

  function parseLiquidations(raw) {
    const rows = Array.isArray(raw) ? raw : [];
    /* notional = price * executed quantity of the original order */
    const detailed = rows
      .map(entry => {
        const price = num(entry.price) || num(entry.avgPrice);
        const qty = num(entry.qty) || num(entry.origQty);
        return {
          time: num(entry.time),
          side: entry.side === 'BUY' ? 'SHORT' : 'LONG',
          price, qty,
          notional: price != null && qty != null ? price * qty : null,
        };
      })
      .filter(entry => entry.time != null && entry.notional != null)
      .sort((a, b) => b.time - a.time);
    const longs = detailed.filter(x => x.side === 'LONG').reduce((sum, x) => sum + x.notional, 0);
    const shorts = detailed.filter(x => x.side === 'SHORT').reduce((sum, x) => sum + x.notional, 0);
    return { trades: detailed, longs, shorts, total: longs + shorts };
  }

  /* --------------------------------------------------------------- public API */

  const UNSUPPORTED_SYMBOL_ERROR = 'No USDT perpetual contract on Binance Futures (-1121)';

  function create(options) {
    const opts = options || {};
    const data = getData();
    /* Bind fetch to the global object: an unbound `window.fetch` throws
     * "Illegal invocation" in browsers. */
    const rawFetch = opts.fetchImpl || (typeof fetch === 'function' ? ((...args) => fetch(...args)) : null);
    const cache = data.createCache({ prefix: 'bp_deriv2:', session: true });
    const lastErrors = new Map();
    const unsupportedSymbols = new Map();

    function symbolOf(symbol) { return String(symbol || 'BTCUSDT').toUpperCase(); }
    function resolveSymbol(symbol) {
      if (symbol) return symbolOf(symbol);
      const src = opts.symbolFor || opts.symbol;
      return symbolOf(typeof src === 'function' ? src() : (src || 'BTCUSDT'));
    }
    function symbolFromUrl(url) {
      const m = /[?&]symbol=([^&]+)/i.exec(String(url || ''));
      if (!m) return '';
      try { return decodeURIComponent(m[1]).toUpperCase(); } catch { return String(m[1]).toUpperCase(); }
    }

    const fetchImpl = rawFetch ? async (url, init) => {
      const sym = symbolFromUrl(url);
      if (sym && unsupportedSymbols.has(sym)) {
        throw new Error(unsupportedSymbols.get(sym));
      }
      const response = await rawFetch(url, init);
      if (response && !response.ok && response.status === 400) {
        let errBody = null;
        try {
          const cloned = typeof response.clone === 'function' ? response.clone() : null;
          if (cloned && typeof cloned.json === 'function') errBody = await cloned.json();
          else if (typeof response.json === 'function') errBody = await response.json();
        } catch { /* ignore unreadable error payload */ }
        if (errBody && (Number(errBody.code) === -1121 || /invalid symbol/i.test(String(errBody.msg || '')))) {
          if (sym) unsupportedSymbols.set(sym, UNSUPPORTED_SYMBOL_ERROR);
          throw new Error(UNSUPPORTED_SYMBOL_ERROR);
        }
      }
      return response;
    } : null;

    const chains = {
      funding: data.createChain('funding', hostChain(ctx => `/fapi/v1/premiumIndex?symbol=${encodeURIComponent(ctx.symbol)}`, 'Funding')),
      openInterest: data.createChain('openInterest', hostChain(ctx => `/futures/data/openInterestHist?symbol=${encodeURIComponent(ctx.symbol)}&period=1h&limit=48`, 'Open interest')),
      ratio: data.createChain('ratio', hostChain(ctx => `/futures/data/globalLongShortAccountRatio?symbol=${encodeURIComponent(ctx.symbol)}&period=1h&limit=24`, 'Long/short')),
      taker: data.createChain('taker', hostChain(ctx => `/futures/data/takerlongshortRatio?symbol=${encodeURIComponent(ctx.symbol)}&period=1h&limit=24`, 'Taker flow')),
      liquidations: data.createChain('liquidations', hostChain(ctx => `/fapi/v1/forceOrders?symbol=${encodeURIComponent(ctx.symbol)}&limit=100`, 'Liquidations')),
    };

    /* Each metric goes through: cache → chain → parse. A failed metric returns null rather
     * than breaking the panel. */
    async function metric(name, symbolInput, parser, timing) {
      const symbol = resolveSymbol(symbolInput);
      if (unsupportedSymbols.has(symbol) && !(timing && timing.forceRefresh)) {
        lastErrors.set(name, unsupportedSymbols.get(symbol));
        return null;
      }
      const key = `${name}:${symbol}`;
      try {
        const result = await cache.swr(key, async () => {
          const chain = chains[name];
          const outcome = await chain.run({ fetchImpl, symbol });
          if (!outcome.ok) throw new Error(outcome.attempts.map(a => a.error).filter(Boolean).join(' · ') || `${name} unavailable`);
          const parsed = parser(outcome.value);
          if (!parsed) throw new Error(`${name}: no usable data`);
          return { value: parsed, source: outcome.provider };
        }, timing);
        lastErrors.delete(name);
        return result;
      } catch (error) {
        /* keep the reason on the engine so the panel and the data-health view can show it */
        lastErrors.set(name, String((error && error.message) || error).slice(0, 200));
        return null;
      }
    }

    async function funding(symbol, timing) {
      return metric('funding', symbol, parseFunding, Object.assign({ softMs: 60000, hardMs: 600000 }, timing));
    }

    async function openInterest(symbol, timing) {
      return metric('openInterest', symbol, parseOpenInterest, Object.assign({ softMs: 300000, hardMs: 1800000 }, timing));
    }

    async function longShort(symbol, timing) {
      return metric('ratio', symbol, parseRatio, Object.assign({ softMs: 300000, hardMs: 1800000 }, timing));
    }

    async function takerFlow(symbol, timing) {
      return metric('taker', symbol, parseTaker, Object.assign({ softMs: 300000, hardMs: 1800000 }, timing));
    }

    async function liquidations(symbol, timing) {
      return metric('liquidations', symbol, parseLiquidations, Object.assign({ softMs: 60000, hardMs: 300000 }, timing));
    }

    function chainStatsSnapshot() {
      return Object.fromEntries(Object.entries(chains).map(([k, c]) => [k, c.stats()]));
    }

    /* Everything at once, for the panel. Never rejects. */
    async function snapshot(symbol, snapOpts) {
      const s = resolveSymbol(symbol);
      const force = Boolean(snapOpts && snapOpts.forceRefresh);
      if (force) unsupportedSymbols.delete(s);
      const timing = force ? { forceRefresh: true } : undefined;
      const f = await funding(s, timing);
      if (unsupportedSymbols.has(s)) {
        const reason = unsupportedSymbols.get(s);
        for (const k of ['funding', 'openInterest', 'ratio', 'taker', 'liquidations']) lastErrors.set(k, reason);
        return {
          symbol: s,
          at: Date.now(),
          funding: null,
          openInterest: null,
          longShort: null,
          taker: null,
          liquidations: null,
          coverage: '0/5 feeds',
          provenance: 'stale',
          unsupported: true,
          unsupportedReason: reason,
          chainStats: chainStatsSnapshot(),
          errors: Object.fromEntries(lastErrors),
        };
      }
      const [oi, ls, tk, liq] = await Promise.all([
        openInterest(s, timing), longShort(s, timing), takerFlow(s, timing), liquidations(s, timing),
      ]);
      const isUnsupported = unsupportedSymbols.has(s);
      const available = isUnsupported ? 0 : [f, oi, ls, tk, liq].filter(Boolean).length;
      return {
        symbol: s,
        at: Date.now(),
        funding: isUnsupported ? null : (f || null),
        openInterest: isUnsupported ? null : (oi || null),
        longShort: isUnsupported ? null : (ls || null),
        taker: isUnsupported ? null : (tk || null),
        liquidations: isUnsupported ? null : (liq || null),
        coverage: `${available}/5 feeds`,
        /* the weakest provenance across all feeds, so the UI can label the whole panel */
        provenance: isUnsupported ? 'stale' : weakest([f, oi, ls, tk, liq]),
        unsupported: isUnsupported,
        unsupportedReason: isUnsupported ? unsupportedSymbols.get(s) : null,
        chainStats: chainStatsSnapshot(),
        errors: Object.fromEntries(lastErrors),
      };
    }

    function weakest(stamped) {
      const order = ['live', 'delayed', 'cached', 'stale'];
      const present = stamped.filter(Boolean).map(x => x.provenance).filter(Boolean);
      if (!present.length) return 'stale';
      return present.sort((a, b) => order.indexOf(b) - order.indexOf(a))[0];
    }

    return {
      funding, openInterest, longShort, takerFlow, liquidations, snapshot,
      parseFunding, parseOpenInterest, parseRatio, parseTaker, parseLiquidations,
      FUTURES_HOSTS,
      isUnsupported: symbol => unsupportedSymbols.has(resolveSymbol(symbol)),
      clearCache: () => {
        cache.clearAll();
        unsupportedSymbols.clear();
        lastErrors.clear();
      },
    };
  }

  return {
    create, parseFunding, parseOpenInterest, parseRatio, parseTaker, parseLiquidations,
    FUTURES_HOSTS,
  };
});
