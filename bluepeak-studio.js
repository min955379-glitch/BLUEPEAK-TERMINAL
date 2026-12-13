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

  let ctrl = null;
  let lastKey = null;
  let legendEl = null;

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

  /* The two Bollinger bands are one idea for the user, so they share a switch. */
  const GROUPS = [
    { key: 'sma50', label: 'SMA 50', parts: ['sma50'], on: true },
    { key: 'sma200', label: 'SMA 200', parts: ['sma200'], on: true },
    { key: 'ema21', label: 'EMA 21', parts: ['ema21'], on: false },
    { key: 'ema50', label: 'EMA 50', parts: ['ema50'], on: false },
    { key: 'vwap', label: 'VWAP', parts: ['vwap'], on: false },
    { key: 'bollinger', label: 'Bollinger', parts: ['bollingerUpper', 'bollingerLower'], on: false },
    { key: 'rsi14', label: 'RSI 14', parts: ['rsi14'], on: false },
    { key: 'macd', label: 'MACD', parts: ['macd'], on: false },
  ];

  function setGroup(parts, on) {
    if (!ctrl) return;
    for (const part of parts) ctrl.toggle(part, on);
  }

  function syncToggles() {
    const box = document.getElementById(TOGGLES_ID);
    if (!box || !ctrl) return;
    for (const input of box.querySelectorAll('input[data-group]')) {
      const group = GROUPS.find(g => g.key === input.dataset.group);
      if (group) setGroup(group.parts, input.checked);
    }
  }

  function buildToggles() {
    const box = document.getElementById(TOGGLES_ID);
    if (!box || !root.BPChart) return;
    if (!box.childElementCount) {
      for (const group of GROUPS) {
        const label = document.createElement('label');
        label.className = 'bp-studio-toggle';
        label.innerHTML = `<input type="checkbox" data-group="${group.key}"${group.on ? ' checked' : ''}><span>${group.label}</span>`;
        box.appendChild(label);
        const input = label.querySelector('input');
        input.addEventListener('change', () => setGroup(group.parts, input.checked));
      }
    }
    syncToggles();
  }

  function ensure() {
    const hostEl = document.getElementById(HOST_ID);
    if (!hostEl || !root.BPChart) return null;
    /* An inactive view is display:none, so the host measures 0px and Lightweight Charts
     * throws while painting. Wait until the view is on screen. */
    if (hostEl.clientHeight < 120 || hostEl.clientWidth < 160) return null;
    if (ctrl && hostEl.contains(hostEl.querySelector('canvas'))) return ctrl;
    if (!ctrl || !hostEl.querySelector('canvas')) {
      try {
        ctrl = root.BPChart.create(hostEl, { isDark: isDarkTheme() });
      } catch {
        ctrl = null;
      }
      if (!ctrl) return null;
      legendEl = document.getElementById(LEGEND_ID);
      if (legendEl) ctrl.setLegend(legendEl);
      buildToggles();
      lastKey = null;
    }
    return ctrl;
  }

  function refresh(force) {
    if (!ensure()) return;
    const series = candles();
    const symbol = selected();
    const tf = timeframe();
    if (!series) {
      if (legendEl) legendEl.textContent = 'Waiting for candle history…';
      return;
    }
    const key = `${symbol}:${tf}:${series.length}:${series[0].time}:${series[series.length - 1].time}`;
    if (!force && key === lastKey) return;
    lastKey = key;
    try {
      ctrl.setData(series, root.BPChart.computeAll(series));
    } catch {
      /* a partial series simply redraws on the next tick */
    }
  }

  function show(visible) {
    const wrap = document.getElementById('bp-studio-chart');
    if (!wrap) return;
    wrap.hidden = !visible;
    if (visible) {
      refresh(true);
      requestAnimationFrame(() => {
        try { ctrl && ctrl.resize(); } catch { /* ignore */ }
      });
    }
  }

  function boot() {
    if (!document.getElementById(HOST_ID)) return;
    refresh(true);
    root.addEventListener('bp:symbol-change', () => setTimeout(() => refresh(true), 300));
    root.addEventListener('bp:timeframe-change', () => {
      lastKey = null;
      setTimeout(() => refresh(true), 300);
    });
    document.addEventListener('click', event => {
      if (event.target && event.target.closest && event.target.closest('.tf[data-tf]')) {
        lastKey = null;
        setTimeout(() => refresh(true), 300);
        setTimeout(() => refresh(false), 1200);
      }
    });
    root.addEventListener('bp-theme-change', event => {
      const next = event && event.detail && event.detail.theme ? event.detail.theme !== 'light' : isDarkTheme();
      if (ctrl && typeof ctrl.setTheme === 'function') {
        try { ctrl.setTheme(next); } catch { /* ignore */ }
      }
    });
    setInterval(() => {
      if (document.visibilityState === 'visible') refresh(false);
    }, 5000);
    root.addEventListener('resize', () => {
      if (!ctrl) return;
      try { ctrl.resize(); } catch { /* ignore */ }
    });
    const view = document.getElementById('view-chart-studio');
    if (view) {
      const observer = new MutationObserver(() => {
        if (view.classList.contains('is-active')) { show(true); return; }
        /* hidden view: drop the instance rather than let it paint at zero size */
        if (ctrl) { try { ctrl.destroy(); } catch { /* already gone */ } ctrl = null; lastKey = null; }
      });
      observer.observe(view, { attributes: true, attributeFilter: ['class'] });
      if (view.classList.contains('is-active')) show(true);
    }
  }

  root.BPStudio = { boot, refresh, show, get chart() { return ctrl; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
