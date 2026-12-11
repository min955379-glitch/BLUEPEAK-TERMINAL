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
    out[p] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    for (let i = p + 1; i < values.length; i++) {
      const diff = values[i] - values[i - 1];
      const up = diff > 0 ? diff : 0;
      const down = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (p - 1) + up) / p;
      avgLoss = (avgLoss * (p - 1) + down) / p;
      out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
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

  /* Session-anchored VWAP (UTC day). */
  function vwap(candles) {
    const out = new Array(candles.length).fill(null);
    let cumPV = 0, cumV = 0, day = null;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const d = Math.floor(Number(c.time) / 86400000);
      if (d !== day) { day = d; cumPV = 0; cumV = 0; }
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
     * within 1.6x of the median step (a symbol switch leaves a much larger jump). */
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
          const gap = dedup[i].time - dedup[i - 1].time > step * 1.6;
          const prev = dedup[i - 1].close;
          const jump = prev > 0 && (dedup[i].close / prev > 3 || dedup[i].close / prev < 1 / 3);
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
    { key: 'sma50', label: 'SMA 50', kind: 'line', color: '#60A5FA' },
    { key: 'sma200', label: 'SMA 200', kind: 'line', color: '#C084FC' },
    { key: 'ema21', label: 'EMA 21', kind: 'line', color: '#FBBF24' },
    { key: 'ema50', label: 'EMA 50', kind: 'line', color: '#F97316' },
    { key: 'vwap', label: 'VWAP', kind: 'line', color: '#F472B6' },
    { key: 'bollingerUpper', label: 'BB Upper', kind: 'line', color: 'rgba(148,163,184,.75)' },
    { key: 'bollingerLower', label: 'BB Lower', kind: 'line', color: 'rgba(148,163,184,.75)' },
    { key: 'rsi14', label: 'RSI 14', kind: 'pane' },
    { key: 'macd', label: 'MACD', kind: 'pane' },
  ];

  /* Create a chart inside `container`. Returns a controller with an update API so the
   * caller never touches the library directly. */
  function create(container, options) {
    const opts = options || {};
    const lib = (typeof globalThis !== 'undefined' && globalThis.LightweightCharts) || null;
    if (!lib) return null;

    const palette = opts.palette || {};
    const theme = {
      bg: palette.bg || '#121210',
      text: palette.text || '#c9c7c3',
      grid: palette.grid || 'rgba(244,239,230,.08)',
      border: palette.border || 'rgba(244,239,230,.16)',
      bullish: palette.bullish || '#60A5FA',
      bearish: palette.bearish || '#F87171',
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
      timeScale: { borderColor: theme.border, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: {
        mode: lib.CrosshairMode ? lib.CrosshairMode.Normal : 0,
        vertLine: { color: theme.border, width: 1, style: 3, labelBackgroundColor: theme.bullish },
        horzLine: { color: theme.border, width: 1, style: 3, labelBackgroundColor: theme.bullish },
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
        color: def.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false,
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
        color: '#C4A7FF', lineWidth: 1, priceLineVisible: false, lastValueVisible: true, priceScaleId: 'right',
      }, rsiPane.paneIndex());
      rsiSeries.createPriceLine({ price: 70, color: 'rgba(248,113,113,.45)', lineWidth: 1, lineStyle: 3, axisLabelVisible: false });
      rsiSeries.createPriceLine({ price: 30, color: 'rgba(52,211,153,.45)', lineWidth: 1, lineStyle: 3, axisLabelVisible: false });
      rsiPane.setHeight(rsiPaneHeight());
    }
    function ensureMacd() {
      if (macdLine) return;
      macdPane = chart.addPane();
      macdHist = chart.addSeries(lib.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, macdPane.paneIndex());
      macdLine = chart.addSeries(lib.LineSeries, { color: '#64A8FF', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, macdPane.paneIndex());
      macdSignal = chart.addSeries(lib.LineSeries, { color: '#F0C36D', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, macdPane.paneIndex());
      macdPane.setHeight(paneHeight());
    }

    const state = {
      candles: [], indicators: null, active: {}, legend: null, isDark: opts.isDark !== false,
      lastCrosshair: null,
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
        case 'bollingerLower': return ind.bollinger.lower[index];
        case 'rsi14': return ind.rsi14[index];
        case 'macd': return ind.macd.line[index];
        default: return null;
      }
    }

    function paintLegend() {
      if (!state.legend) return;
      const clock = state.candles.map(c => Math.floor(Number(c.time) / 1000));
      let index = state.lastCrosshair == null ? state.candles.length - 1 : clock.indexOf(state.lastCrosshair);
      if (index < 0) index = state.candles.length - 1;
      const candle = state.candles[index];
      if (!candle) { state.legend.textContent = ''; return; }
      const fmt = n => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—');
      const when = new Date(Number(candle.time)).toISOString().replace('T', ' ').slice(0, 16);
      const parts = [`<b>${when} UTC</b>`, `O ${fmt(candle.open)}`, `H ${fmt(candle.high)}`, `L ${fmt(candle.low)}`, `C ${fmt(candle.close)}`, `V ${fmt(candle.vol)}`];
      for (const def of INDICATOR_DEFS) {
        const groupKey = def.key === 'bollingerUpper' || def.key === 'bollingerLower' ? 'bollinger' : def.key;
        if (!state.active[def.key] && !state.active[groupKey]) continue;
        const value = legendValue(def.key, index);
        if (value != null) parts.push(`${def.label} <b>${fmt(value)}</b>`);
      }
      state.legend.innerHTML = parts.join(' · ');
    }

    chart.subscribeCrosshairMove(param => {
      state.lastCrosshair = param && param.time != null ? param.time : null;
      paintLegend();
    });

    const api = {
      chart,
      setData(candles, indicators) {
        const clean = sanitize(candles);
        /* Indicators computed by the caller may be aligned to the raw series; if so they
         * would be off by the candles that sanitize dropped, so recompute here. */
        let ind = indicators || null;
        if (ind && typeof computeAll === 'function' && (!ind.sma50 || ind.sma50.length !== clean.length)) {
          ind = computeAll(clean);
        }
        state.candles = clean;
        state.indicators = ind;
        state.lastCrosshair = null;
        series.candles.setData(clean.map(c => ({
          time: Math.floor(c.time / 1000), open: c.open, high: c.high, low: c.low, close: c.close,
        })));
        series.volume.setData(clean.map(c => ({
          time: Math.floor(c.time / 1000),
          value: c.vol || 0,
          color: c.close >= c.open ? theme.bullish + '55' : theme.bearish + '55',
        })));
        if (ind) {
          const toLine = arr => (arr || []).map((value, i) => (value == null || !clean[i] ? null : { time: Math.floor(clean[i].time / 1000), value })).filter(Boolean);
          for (const def of INDICATOR_DEFS.filter(d => d.kind === 'line')) {
            const values = def.key === 'bollingerUpper' ? ind.bollinger && ind.bollinger.upper
              : def.key === 'bollingerLower' ? ind.bollinger && ind.bollinger.lower
                : ind[def.key];
            if (values && lines[def.key]) lines[def.key].setData(toLine(values));
          }
          if (state.active.rsi || state.active.rsi14) { ensureRsi(); rsiSeries.setData(toLine(ind.rsi14)); }
          if (state.active.macd) {
            ensureMacd();
            macdLine.setData(toLine(ind.macd.line));
            macdSignal.setData(toLine(ind.macd.signal));
            macdHist.setData((ind.macd.histogram || []).map((value, i) => (value == null || !clean[i] ? null : {
              time: Math.floor(clean[i].time / 1000),
              value,
              color: value >= 0 ? theme.bullish + '77' : theme.bearish + '77',
            })).filter(Boolean));
          }
        }
        chart.timeScale().fitContent();
        paintLegend();
      },
      toggle(key, on) {
        /* `rsi14` is the indicator key, `rsi` the legacy alias; accept both. */
        const k = key === 'rsi14' ? 'rsi' : key;
        state.active[key] = !!on;
        state.active[k] = !!on;
        if (k === 'rsi') {
          if (on) ensureRsi();
          if (rsiSeries) rsiSeries.applyOptions({ visible: !!on });
        } else if (k === 'macd') {
          if (on) ensureMacd();
          if (macdLine) {
            macdLine.applyOptions({ visible: !!on });
            macdSignal.applyOptions({ visible: !!on });
            macdHist.applyOptions({ visible: !!on });
          }
        } else if (k === 'bollinger') {
          lines.bollingerUpper.applyOptions({ visible: !!on });
          lines.bollingerLower.applyOptions({ visible: !!on });
        } else if (lines[k]) {
          lines[k].applyOptions({ visible: !!on });
        }
        if (state.indicators) api.setData(state.candles, state.indicators);
        resizePanes();
        paintLegend();
      },
      active() { return Object.assign({}, state.active); },
      /* Trade levels drawn on the price pane: entry, stop, targets. */
      setLevels(levels) {
        series.candles.priceLines?.forEach?.(() => {});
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
        const p = nextPalette || {};
        const t = {
          bg: p.bg || (isDark ? '#121210' : '#FFFFFF'),
          text: p.text || (isDark ? '#c9c7c3' : '#545047'),
          grid: p.grid || (isDark ? 'rgba(244,239,230,.08)' : 'rgba(16,43,78,.10)'),
          border: p.border || (isDark ? 'rgba(244,239,230,.16)' : 'rgba(16,43,78,.18)'),
        };
        chart.applyOptions({
          layout: { background: { color: t.bg }, textColor: t.text },
          grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
          rightPriceScale: { borderColor: t.border },
          timeScale: { borderColor: t.border },
        });
      },
      resize() { resizePanes(); },
      destroy() {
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
