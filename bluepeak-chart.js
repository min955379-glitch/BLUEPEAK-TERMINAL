/* BluePeak Terminal — pro chart module.
 *
 * Original implementation built on TradingView Lightweight Charts™ v5.4.0
 * (Apache-2.0, vendored in vendor/lightweight-charts/). The indicator set and the
 * "one legend under the cursor" idea were studied from OpenTerminal (MIT); the code is
 * ours.
 *
 * Indicators are computed in a Web Worker when available (see indicators-worker.js) and on
 * the main thread as a fallback, so a 1,000-bar MACD never blocks the UI.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BPChart = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ indicators
   * All functions take an array of {time, open, high, low, close, vol} sorted oldest-first
   * and return an array of the same length with nulls where the value is not yet defined.
   * Written from the standard definitions.
   */

  function sma(values, period) {
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function ema(values, period) {
    const out = new Array(values.length).fill(null);
    if (!values.length) return out;
    const k = 2 / (period + 1);
    let prev = null;
    for (let i = 0; i < values.length; i++) {
      if (i === period - 1) {
        /* seed with the SMA of the first window, the standard convention */
        let sum = 0;
        for (let j = 0; j < period; j++) sum += values[j];
        prev = sum / period;
        out[i] = prev;
      } else if (i >= period) {
        prev = values[i] * k + prev * (1 - k);
        out[i] = prev;
      }
    }
    return out;
  }

  /* Wilder's RSI. */
  function rsi(values, period) {
    const p = period || 14;
    const out = new Array(values.length).fill(null);
    if (values.length <= p) return out;
    let gain = 0, loss = 0;
    for (let i = 1; i <= p; i++) {
      const diff = values[i] - values[i - 1];
      if (diff >= 0) gain += diff; else loss -= diff;
    }
    let avgGain = gain / p, avgLoss = loss / p;
    out[p] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
    for (let i = p + 1; i < values.length; i++) {
      const diff = values[i] - values[i - 1];
      const up = diff > 0 ? diff : 0;
      const down = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (p - 1) + up) / p;
      avgLoss = (avgLoss * (p - 1) + down) / p;
      out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
    }
    return out;
  }

  function macd(values, fast, slow, signal) {
    const f = fast || 12, s = slow || 26, sig = signal || 9;
    const emaFast = ema(values, f), emaSlow = ema(values, s);
    const line = values.map((_, i) => (emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null));
    /* the signal line is an EMA of the defined part of the MACD line only */
    const firstDefined = line.findIndex(v => v != null);
    const compact = firstDefined === -1 ? [] : line.slice(firstDefined);
    const sigCompact = ema(compact, sig);
    const signalLine = new Array(values.length).fill(null);
    if (firstDefined !== -1) for (let i = 0; i < sigCompact.length; i++) signalLine[firstDefined + i] = sigCompact[i];
    const histogram = line.map((v, i) => (v != null && signalLine[i] != null ? v - signalLine[i] : null));
    return { line, signal: signalLine, histogram };
  }

  /* Session-anchored VWAP: UTC day for intraday, UTC calendar month for daily+ timeframes. */
  function vwap(candles) {
    const out = new Array(candles.length).fill(null);
    if (!candles || !candles.length) return out;
    let stepMs = 0;
    if (candles.length > 1) {
      const diffs = [];
      const from = Math.max(1, candles.length - 40);
      for (let i = from; i < candles.length; i++) {
        const dt = Number(candles[i].time) - Number(candles[i - 1].time);
        if (Number.isFinite(dt) && dt > 0) diffs.push(dt);
      }
      if (diffs.length) {
        diffs.sort((a, b) => a - b);
        stepMs = diffs[Math.floor(diffs.length / 2)];
      }
    }
    const isDailyOrHigher = stepMs >= 86400000;
    let cumPV = 0, cumV = 0, bucket = null;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const t = Number(c.time);
      let b;
      if (isDailyOrHigher) {
        const d = new Date(t);
        b = d.getUTCFullYear() * 12 + d.getUTCMonth();
      } else {
        b = Math.floor(t / 86400000);
      }
      if (b !== bucket) { bucket = b; cumPV = 0; cumV = 0; }
      const typical = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
      const vol = Number(c.vol) || 0;
      cumPV += typical * vol;
      cumV += vol;
      out[i] = cumV > 0 ? cumPV / cumV : typical;
    }
    return out;
  }

  function bollinger(values, period, mult) {
    const p = period || 20, m = mult || 2;
    const middle = sma(values, p);
    const upper = new Array(values.length).fill(null);
    const lower = new Array(values.length).fill(null);
    for (let i = p - 1; i < values.length; i++) {
      const slice = values.slice(i - p + 1, i + 1);
      const mean = middle[i];
      const variance = slice.reduce((sum, v) => sum + (v - mean) ** 2, 0) / p;
      const sd = Math.sqrt(variance);
      upper[i] = mean + m * sd;
      lower[i] = mean - m * sd;
    }
    return { middle, upper, lower };
  }

  /* Average True Range — used by the stop-distance logic. */
  function atr(candles, period) {
    const p = period || 14;
    const out = new Array(candles.length).fill(null);
    if (candles.length <= p) return out;
    const tr = candles.map((c, i) => {
      if (i === 0) return Number(c.high) - Number(c.low);
      const prevClose = Number(candles[i - 1].close);
      return Math.max(
        Number(c.high) - Number(c.low),
        Math.abs(Number(c.high) - prevClose),
        Math.abs(Number(c.low) - prevClose),
      );
    });
    let sum = 0;
    for (let i = 1; i <= p; i++) sum += tr[i];
    let prev = sum / p;
    out[p] = prev;
    for (let i = p + 1; i < candles.length; i++) {
      prev = (prev * (p - 1) + tr[i]) / p;
      out[i] = prev;
    }
    return out;
  }

  /* Compute the full indicator set for a series. Shape is stable so the worker and the
   * main thread can both produce it. */
  function computeAll(candles, options) {
    const opts = options || {};
    const series2 = sanitize(candles);
    const closes = series2.map(c => Number(c.close));
    const macdResult = macd(closes, opts.macdFast, opts.macdSlow, opts.macdSignal);
    return {
      sma20: sma(closes, 20),
      sma50: sma(closes, 50),
      sma200: sma(closes, 200),
      ema21: ema(closes, 21),
      ema50: ema(closes, 50),
      vwap: vwap(series2),
      bollinger: bollinger(closes, opts.bollingerPeriod || 20, opts.bollingerMult || 2),
      rsi14: rsi(closes, 14),
      macd: macdResult,
      atr14: atr(series2, 14),
    };
  }

  /* ------------------------------------------------------------------ rendering */

  /* The chart library rejects a series with a repeated or out-of-order timestamp, and a
   * mixed symbol history (which market-core can hold while a switch is in flight) would
   * price a 470 candle next to a 104,000 one. `sanitize` keeps only finite candles, sorts
   * by time, drops duplicates and trims an obviously discontinuous prefix. */
  function sanitize(candles) {
    const rows = (candles || [])
      .map(c => ({
        time: Number(c.time),
        open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close),
        vol: Number(c.vol),
      }))
      .filter(c => [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite));
    rows.sort((a, b) => a.time - b.time);
    const dedup = [];
    for (const row of rows) {
      if (dedup.length && row.time <= dedup[dedup.length - 1].time) continue;
      dedup.push(row);
    }
    /* Trim a stale prefix: walk back from the newest candle while the previous one is
     * within 48x of the median step (tolerating exchange maintenance gaps while catching
     * stale prefixes and symbol switches). */
    if (dedup.length > 8) {
      const steps = [];
      for (let i = Math.max(1, dedup.length - 40); i < dedup.length; i++) steps.push(dedup[i].time - dedup[i - 1].time);
      steps.sort((a, b) => a - b);
      const step = steps[Math.floor(steps.length / 2)] || 0;
      if (step > 0) {
        let cut = 0;
        for (let i = dedup.length - 1; i > 0; i--) {
          /* A symbol switch can leave the time axis continuous (both series are 1h) while
           * the price jumps by orders of magnitude, so the transition is detected on both
           * the time step and the close-to-close ratio. */
          const gap = dedup[i].time - dedup[i - 1].time > step * 48;
          const prev = dedup[i - 1].close;
          const curr = dedup[i].close;
          const jump = prev > 0 && (curr <= 0 || Math.max(curr, prev) / Math.min(curr, prev) > 2.5);
          if (gap || jump) { cut = i; break; }
        }
        if (cut > 0) dedup.splice(0, cut);
      }
    }
    return dedup;
  }

  /* Convert our candle shape to the chart library's shape (seconds, not ms). */
  function toBars(candles) {
    return sanitize(candles).map(c => ({
      time: Math.floor(c.time / 1000),
      open: c.open, high: c.high, low: c.low, close: c.close,
    }));
  }

  const INDICATOR_DEFS = [
    { key: 'sma50', label: 'SMA 50', kind: 'line', color: '#60A5FA', lightColor: '#1D4ED8' },
    { key: 'sma200', label: 'SMA 200', kind: 'line', color: '#F472B6', lightColor: '#BE185D' },
    { key: 'ema21', label: 'EMA 21', kind: 'line', color: '#F59E0B', lightColor: '#B45309' },
    { key: 'ema50', label: 'EMA 50', kind: 'line', color: '#A855F7', lightColor: '#7E22CE' },
    { key: 'vwap', label: 'VWAP', kind: 'line', color: '#38BDF8', lightColor: '#0369A1' },
    { key: 'bollingerUpper', label: 'BB Upper', kind: 'line', color: 'rgba(148,163,184,.78)', lightColor: 'rgba(71,85,105,.82)' },
    { key: 'bollingerMiddle', label: 'BB Basis', kind: 'line', color: '#CBD5E1', lightColor: '#475569', lineStyle: 2 },
    { key: 'bollingerLower', label: 'BB Lower', kind: 'line', color: 'rgba(148,163,184,.78)', lightColor: 'rgba(71,85,105,.82)' },
    { key: 'rsi14', label: 'RSI 14', kind: 'pane', color: '#C4A7FF', lightColor: '#6D28D9' },
    { key: 'macd', label: 'MACD', kind: 'pane', color: '#60A5FA', lightColor: '#1D4ED8', signalColor: '#F59E0B', lightSignalColor: '#B45309' },
  ];

  function resolvePriceFormat(price) {
    let setting = 'auto';
    if (typeof document !== 'undefined') {
      const el = document.getElementById('precision-setting');
      if (el && el.value) setting = el.value;
    }
    const parsed = Number(setting);
    let precision;
    if (setting !== 'auto' && Number.isInteger(parsed) && parsed >= 0 && parsed <= 10) {
      precision = parsed;
    } else {
      const p = Math.abs(Number(price));
      if (!Number.isFinite(p) || p === 0) precision = 2;
      else if (p >= 10) precision = 2;
      else if (p >= 1) precision = 3;
      else if (p >= 0.1) precision = 4;
      else if (p >= 0.01) precision = 5;
      else if (p >= 0.001) precision = 6;
      else precision = 8;
    }
    return {
      type: 'price',
      precision,
      minMove: Number(Math.pow(10, -precision).toFixed(precision)),
    };
  }

  function resolveMacdPriceFormat(ind, fallbackPrice) {
    let maxAbs = 0;
    if (ind && ind.macd) {
      for (const arr of [ind.macd.line, ind.macd.signal, ind.macd.histogram]) {
        if (!arr) continue;
        for (const v of arr) {
          if (v != null && Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
        }
      }
    }
    const ref = maxAbs > 0 ? maxAbs : Math.abs(Number(fallbackPrice)) * 0.02;
    let precision = 2;
    if (ref > 0) {
      if (ref >= 10) precision = 2;
      else if (ref >= 1) precision = 3;
      else if (ref >= 0.1) precision = 4;
      else if (ref >= 0.01) precision = 5;
      else if (ref >= 0.001) precision = 6;
      else if (ref >= 0.0001) precision = 7;
      else if (ref >= 0.00001) precision = 8;
      else precision = 9;
    }
    return {
      type: 'price',
      precision,
      minMove: Number(Math.pow(10, -precision).toFixed(precision)),
    };
  }

  /* Create a chart inside `container`. Returns a controller with an update API so the
   * caller never touches the library directly. */
  function create(container, options) {
    const opts = options || {};
    const lib = (typeof globalThis !== 'undefined' && globalThis.LightweightCharts) || null;
    if (!lib) return null;

    const isDark = opts.isDark !== false;
    const palette = opts.palette || {};
    const theme = {
      bg: palette.bg || (isDark ? '#121210' : '#FFFFFF'),
      text: palette.text || (isDark ? '#c9c7c3' : '#545047'),
      grid: palette.grid || (isDark ? 'rgba(244,239,230,.08)' : 'rgba(16,43,78,.10)'),
      border: palette.border || (isDark ? 'rgba(244,239,230,.16)' : 'rgba(16,43,78,.18)'),
      bullish: palette.bullish || '#089981',
      bearish: palette.bearish || '#F23645',
      crosshairLabel: isDark ? '#2563EB' : '#1D4ED8',
    };

    const chart = lib.createChart(container, {
      layout: {
        background: { type: lib.ColorType ? lib.ColorType.Solid : 'solid', color: theme.bg },
        textColor: theme.text,
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: 11,
        attributionLogo: true,
      },
      grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
      rightPriceScale: { borderColor: theme.border, scaleMargins: { top: 0.08, bottom: 0.26 } },
      timeScale: {
        borderColor: theme.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
        fixLeftEdge: true,
        lockVisibleTimeRangeOnResize: false,
      },
      crosshair: {
        mode: lib.CrosshairMode ? lib.CrosshairMode.Normal : 0,
        vertLine: { color: theme.border, width: 1, style: 3, labelBackgroundColor: theme.crosshairLabel },
        horzLine: { color: theme.border, width: 1, style: 3, labelBackgroundColor: theme.crosshairLabel },
      },
      handleScale: { axisPressedMouseMove: true },
      handleScroll: { mouseWheel: true, pressedMouseMove: true },
      autoSize: true,
    });

    /* panes: index 0 is price, 1 is volume, 2 is RSI, 3 is MACD (created lazily) */
    const series = {};
    series.candles = chart.addSeries(lib.CandlestickSeries, {
      upColor: theme.bullish, downColor: theme.bearish,
      borderUpColor: theme.bullish, borderDownColor: theme.bearish,
      wickUpColor: theme.bullish, wickDownColor: theme.bearish,
      priceLineVisible: true, lastValueVisible: true,
    });
    series.volume = chart.addSeries(lib.HistogramSeries, {
      priceFormat: { type: 'volume' }, priceScaleId: 'volume', lastValueVisible: false, priceLineVisible: false,
    });
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    const lines = {};
    for (const def of INDICATOR_DEFS.filter(d => d.kind === 'line')) {
      lines[def.key] = chart.addSeries(lib.LineSeries, {
        color: isDark ? def.color : (def.lightColor || def.color),
        lineWidth: 1,
        lineStyle: def.lineStyle || 0,
        priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false, visible: false,
      });
    }

    let rsiSeries = null, rsiPane = null;
    let macdLine = null, macdSignal = null, macdHist = null, macdPane = null;

    /* Indicator panes share the lower third of the chart: with two open, each gets
     * half, so neither pane can squeeze the price panel away. */
    function paneHeight() {
      const total = container.clientHeight || 420;
      const open = (rsiSeries ? 1 : 0) + (macdLine ? 1 : 0) + 1;
      return Math.max(64, Math.min(120, Math.floor((total * 0.34) / open)));
    }
    function rsiPaneHeight() { return paneHeight(); }
    function resizePanes() {
      try { if (rsiPane) rsiPane.setHeight(rsiPaneHeight()); } catch { /* ignore */ }
      try { if (macdPane) macdPane.setHeight(paneHeight()); } catch { /* ignore */ }
    }

    function ensureRsi() {
      if (rsiSeries) return;
      rsiPane = chart.addPane();
      rsiSeries = chart.addSeries(lib.LineSeries, {
        color: state.isDark ? '#C4A7FF' : '#6D28D9',
        lineWidth: 1, priceLineVisible: false, lastValueVisible: true, priceScaleId: 'right',
      }, rsiPane.paneIndex());
      rsiSeries.createPriceLine({ price: 70, color: 'rgba(248,113,113,.45)', lineWidth: 1, lineStyle: 3, axisLabelVisible: false });
      rsiSeries.createPriceLine({ price: 30, color: 'rgba(8,153,129,.45)', lineWidth: 1, lineStyle: 3, axisLabelVisible: false });
      rsiPane.setHeight(rsiPaneHeight());
    }
    function dropRsi() {
      if (!rsiSeries && !rsiPane) return;
      if (typeof chart.removePane === 'function') {
        if (rsiSeries && typeof chart.removeSeries === 'function') {
          try { chart.removeSeries(rsiSeries); } catch { /* ignore */ }
        }
        if (rsiPane) {
          try {
            const idx = typeof rsiPane.paneIndex === 'function' ? rsiPane.paneIndex() : -1;
            if (idx > 0) chart.removePane(idx);
          } catch { /* ignore */ }
        }
        rsiSeries = null;
        rsiPane = null;
      } else {
        if (rsiSeries) rsiSeries.applyOptions({ visible: false });
        try { if (rsiPane && typeof rsiPane.setHeight === 'function') rsiPane.setHeight(0); } catch { /* ignore */ }
      }
    }
    function ensureMacd() {
      if (macdLine) return;
      macdPane = chart.addPane();
      const macdFmt = state.macdPriceFormat || { type: 'price', precision: 2, minMove: 0.01 };
      macdHist = chart.addSeries(lib.HistogramSeries, { priceFormat: macdFmt, priceLineVisible: false, lastValueVisible: false }, macdPane.paneIndex());
      macdLine = chart.addSeries(lib.LineSeries, { color: state.isDark ? '#60A5FA' : '#1D4ED8', priceFormat: macdFmt, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, macdPane.paneIndex());
      macdSignal = chart.addSeries(lib.LineSeries, { color: state.isDark ? '#F59E0B' : '#B45309', priceFormat: macdFmt, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, macdPane.paneIndex());
      macdPane.setHeight(paneHeight());
    }
    function dropMacd() {
      if (!macdLine && !macdPane) return;
      if (typeof chart.removePane === 'function') {
        for (const s of [macdHist, macdLine, macdSignal]) {
          if (s && typeof chart.removeSeries === 'function') {
            try { chart.removeSeries(s); } catch { /* ignore */ }
          }
        }
        if (macdPane) {
          try {
            const idx = typeof macdPane.paneIndex === 'function' ? macdPane.paneIndex() : -1;
            if (idx > 0) chart.removePane(idx);
          } catch { /* ignore */ }
        }
        macdHist = null;
        macdLine = null;
        macdSignal = null;
        macdPane = null;
      } else {
        if (macdLine) macdLine.applyOptions({ visible: false });
        if (macdSignal) macdSignal.applyOptions({ visible: false });
        if (macdHist) macdHist.applyOptions({ visible: false });
        try { if (macdPane && typeof macdPane.setHeight === 'function') macdPane.setHeight(0); } catch { /* ignore */ }
      }
    }

    const state = {
      candles: [], indicators: null, active: {}, legend: null, isDark: opts.isDark !== false,
      lastCrosshair: null, priceFormat: null, macdPriceFormat: null,
    };

    function legendValue(key, index) {
      const ind = state.indicators;
      if (!ind || index == null) return null;
      switch (key) {
        case 'sma50': return ind.sma50[index];
        case 'sma200': return ind.sma200[index];
        case 'ema21': return ind.ema21[index];
        case 'ema50': return ind.ema50[index];
        case 'vwap': return ind.vwap[index];
        case 'bollingerUpper': return ind.bollinger.upper[index];
        case 'bollingerMiddle': return ind.bollinger.middle[index];
        case 'bollingerLower': return ind.bollinger.lower[index];
        case 'rsi14': return ind.rsi14[index];
        case 'macd': return ind.macd.line[index];
        default: return null;
      }
    }

    function paintLegend() {
      if (!state.legend) return;
      if (!state.candles.length) {
        state.legend.textContent = 'Waiting for candle history…';
        return;
      }
      const clock = state.candles.map(c => Math.floor(Number(c.time) / 1000));
      let index = state.lastCrosshair == null ? state.candles.length - 1 : clock.indexOf(state.lastCrosshair);
      if (index < 0) index = state.candles.length - 1;
      const candle = state.candles[index];
      if (!candle) { state.legend.textContent = 'Waiting for candle history…'; return; }
      const digits = state.priceFormat ? state.priceFormat.precision : 2;
      const fmt = n => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US', { maximumFractionDigits: digits }) : '—');
      const fmtSigned = (n, d) => {
        const num = Number(n);
        if (!Number.isFinite(num)) return '—';
        const formatted = Math.abs(num).toLocaleString('en-US', { maximumFractionDigits: d });
        return (num >= 0 ? '+' : '-') + formatted;
      };
      const fmtVol = n => {
        const v = Number(n);
        if (!Number.isFinite(v)) return '—';
        if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
        if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
        if (v >= 1e3) return (v / 1e3).toFixed(2) + 'K';
        return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
      };
      const when = new Date(Number(candle.time)).toISOString().replace('T', ' ').slice(0, 16);
      const parts = [
        `<span class="bp-leg-ohlc"><b>${when} UTC</b> · O <b>${fmt(candle.open)}</b> · H <b>${fmt(candle.high)}</b> · L <b>${fmt(candle.low)}</b> · C <b>${fmt(candle.close)}</b> · V <b>${fmtVol(candle.vol)}</b></span>`
      ];
      for (const def of INDICATOR_DEFS) {
        const groupKey = (def.key === 'bollingerUpper' || def.key === 'bollingerMiddle' || def.key === 'bollingerLower') ? 'bollinger' : def.key;
        const isRsi = def.key === 'rsi14';
        const active = state.active[def.key] || state.active[groupKey] || (isRsi && state.active.rsi);
        if (!active) continue;
        const value = legendValue(def.key, index);
        if (value == null) continue;
        const dotColor = state.isDark ? def.color : (def.lightColor || def.color);
        if (isRsi) {
          const rsiNum = Number(value);
          const tag = rsiNum >= 70 ? 'Overbought' : rsiNum <= 30 ? 'Oversold' : 'Neutral';
          const tagCls = rsiNum >= 70 ? 'is-bear' : rsiNum <= 30 ? 'is-bull' : 'is-neutral';
          parts.push(`<span class="bp-leg-pill"><i class="bp-leg-dot" style="background:${dotColor}" aria-hidden="true"></i>${def.label} <b>${rsiNum.toFixed(1)}</b><em class="bp-leg-tag ${tagCls}">${tag}</em></span>`);
        } else if (def.key === 'macd') {
          const ind = state.indicators;
          const sigVal = ind && ind.macd ? ind.macd.signal[index] : null;
          const histVal = ind && ind.macd ? ind.macd.histogram[index] : null;
          const mDigits = Math.max(2, state.macdPriceFormat ? state.macdPriceFormat.precision : 2);
          const sigColor = state.isDark ? (def.signalColor || '#F59E0B') : (def.lightSignalColor || '#B45309');
          const bullish = Number.isFinite(Number(histVal)) ? Number(histVal) >= 0 : (Number.isFinite(Number(sigVal)) ? Number(value) >= Number(sigVal) : Number(value) >= 0);
          const bias = bullish ? 'Bullish' : 'Bearish';
          const biasCls = bullish ? 'is-bull' : 'is-bear';
          parts.push(
            `<span class="bp-leg-pill"><i class="bp-leg-dot" style="background:${dotColor}" aria-hidden="true"></i>MACD <b>${fmtSigned(value, mDigits)}</b>`
            + (sigVal != null ? ` <i class="bp-leg-dot" style="background:${sigColor}" aria-hidden="true"></i>Sig <b>${fmtSigned(sigVal, mDigits)}</b>` : '')
            + (histVal != null ? ` Hist <b>${fmtSigned(histVal, mDigits)}</b>` : '')
            + `<em class="bp-leg-tag ${biasCls}">${bias}</em></span>`
          );
        } else {
          parts.push(`<span class="bp-leg-pill"><i class="bp-leg-dot" style="background:${dotColor}" aria-hidden="true"></i>${def.label} <b>${fmt(value)}</b></span>`);
        }
      }
      state.legend.innerHTML = parts.join('');
    }

    let pendingFit = false;
    let isProgrammaticRange = false;
    let hasUserZoomedOrPanned = false;
    let userGestureActive = false;
    let lastUserGestureAt = 0;
    let fitTimer = null;
    let programmaticTimer = null;
    let resizeObs = null;
    let resizeTimer = null;
    let destroyed = false;

    function scheduleFrame(fn) {
      if (typeof requestAnimationFrame === 'function') {
        return { id: requestAnimationFrame(fn), raf: true };
      }
      return { id: setTimeout(fn, 0), raf: false };
    }
    function cancelFrame(handle) {
      if (!handle) return;
      if (handle.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle.id);
      else clearTimeout(handle.id);
    }

    function fit() {
      if (destroyed) return;
      hasUserZoomedOrPanned = false;
      pendingFit = true;
      isProgrammaticRange = true;
      cancelFrame(fitTimer);
      cancelFrame(programmaticTimer);
      programmaticTimer = null;
      try { chart.timeScale().fitContent(); } catch { /* ignore */ }
      fitTimer = scheduleFrame(() => {
        fitTimer = null;
        pendingFit = false;
        isProgrammaticRange = false;
      });
    }

    function applyLogicalRange(range) {
      if (destroyed || !range) return;
      isProgrammaticRange = true;
      cancelFrame(programmaticTimer);
      try { chart.timeScale().setVisibleLogicalRange(range); } catch { /* ignore */ }
      programmaticTimer = scheduleFrame(() => {
        programmaticTimer = null;
        isProgrammaticRange = false;
      });
    }

    function clearIndicatorSeries() {
      for (const def of INDICATOR_DEFS.filter(d => d.kind === 'line')) {
        if (lines[def.key]) lines[def.key].setData([]);
      }
      if (rsiSeries) rsiSeries.setData([]);
      if (macdLine) macdLine.setData([]);
      if (macdSignal) macdSignal.setData([]);
      if (macdHist) macdHist.setData([]);
    }

    const onCrosshairMove = param => {
      if (destroyed) return;
      state.lastCrosshair = param && param.time != null ? param.time : null;
      paintLegend();
    };
    chart.subscribeCrosshairMove(onCrosshairMove);

    const onLogicalRangeChange = () => {
      if (destroyed) return;
      if (isProgrammaticRange || pendingFit) return;
      if (userGestureActive || (Date.now() - lastUserGestureAt) < 350) {
        hasUserZoomedOrPanned = true;
      }
    };
    const timeScaleApi = chart.timeScale();
    if (timeScaleApi && typeof timeScaleApi.subscribeVisibleLogicalRangeChange === 'function') {
      timeScaleApi.subscribeVisibleLogicalRangeChange(onLogicalRangeChange);
    }

    const markUserGestureStart = () => {
      userGestureActive = true;
      lastUserGestureAt = Date.now();
      if (pendingFit) {
        pendingFit = false;
        isProgrammaticRange = false;
        cancelFrame(fitTimer);
        fitTimer = null;
      }
    };
    const markUserGestureEnd = () => {
      userGestureActive = false;
      lastUserGestureAt = Date.now();
    };
    const markUserWheel = () => {
      lastUserGestureAt = Date.now();
      if (pendingFit) {
        pendingFit = false;
        isProgrammaticRange = false;
        cancelFrame(fitTimer);
        fitTimer = null;
      }
    };
    if (container && typeof container.addEventListener === 'function') {
      container.addEventListener('pointerdown', markUserGestureStart, { passive: true });
      container.addEventListener('touchstart', markUserGestureStart, { passive: true });
      container.addEventListener('wheel', markUserWheel, { passive: true });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pointerup', markUserGestureEnd, { passive: true });
      window.addEventListener('pointercancel', markUserGestureEnd, { passive: true });
      window.addEventListener('touchend', markUserGestureEnd, { passive: true });
    }

    if (typeof ResizeObserver === 'function' && container) {
      resizeObs = new ResizeObserver(() => {
        if (destroyed || resizeTimer) return;
        resizeTimer = scheduleFrame(() => {
          resizeTimer = null;
          if (!destroyed) api.resize();
        });
      });
      try { resizeObs.observe(container); } catch { /* ignore */ }
    }

    function populateIndicators() {
      const clean = state.candles;
      const ind = state.indicators;
      if (!ind || !clean.length) return;
      const toLine = arr => (arr || []).map((value, i) => (value == null || !clean[i] ? null : { time: Math.floor(clean[i].time / 1000), value })).filter(Boolean);
      for (const def of INDICATOR_DEFS.filter(d => d.kind === 'line')) {
        const values = def.key === 'bollingerUpper' ? ind.bollinger && ind.bollinger.upper
          : def.key === 'bollingerMiddle' ? ind.bollinger && ind.bollinger.middle
            : def.key === 'bollingerLower' ? ind.bollinger && ind.bollinger.lower
              : ind[def.key];
        if (values && lines[def.key]) lines[def.key].setData(toLine(values));
      }
      if (state.active.rsi || state.active.rsi14) {
        ensureRsi();
        if (rsiSeries) rsiSeries.setData(toLine(ind.rsi14));
      }
      if (state.active.macd) {
        ensureMacd();
        if (state.macdPriceFormat) {
          if (macdLine) macdLine.applyOptions({ priceFormat: state.macdPriceFormat });
          if (macdSignal) macdSignal.applyOptions({ priceFormat: state.macdPriceFormat });
          if (macdHist) macdHist.applyOptions({ priceFormat: state.macdPriceFormat });
        }
        if (macdLine) macdLine.setData(toLine(ind.macd.line));
        if (macdSignal) macdSignal.setData(toLine(ind.macd.signal));
        if (macdHist) {
          macdHist.setData((ind.macd.histogram || []).map((value, i) => (value == null || !clean[i] ? null : {
            time: Math.floor(clean[i].time / 1000),
            value,
            color: value >= 0 ? theme.bullish + '77' : theme.bearish + '77',
          })).filter(Boolean));
        }
      }
    }

    const api = {
      chart,
      setData(candles, indicators, options) {
        if (destroyed) return;
        const optsArg = options || {};
        const preserveRange = !!optsArg.preserveRange;
        const prevLen = state.candles.length;
        let savedRange = null;
        if (preserveRange && prevLen > 0 && !pendingFit) {
          try { savedRange = chart.timeScale().getVisibleLogicalRange(); } catch { /* ignore */ }
        }
        const clean = sanitize(candles);
        if (!clean.length || !preserveRange) {
          savedRange = null;
          hasUserZoomedOrPanned = false;
          lastUserGestureAt = 0;
        }
        if (!clean.length) {
          state.candles = [];
          state.indicators = null;
          state.lastCrosshair = null;
          pendingFit = false;
          isProgrammaticRange = false;
          cancelFrame(fitTimer);
          cancelFrame(programmaticTimer);
          fitTimer = null;
          programmaticTimer = null;
          series.candles.setData([]);
          series.volume.setData([]);
          clearIndicatorSeries();
          paintLegend();
          return;
        }
        /* Indicators computed by the caller may be aligned to the raw series; if so they
         * would be off by the candles that sanitize dropped, so recompute here. */
        let ind = indicators || null;
        if (ind && typeof computeAll === 'function' && (!ind.sma50 || ind.sma50.length !== clean.length)) {
          ind = computeAll(clean);
        }
        state.candles = clean;
        state.indicators = ind;
        if (!preserveRange) state.lastCrosshair = null;
        const lastClose = clean[clean.length - 1].close;
        const priceFormat = resolvePriceFormat(lastClose);
        state.priceFormat = priceFormat;
        state.macdPriceFormat = resolveMacdPriceFormat(ind, lastClose);
        series.candles.applyOptions({ priceFormat });
        for (const def of INDICATOR_DEFS.filter(d => d.kind === 'line')) {
          if (lines[def.key]) lines[def.key].applyOptions({ priceFormat });
        }
        series.candles.setData(clean.map(c => ({
          time: Math.floor(c.time / 1000), open: c.open, high: c.high, low: c.low, close: c.close,
        })));
        series.volume.setData(clean.map(c => ({
          time: Math.floor(c.time / 1000),
          value: c.vol || 0,
          color: c.close >= c.open ? theme.bullish + '55' : theme.bearish + '55',
        })));
        if (ind) {
          populateIndicators();
        } else if (!preserveRange || Math.abs(clean.length - prevLen) > 5) {
          clearIndicatorSeries();
        }
        const validSavedRange = !!(
          preserveRange
          && !pendingFit
          && prevLen > 0
          && Math.abs(clean.length - prevLen) <= 5
          && savedRange
          && Number.isFinite(savedRange.from)
          && Number.isFinite(savedRange.to)
          && savedRange.to > savedRange.from
          && savedRange.from >= -0.5
          && savedRange.to <= clean.length + 10
        );
        if (validSavedRange) {
          applyLogicalRange(savedRange);
        } else {
          fit();
        }
        paintLegend();
      },
      setIndicators(indicators) {
        if (destroyed) return;
        const clean = state.candles;
        if (!clean.length) {
          state.indicators = null;
          clearIndicatorSeries();
          paintLegend();
          return;
        }
        let ind = indicators || null;
        if (ind && typeof computeAll === 'function' && (!ind.sma50 || ind.sma50.length !== clean.length)) {
          ind = computeAll(clean);
        }
        state.indicators = ind;
        const lastClose = clean[clean.length - 1].close;
        state.macdPriceFormat = resolveMacdPriceFormat(ind, lastClose);
        if (ind) {
          populateIndicators();
        } else {
          clearIndicatorSeries();
        }
        resizePanes();
        paintLegend();
      },
      toggle(key, on) {
        if (destroyed) return;
        /* `rsi14` is the indicator key, `rsi` the legacy alias; accept both. */
        const k = key === 'rsi14' ? 'rsi' : key;
        const enabled = !!on;
        let visibleRange = null;
        if (!pendingFit && state.candles.length) {
          try { visibleRange = chart.timeScale().getVisibleLogicalRange(); } catch { /* ignore */ }
        }
        state.active[key] = enabled;
        state.active[k] = enabled;
        if (k === 'rsi') {
          if (enabled) {
            ensureRsi();
            if (rsiSeries) rsiSeries.applyOptions({ visible: true });
          } else {
            dropRsi();
          }
        } else if (k === 'macd') {
          if (enabled) {
            ensureMacd();
            if (macdLine) {
              macdLine.applyOptions({ visible: true });
              macdSignal.applyOptions({ visible: true });
              macdHist.applyOptions({ visible: true });
            }
          } else {
            dropMacd();
          }
        } else if (k === 'bollinger') {
          state.active.bollingerUpper = enabled;
          state.active.bollingerMiddle = enabled;
          state.active.bollingerLower = enabled;
          if (lines.bollingerUpper) lines.bollingerUpper.applyOptions({ visible: enabled });
          if (lines.bollingerMiddle) lines.bollingerMiddle.applyOptions({ visible: enabled });
          if (lines.bollingerLower) lines.bollingerLower.applyOptions({ visible: enabled });
        } else if (lines[k]) {
          lines[k].applyOptions({ visible: enabled });
        }
        if (state.indicators) populateIndicators();
        resizePanes();
        if (pendingFit) {
          fit();
        } else if (
          visibleRange
          && Number.isFinite(visibleRange.from)
          && Number.isFinite(visibleRange.to)
          && visibleRange.to > visibleRange.from
        ) {
          applyLogicalRange(visibleRange);
        }
        paintLegend();
      },
      active() { return Object.assign({}, state.active); },
      /* Trade levels drawn on the price pane: entry, stop, targets. */
      setLevels(levels) {
        if (destroyed) return;
        if (api._priceLines) api._priceLines.forEach(line => { try { series.candles.removePriceLine(line); } catch { /* noop */ } });
        api._priceLines = [];
        for (const level of levels || []) {
          if (!Number.isFinite(Number(level.price))) continue;
          const line = series.candles.createPriceLine({
            price: Number(level.price),
            color: level.color || theme.bullish,
            lineWidth: 1,
            lineStyle: level.dashed === false ? 0 : 2,
            axisLabelVisible: true,
            title: level.label || '',
          });
          api._priceLines.push(line);
        }
      },
      setLegend(el) { state.legend = el; paintLegend(); },
      setTheme(isDark, nextPalette) {
        if (destroyed) return;
        const dark = isDark !== false;
        state.isDark = dark;
        const p = nextPalette || {};
        const t = {
          bg: p.bg || (dark ? '#121210' : '#FFFFFF'),
          text: p.text || (dark ? '#c9c7c3' : '#545047'),
          grid: p.grid || (dark ? 'rgba(244,239,230,.08)' : 'rgba(16,43,78,.10)'),
          border: p.border || (dark ? 'rgba(244,239,230,.16)' : 'rgba(16,43,78,.18)'),
          crosshairLabel: dark ? '#2563EB' : '#1D4ED8',
        };
        chart.applyOptions({
          layout: {
            background: { type: lib.ColorType ? lib.ColorType.Solid : 'solid', color: t.bg },
            textColor: t.text,
          },
          grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
          rightPriceScale: { borderColor: t.border },
          timeScale: { borderColor: t.border },
          crosshair: {
            vertLine: { color: t.border, labelBackgroundColor: t.crosshairLabel },
            horzLine: { color: t.border, labelBackgroundColor: t.crosshairLabel },
          },
        });
        for (const def of INDICATOR_DEFS.filter(d => d.kind === 'line')) {
          if (lines[def.key]) {
            lines[def.key].applyOptions({ color: dark ? def.color : (def.lightColor || def.color) });
          }
        }
        if (rsiSeries) rsiSeries.applyOptions({ color: dark ? '#C4A7FF' : '#6D28D9' });
        if (macdLine) macdLine.applyOptions({ color: dark ? '#60A5FA' : '#1D4ED8' });
        if (macdSignal) macdSignal.applyOptions({ color: dark ? '#F59E0B' : '#B45309' });
      },
      fit,
      resize() {
        if (destroyed) return;
        resizePanes();
        if (!hasUserZoomedOrPanned && state.candles.length) {
          fit();
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        cancelFrame(fitTimer);
        cancelFrame(programmaticTimer);
        cancelFrame(resizeTimer);
        fitTimer = null;
        programmaticTimer = null;
        resizeTimer = null;
        if (resizeObs) {
          try { resizeObs.disconnect(); } catch { /* noop */ }
          resizeObs = null;
        }
        if (container && typeof container.removeEventListener === 'function') {
          container.removeEventListener('pointerdown', markUserGestureStart);
          container.removeEventListener('touchstart', markUserGestureStart);
          container.removeEventListener('wheel', markUserWheel);
        }
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('pointerup', markUserGestureEnd);
          window.removeEventListener('pointercancel', markUserGestureEnd);
          window.removeEventListener('touchend', markUserGestureEnd);
        }
        try { chart.unsubscribeCrosshairMove?.(onCrosshairMove); } catch { /* noop */ }
        try { timeScaleApi?.unsubscribeVisibleLogicalRangeChange?.(onLogicalRangeChange); } catch { /* noop */ }
        try { chart.remove(); } catch { /* noop */ }
      },
    };
    return api;
  }

  return {
    sma, ema, rsi, macd, vwap, bollinger, atr,
    computeAll, toBars, create, INDICATOR_DEFS,
  };
});
