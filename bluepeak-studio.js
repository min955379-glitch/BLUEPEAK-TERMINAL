/* BluePeak Terminal — Chart Studio pro chart.
 *
 * Mounts the Lightweight-Charts engine (bluepeak-chart.js) into the Chart Studio
 * view and keeps it fed from the candle series that market-core already owns.
 * The idea (an indicator-rich pro chart next to the plain canvas) comes from
 * OpenTerminal (MIT); the implementation here is written for BluePeak.
 */
(function (root) {
  'use strict';

  const HOST_ID = 'bp-studio-host';
  const LEGEND_ID = 'bp-studio-legend';
  const TOGGLES_ID = 'bp-studio-toggles';
  const SLOT_ID = 'cs-chart-slot';
  const MODE_BAR_ID = 'bp-cs-mode-bar';
  const MODE_KEY = 'bp-cs-mode';
  const INDICATORS_KEY = 'bp-studio-indicators';

  let ctrl = null;
  let lastKey = null;
  let lastSymbolTf = null;
  let lastSeriesLen = 0;
  let rafId = 0;
  let legendEl = null;
  let currentMode = loadMode();
  let indWorker = null;
  let indWorkerFailed = false;
  let indSeq = 0;
  let pendingWorkerMeta = null;

  function loadMode() {
    try {
      const m = localStorage.getItem(MODE_KEY);
      return m === 'canvas' ? 'canvas' : 'pro';
    } catch {
      return 'pro';
    }
  }

  function loadSavedIndicators() {
    try {
      const raw = JSON.parse(localStorage.getItem(INDICATORS_KEY) || 'null');
      return raw && typeof raw === 'object' ? raw : null;
    } catch {
      return null;
    }
  }

  function saveIndicators() {
    const box = document.getElementById(TOGGLES_ID);
    if (!box) return;
    const out = {};
    for (const input of box.querySelectorAll('[data-group]')) {
      out[input.dataset.group] = !!input.checked;
    }
    try { localStorage.setItem(INDICATORS_KEY, JSON.stringify(out)); } catch { /* ignore */ }
  }

  function candles() {
    const api = root.BluePeakTerminal;
    if (!api || typeof api.getKlines !== 'function') return null;
    const series = api.getKlines();
    return Array.isArray(series) && series.length >= 5 ? series : null;
  }

  function selected() {
    const api = root.BluePeakTerminal;
    return (api && typeof api.getSelected === 'function' && api.getSelected())
      || (typeof root.__bpSelectedSymbol === 'function' ? root.__bpSelectedSymbol() : root.__bpSelectedSymbol)
      || 'BTCUSDT';
  }

  function timeframe() {
    const api = root.BluePeakTerminal;
    if (api && typeof api.getInterval === 'function') {
      const iv = api.getInterval();
      if (iv) return iv;
    }
    const activeBtn = document.querySelector('.tf.active');
    return (activeBtn && activeBtn.dataset.tf) || '1h';
  }

  function isDarkTheme() {
    if (root.BluePeakTheme && typeof root.BluePeakTheme.theme === 'string') {
      return root.BluePeakTheme.theme !== 'light';
    }
    return document.documentElement.getAttribute('data-theme') !== 'light';
  }

  /* The Bollinger bands (upper, middle basis, lower) are one study for the user. */
  const GROUPS = [
    { key: 'sma50', label: 'SMA 50', parts: ['sma50'], on: true, color: '#60A5FA', lightColor: '#1D4ED8', title: '50-candle Simple Moving Average — shows the medium-term price trend' },
    { key: 'sma200', label: 'SMA 200', parts: ['sma200'], on: true, color: '#F472B6', lightColor: '#BE185D', title: '200-candle Simple Moving Average — shows the long-term price trend' },
    { key: 'ema21', label: 'EMA 21', parts: ['ema21'], on: false, color: '#F59E0B', lightColor: '#B45309', title: '21-candle Exponential Moving Average — reacts quickly to recent price moves' },
    { key: 'ema50', label: 'EMA 50', parts: ['ema50'], on: false, color: '#A855F7', lightColor: '#7E22CE', title: '50-candle Exponential Moving Average — tracks medium-term momentum' },
    { key: 'vwap', label: 'VWAP', parts: ['vwap'], on: false, color: '#38BDF8', lightColor: '#0369A1', title: 'Volume-Weighted Average Price — average price weighted by volume' },
    { key: 'bollinger', label: 'Bollinger (20, 2)', parts: ['bollingerUpper', 'bollingerMiddle', 'bollingerLower'], on: false, color: '#94A3B8', lightColor: '#475569', title: 'Bollinger Bands (20, 2) — volatility envelope around the 20-candle average' },
    { key: 'rsi14', label: 'RSI 14', parts: ['rsi14'], on: false, color: '#C4A7FF', lightColor: '#6D28D9', title: 'Relative Strength Index (14) — momentum gauge from 0 to 100 (70+ overbought, 30- oversold)' },
    { key: 'macd', label: 'MACD', parts: ['macd'], on: false, color: '#60A5FA', lightColor: '#1D4ED8', title: 'MACD (12, 26, 9) — compares fast and slow moving averages to spot momentum shifts' },
  ];

  function setGroup(parts, on) {
    if (!ctrl) return;
    for (const part of parts) ctrl.toggle(part, on);
  }

  function syncToggles() {
    const box = document.getElementById(TOGGLES_ID);
    if (!box || !ctrl) return;
    for (const input of box.querySelectorAll('[data-group]')) {
      const group = GROUPS.find(g => g.key === input.dataset.group);
      if (group) setGroup(group.parts, input.checked);
    }
  }

  function updateToggleSwatches() {
    const box = document.getElementById(TOGGLES_ID);
    if (!box) return;
    const dark = isDarkTheme();
    for (const group of GROUPS) {
      const dot = box.querySelector(`[data-group="${group.key}"]`)?.parentElement?.querySelector('.bp-swatch');
      if (dot) dot.style.background = dark ? group.color : (group.lightColor || group.color);
    }
  }

  function buildToggles() {
    const box = document.getElementById(TOGGLES_ID);
    if (!box || !root.BPChart) return;
    if (!box.childElementCount) {
      const saved = loadSavedIndicators();
      const dark = isDarkTheme();
      for (const group of GROUPS) {
        const checked = saved && Object.prototype.hasOwnProperty.call(saved, group.key)
          ? !!saved[group.key]
          : group.on;
        const label = document.createElement('label');
        label.className = 'bp-studio-toggle';
        label.title = group.title;
        const swatch = dark ? group.color : (group.lightColor || group.color);
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.setAttribute('data-group', group.key);
        input.checked = checked;
        const dot = document.createElement('i');
        dot.className = 'bp-swatch';
        dot.style.background = swatch;
        dot.setAttribute('aria-hidden', 'true');
        const text = document.createElement('span');
        text.textContent = group.label;
        label.append(input, dot, text);
        box.appendChild(label);
        input.addEventListener('change', () => {
          setGroup(group.parts, input.checked);
          saveIndicators();
        });
      }
    }
    updateToggleSwatches();
    syncToggles();
  }

  function syncLevels() {
    if (!ctrl || typeof ctrl.setLevels !== 'function') return;
    const api = root.BluePeakTerminal;
    const levels = api && typeof api.getActiveLevels === 'function' ? api.getActiveLevels() : [];
    try { ctrl.setLevels(Array.isArray(levels) ? levels : []); } catch { /* ignore */ }
  }

  function updateSourceBadge(detail) {
    const el = document.getElementById('bp-studio-source');
    if (!el) return;
    const api = root.BluePeakTerminal;
    const status = api && typeof api.getFeedStatus === 'function' ? api.getFeedStatus() : null;
    const label = (detail && detail.label)
      || (status && status.label)
      || (detail && detail.source ? `PUBLIC SPOT DATA · ${String(detail.source).toUpperCase()}` : '')
      || 'PUBLIC SPOT DATA';
    el.textContent = label;
  }

  function applyIndicatorsFallback(series) {
    if (!ctrl || !root.BPChart || typeof root.BPChart.computeAll !== 'function') return;
    try {
      const ind = root.BPChart.computeAll(series);
      if (typeof ctrl.setIndicators === 'function') ctrl.setIndicators(ind);
    } catch { /* ignore */ }
  }

  function getIndicatorWorker() {
    if (indWorkerFailed || typeof root.Worker !== 'function') return null;
    if (indWorker) return indWorker;
    try {
      const worker = new root.Worker('/indicators-worker.js');
      worker.onmessage = event => {
        const data = event && event.data ? event.data : {};
        const meta = pendingWorkerMeta;
        if (!ctrl || !meta || data.id !== indSeq || data.id !== meta.id) return;
        if (lastSymbolTf !== meta.symbolTf || lastSeriesLen !== meta.length) return;
        const currentSeries = candles();
        if (!currentSeries || currentSeries.length !== meta.length) return;
        const first = currentSeries[0];
        const last = currentSeries[currentSeries.length - 1];
        if (!first || !last || first.time !== meta.firstTime || last.time !== meta.lastTime) return;
        if (data.error || !data.indicators) {
          applyIndicatorsFallback(currentSeries);
          return;
        }
        try {
          if (typeof ctrl.setIndicators === 'function') ctrl.setIndicators(data.indicators);
        } catch {
          applyIndicatorsFallback(currentSeries);
        }
      };
      worker.onerror = () => {
        indWorkerFailed = true;
        try { worker.terminate(); } catch { /* ignore */ }
        indWorker = null;
        const currentSeries = candles();
        if (ctrl && currentSeries) applyIndicatorsFallback(currentSeries);
      };
      indWorker = worker;
      return indWorker;
    } catch {
      indWorkerFailed = true;
      indWorker = null;
      return null;
    }
  }

  function requestIndicators(series, symbolTf) {
    const reqId = ++indSeq;
    const last = series[series.length - 1];
    const meta = {
      id: reqId,
      symbolTf,
      length: series.length,
      firstTime: series[0].time,
      lastTime: last.time,
    };
    pendingWorkerMeta = meta;
    const worker = getIndicatorWorker();
    if (!worker) {
      applyIndicatorsFallback(series);
      return;
    }
    try {
      worker.postMessage({ id: reqId, candles: series, options: {} });
    } catch {
      indWorkerFailed = true;
      applyIndicatorsFallback(series);
    }
  }

  function ensure() {
    const hostEl = document.getElementById(HOST_ID);
    if (!hostEl || !root.BPChart) return null;
    /* An inactive view is display:none, so the host measures 0px and Lightweight Charts
     * throws while painting. Wait until the view is on screen. */
    if (hostEl.clientHeight < 120 || hostEl.clientWidth < 160) return null;
    if (ctrl && hostEl.contains(hostEl.querySelector('canvas'))) return ctrl;
    if (!ctrl || !hostEl.querySelector('canvas')) {
      if (ctrl) {
        try { ctrl.destroy(); } catch { /* already gone */ }
        ctrl = null;
      }
      try {
        ctrl = root.BPChart.create(hostEl, { isDark: isDarkTheme() });
      } catch {
        ctrl = null;
      }
      if (!ctrl) return null;
      legendEl = document.getElementById(LEGEND_ID);
      if (legendEl) ctrl.setLegend(legendEl);
      buildToggles();
      syncLevels();
      lastKey = null;
      lastSymbolTf = null;
      lastSeriesLen = 0;
    }
    return ctrl;
  }

  function refresh(force, detail) {
    updateSourceBadge(detail);
    if (!ensure()) return;
    const series = candles();
    const symbol = selected();
    const tf = timeframe();
    const symbolTf = `${symbol}:${tf}`;
    if (!series) {
      indSeq += 1;
      pendingWorkerMeta = null;
      if (lastSeriesLen > 0 || lastSymbolTf !== symbolTf || force) {
        try { ctrl.setData([], null); } catch { /* ignore */ }
      }
      lastKey = null;
      lastSymbolTf = symbolTf;
      lastSeriesLen = 0;
      syncLevels();
      if (legendEl) legendEl.textContent = 'Waiting for candle history…';
      return;
    }
    const last = series[series.length - 1];
    const key = `${symbolTf}:${series.length}:${series[0].time}:${last.time}:${last.open}:${last.high}:${last.low}:${last.close}:${last.vol}`;
    if (!force && key === lastKey) return;
    const sameSymbolAndTf = lastSymbolTf === symbolTf;
    const canPreserve = sameSymbolAndTf && lastSeriesLen > 0 && Math.abs(series.length - lastSeriesLen) <= 5;
    lastKey = key;
    lastSymbolTf = symbolTf;
    lastSeriesLen = series.length;
    try {
      ctrl.setData(series, null, { preserveRange: canPreserve });
      if (!detail || !detail.liveTick) syncLevels();
      requestIndicators(series, symbolTf);
    } catch {
      /* a partial series simply redraws on the next tick */
    }
  }

  function scheduleLiveRefresh() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      refresh(false);
    });
  }

  function applyModeUI(mode) {
    const slot = document.getElementById(SLOT_ID);
    if (slot) {
      slot.classList.toggle('is-cs-mode-pro', mode === 'pro');
      slot.classList.toggle('is-cs-mode-canvas', mode === 'canvas');
    }
    const bar = document.getElementById(MODE_BAR_ID);
    if (bar) {
      for (const btn of bar.querySelectorAll('[data-cs-mode]')) {
        const active = btn.dataset.csMode === mode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
      }
    }
  }

  function getMode() {
    return currentMode;
  }

  function setMode(mode) {
    const next = mode === 'canvas' ? 'canvas' : 'pro';
    currentMode = next;
    try { localStorage.setItem(MODE_KEY, next); } catch { /* ignore */ }
    applyModeUI(next);
    const view = document.getElementById('view-chart-studio');
    const studioActive = !view || view.classList.contains('is-active');
    if (next === 'pro') {
      show(studioActive);
    } else {
      show(false);
      try { root.dispatchEvent(new CustomEvent('bp:cs-mode-change', { detail: { mode: next } })); } catch { /* ignore */ }
      requestAnimationFrame(() => {
        try { root.dispatchEvent(new Event('resize')); } catch { /* ignore */ }
      });
    }
    return next;
  }

  function show(visible) {
    const wrap = document.getElementById('bp-studio-chart');
    if (!wrap) return;
    wrap.hidden = !visible;
    if (visible) {
      syncTimeframePills();
      updateSourceBadge();
      refresh(true);
      requestAnimationFrame(() => {
        try { ctrl && ctrl.resize(); } catch { /* ignore */ }
      });
    }
  }

  function syncTimeframePills() {
    const tf = timeframe();
    const wrap = document.querySelector('#bp-studio-chart .bp-studio-tfs');
    if (!wrap) return;
    for (const btn of wrap.querySelectorAll('.tf')) {
      if (!btn.dataset || !btn.dataset.tf) continue;
      const active = btn.dataset.tf === tf;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function boot() {
    if (!document.getElementById(HOST_ID)) return;
    applyModeUI(currentMode);
    buildToggles();
    syncTimeframePills();

    const modeBar = document.getElementById(MODE_BAR_ID);
    if (modeBar && !modeBar.dataset.bound) {
      modeBar.dataset.bound = '1';
      modeBar.addEventListener('click', event => {
        const btn = event.target && event.target.closest && event.target.closest('[data-cs-mode]');
        if (btn) setMode(btn.dataset.csMode);
      });
    }

    const resetBtn = document.getElementById('bp-studio-reset-zoom');
    if (resetBtn && !resetBtn.dataset.bound) {
      resetBtn.dataset.bound = '1';
      resetBtn.addEventListener('click', () => {
        if (ctrl && typeof ctrl.fit === 'function') {
          try { ctrl.fit(); } catch { /* ignore */ }
        } else if (ctrl && ctrl.chart && typeof ctrl.chart.timeScale === 'function') {
          try { ctrl.chart.timeScale().fitContent(); } catch { /* ignore */ }
        } else {
          refresh(true);
        }
      });
    }

    refresh(true);
    root.addEventListener('bp:symbol-change', () => {
      lastKey = null;
      lastSymbolTf = null;
      lastSeriesLen = 0;
      indSeq += 1;
      pendingWorkerMeta = null;
      refresh(true);
    });
    root.addEventListener('bp:timeframe-change', () => {
      lastKey = null;
      lastSymbolTf = null;
      lastSeriesLen = 0;
      indSeq += 1;
      pendingWorkerMeta = null;
      syncTimeframePills();
      refresh(true);
    });
    root.addEventListener('bp:candles-updated', event => {
      const detail = event && event.detail ? event.detail : null;
      if (detail && detail.liveTick) {
        updateSourceBadge(detail);
        scheduleLiveRefresh();
      } else {
        refresh(false, detail);
      }
    });
    root.addEventListener('bp:trade-levels', () => syncLevels());
    root.addEventListener('bp:precision-change', () => refresh(true));
    root.addEventListener('bp-theme-change', event => {
      const next = event && event.detail && event.detail.theme ? event.detail.theme !== 'light' : isDarkTheme();
      updateToggleSwatches();
      if (ctrl && typeof ctrl.setTheme === 'function') {
        try { ctrl.setTheme(next); } catch { /* ignore */ }
      }
    });
    setInterval(() => {
      if (document.visibilityState === 'visible' && currentMode === 'pro') refresh(false);
    }, 5000);
    root.addEventListener('resize', () => {
      if (!ctrl || currentMode !== 'pro') return;
      try { ctrl.resize(); } catch { /* ignore */ }
    });
    const view = document.getElementById('view-chart-studio');
    if (view) {
      const observer = new MutationObserver(() => {
        if (view.classList.contains('is-active')) { setMode(currentMode); return; }
        /* hidden view: drop the instance rather than let it paint at zero size */
        if (ctrl) { try { ctrl.destroy(); } catch { /* already gone */ } ctrl = null; lastKey = null; lastSymbolTf = null; lastSeriesLen = 0; indSeq += 1; pendingWorkerMeta = null; }
      });
      observer.observe(view, { attributes: true, attributeFilter: ['class'] });
      if (view.classList.contains('is-active')) setMode(currentMode);
    }
  }

  root.BPStudio = { boot, refresh, show, setMode, getMode, get chart() { return ctrl; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
