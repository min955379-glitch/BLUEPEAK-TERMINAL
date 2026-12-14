/* BluePeak Terminal — widget workspace.
 *
 * A drag / resize / add / remove panel grid whose layout is saved per user. Implemented
 * with the pointer events API and CSS grid rather than a framework, so it costs ~12 KB and
 * works with touch and keyboard.
 *
 * Original implementation. The widget-based workspace idea was studied from OpenTerminal
 * (MIT) and profitmaker (MIT + Commons Clause — ideas only, no code copied).
 *
 * Accessibility: every widget has a keyboard menu (Ctrl/⌘+Shift+M) offering move up/down,
 * widen/narrow, hide and reset, so the layout is fully operable without a mouse.
 */
(function () {
  'use strict';

  /* v2: the widget set changed when the workspace moved to its own view, so the saved
   * layout key is bumped rather than migrated. */
  const STORAGE_KEY = 'bp_workspace_v2';
  const MAX_COLS = 12;

  /* Only widgets that host a real component live here — no placeholder panels. */
  const WIDGETS = {
    chart:   { title: 'Chart', w: 8, h: 2, removable: false },
    deriv:   { title: 'Derivatives', w: 4, h: 2, removable: true },
    journal: { title: 'Signal performance', w: 6, h: 1, removable: true },
    health:  { title: 'Data health', w: 6, h: 1, removable: true },
  };

  function defaults() {
    return {
      order: ['chart', 'deriv', 'journal', 'health'],
      sizes: { chart: { w: 8, h: 2 }, deriv: { w: 4, h: 2 }, journal: { w: 6, h: 1 }, health: { w: 6, h: 1 } },
      hidden: [],
    };
  }

  function load() {
    const base = defaults();
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return base;
      const order = Array.isArray(raw.order) ? raw.order.filter(id => WIDGETS[id]) : base.order;
      for (const id of base.order) if (!order.includes(id)) order.push(id);
      return {
        order,
        sizes: Object.assign({}, base.sizes, raw.sizes && typeof raw.sizes === 'object' ? raw.sizes : {}),
        hidden: Array.isArray(raw.hidden) ? raw.hidden.filter(id => WIDGETS[id]) : [],
      };
    } catch { return base; }
  }

  function save(layout) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(layout)); } catch { /* storage full or blocked */ }
    /* also mirror to the signed-in profile when the access layer exposes one */
    try { window.dispatchEvent(new CustomEvent('bp:workspace-save', { detail: layout })); } catch { /* noop */ }
  }

  let layout = load();
  let host = null;
  let dragging = null;

  const EMBEDDED_SELECTORS = {
    deriv: '#bp-derivatives',
    journal: '#bp-journal',
    health: '#bp-data-health',
    alerts: '#bp-alerts, #bp-server-alerts',
  };
  const detachedNodes = new Map();

  function isDarkTheme() {
    if (window.BluePeakTheme && typeof window.BluePeakTheme.theme === 'string') {
      return window.BluePeakTheme.theme !== 'light';
    }
    return document.documentElement.getAttribute('data-theme') !== 'light';
  }

  function preserveLiveWidgets(grid) {
    if (!grid) return;
    for (const [id, selector] of Object.entries(EMBEDDED_SELECTORS)) {
      const node = grid.querySelector(selector);
      if (node) {
        node.remove();
        detachedNodes.set(id, node);
      }
    }
    if (proChart) {
      try { proChart.destroy(); } catch { /* already gone */ }
      proChart = null;
      chartSymbol = null;
      chartSymbolTf = null;
      chartSeriesLen = 0;
      wsIndSeq += 1;
      wsPendingWorkerMeta = null;
    }
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'className') node.className = v;
        else if (k === 'textContent') node.textContent = v;
        else if (k === 'checked') node.checked = !!v;
        else if (k === 'hidden') node.hidden = !!v;
        else node.setAttribute(k, String(v));
      }
    }
    if (children) {
      for (const c of children) {
        if (c == null) continue;
        node.append(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function ensureHost() {
    if (host) return host;
    const anchor = document.querySelector('#view-workspace') || document.querySelector('.app-main');
    if (!anchor) return null;
    host = el('section', { id: 'bp-workspace', className: 'bp-workspace', 'aria-label': 'Widget workspace' });
    const addBtn = el('button', { type: 'button', className: 'toolbtn', id: 'bp-ws-add', 'aria-haspopup': 'true', 'aria-expanded': 'false', textContent: 'Add widget' });
    const resetBtn = el('button', { type: 'button', className: 'toolbtn', id: 'bp-ws-reset', textContent: 'Reset layout' });
    const bar = el('div', { className: 'bp-workspace-bar' }, [
      el('div', null, [
        el('div', { className: 'eyebrow', textContent: 'WORKSPACE' }),
        el('h2', { textContent: 'Your layout' }),
      ]),
      el('div', { className: 'bp-workspace-actions' }, [addBtn, resetBtn]),
    ]);
    const grid = el('div', { className: 'bp-workspace-grid', id: 'bp-ws-grid' });
    const hint = el('p', { className: 'bp-muted bp-ws-hint', textContent: 'Drag a widget by its header to reorder it, or drag its bottom-right corner to resize. Click ⋮ on any widget (or focus it and press Ctrl+Shift+M) to move, resize, or hide it.' });
    const menu = el('ul', { className: 'bp-ws-menu', id: 'bp-ws-menu', role: 'menu', hidden: true });
    host.append(bar, grid, hint, menu);
    anchor.append(host);
    resetBtn.addEventListener('click', reset);
    addBtn.addEventListener('click', toggleAddMenu);
    render();
    return host;
  }

  function render() {
    if (!host) return;
    const grid = host.querySelector('#bp-ws-grid');
    preserveLiveWidgets(grid);
    grid.replaceChildren();
    const visible = layout.order.filter(id => !layout.hidden.includes(id));
    for (const id of visible) {
      const meta = WIDGETS[id];
      const size = layout.sizes[id] || { w: meta.w, h: meta.h };
      const w = Math.max(3, Math.min(MAX_COLS, Number(size.w) || meta.w));
      const h = Math.max(1, Math.min(3, Number(size.h) || meta.h));
      const tools = [
        el('button', {
          type: 'button',
          className: 'bp-widget-btn bp-widget-menu-btn',
          'data-action': 'menu',
          'aria-label': 'Widget layout menu',
          title: 'Move or resize widget (Ctrl+Shift+M)',
          textContent: '⋮',
        }),
      ];
      if (meta.removable) {
        tools.push(el('button', {
          type: 'button',
          className: 'bp-widget-btn',
          'data-widget-hide': id,
          'aria-label': `Hide ${meta.title} widget`,
          title: `Hide ${meta.title} widget`,
          textContent: '×',
        }));
      }
      const article = el('article', {
        className: 'bp-widget',
        'data-widget': id,
        tabindex: '0',
        'aria-label': `${meta.title} widget`,
      }, [
        el('header', { className: 'bp-widget-head', 'data-drag-handle': '' }, [
          el('span', { className: 'bp-widget-grip', 'aria-hidden': 'true', textContent: '⠿' }),
          el('h3', { textContent: meta.title }),
          el('span', { className: 'bp-widget-tools' }, tools),
        ]),
        el('div', { className: 'bp-widget-body', 'data-widget-body': id }, [placeholderNode(id)]),
        el('span', { className: 'bp-widget-resize', 'data-resize': id, role: 'separator', 'aria-label': `Resize ${meta.title}`, tabindex: '-1' }),
      ]);
      article.style.setProperty('--w', w);
      article.style.setProperty('--h', h);
      grid.append(article);
    }
    mountBodies();
    wireDrag();
    wireKeyboard();
  }

  /* Widget bodies re-host the real components that already exist elsewhere in the page,
   * so there is exactly one implementation of each panel. */
  function placeholderNode(id) {
    const map = {
      chart: 'Loading chart…',
      deriv: 'Loading derivatives context…',
      journal: 'Loading signal performance…',
      health: 'Loading data health…',
    };
    return el('p', { className: 'bp-widget-placeholder bp-muted', textContent: map[id] || '' });
  }

  function mountBodies() {
    /* Derivatives, journal and health move their existing sections in; chart and watch stay
     * where they are and simply report themselves here as links, so nothing is duplicated. */
    for (const [id, selector] of Object.entries(EMBEDDED_SELECTORS)) {
      const node = detachedNodes.get(id) || document.querySelector(selector);
      if (!node) continue;
      const target = host.querySelector(`[data-widget-body="${id}"]`);
      if (target) {
        target.replaceChildren();
        target.append(node);
        node.classList.add('bp-widget-embedded');
        detachedNodes.delete(id);
      } else {
        /* Keep hidden embedded widgets alive in detachedNodes so Add widget restores them intact. */
        detachedNodes.set(id, node);
      }
    }
    const chartBody = host.querySelector('[data-widget-body="chart"]');
    if (chartBody && !host.querySelector('#bp-widget-chart-host')) {
      chartBody.style.padding = '0';
      chartBody.classList.add('bp-ws-chart-body');
      const wsInd = loadWsIndicators();
      const dark = isDarkTheme();
      const currentTf = (window.BluePeakTerminal && typeof window.BluePeakTerminal.getInterval === 'function' && window.BluePeakTerminal.getInterval()) || '1h';
      const tfsGroup = el('div', { className: 'bp-ws-chart-tfs', role: 'group', 'aria-label': 'Workspace chart timeframe' });
      for (const tf of ['1m', '5m', '15m', '1h', '4h', '1d']) {
        const active = tf === currentTf;
        tfsGroup.append(el('button', {
          type: 'button',
          className: `bp-ws-tf tf${active ? ' active' : ''}`,
          'data-ws-tf': tf,
          'data-tf': tf,
          'aria-pressed': String(active),
          textContent: tf === '1d' ? '1D' : tf,
        }));
      }
      const togglesGroup = el('div', { className: 'bp-ws-chart-toggles', role: 'group', 'aria-label': 'Workspace chart indicators' });
      for (const s of WS_STUDIES) {
        const checked = !!wsInd[s.key];
        const color = dark ? s.color : (s.lightColor || s.color);
        const swatch = el('i', { className: 'bp-swatch', 'aria-hidden': 'true' });
        swatch.style.background = color;
        togglesGroup.append(el('label', { className: 'bp-studio-toggle bp-ws-toggle', title: s.title }, [
          el('input', { type: 'checkbox', 'data-ws-ind': s.key, checked }),
          swatch,
          el('span', { textContent: s.label }),
        ]));
      }
      const resetZoomBtn = el('button', {
        type: 'button',
        className: 'toolbtn bp-ws-reset',
        id: 'bp-ws-reset-zoom',
        title: 'Fit all loaded candles in view',
        textContent: 'Reset zoom',
      });
      const srcSpan = el('span', { className: 'bp-ws-source', id: 'bp-ws-source', textContent: 'PUBLIC SPOT DATA' });
      const bar = el('div', { className: 'bp-ws-chart-bar', id: 'bp-ws-chart-bar' }, [
        tfsGroup, resetZoomBtn, srcSpan, togglesGroup,
      ]);
      const legendDiv = el('div', { className: 'bp-prochart-legend', id: 'bp-widget-chart-legend', textContent: 'Loading chart…' });
      const chartHostDiv = el('div', { id: 'bp-widget-chart-host', className: 'bp-prochart' }, [legendDiv]);
      chartBody.replaceChildren(bar, chartHostDiv);
      wireWorkspaceChartControls(chartBody);
      updateWorkspaceSourceBadge();
    }
    syncWorkspaceTimeframePills();
    mountProChart();
    window.dispatchEvent(new CustomEvent('bp:workspace-ready'));
  }

  const WS_INDICATORS_KEY = 'bp-ws-indicators';
  const WS_STUDIES = [
    { key: 'sma50', label: 'SMA 50', color: '#60A5FA', lightColor: '#1D4ED8', defaultOn: true, title: '50-candle Simple Moving Average — medium-term trend' },
    { key: 'sma200', label: 'SMA 200', color: '#F472B6', lightColor: '#BE185D', defaultOn: true, title: '200-candle Simple Moving Average — long-term trend' },
    { key: 'ema21', label: 'EMA 21', color: '#F59E0B', lightColor: '#B45309', defaultOn: false, title: '21-candle Exponential Moving Average — fast short-term trend' },
    { key: 'vwap', label: 'VWAP', color: '#38BDF8', lightColor: '#0369A1', defaultOn: false, title: 'Volume-Weighted Average Price — average price weighted by volume' },
    { key: 'rsi14', label: 'RSI', color: '#C4A7FF', lightColor: '#6D28D9', defaultOn: false, title: 'Relative Strength Index (14) — momentum from 0 to 100 (70+ overbought, 30- oversold)' },
    { key: 'macd', label: 'MACD', color: '#60A5FA', lightColor: '#1D4ED8', defaultOn: false, title: 'MACD (12, 26, 9) — trend momentum and signal crossover' },
  ];

  function loadWsIndicators() {
    const out = {};
    for (const s of WS_STUDIES) out[s.key] = s.defaultOn;
    try {
      const raw = JSON.parse(localStorage.getItem(WS_INDICATORS_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        for (const s of WS_STUDIES) {
          if (Object.prototype.hasOwnProperty.call(raw, s.key)) out[s.key] = !!raw[s.key];
        }
      }
    } catch { /* ignore */ }
    return out;
  }

  function saveWsIndicators(map) {
    try { localStorage.setItem(WS_INDICATORS_KEY, JSON.stringify(map)); } catch { /* ignore */ }
  }

  function syncWorkspaceTimeframePills() {
    if (!host) return;
    const currentTf = (window.BluePeakTerminal && typeof window.BluePeakTerminal.getInterval === 'function' && window.BluePeakTerminal.getInterval()) || '1h';
    for (const btn of host.querySelectorAll('[data-ws-tf]')) {
      const active = btn.dataset.wsTf === currentTf;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function wireWorkspaceChartControls(chartBody) {
    const bar = chartBody.querySelector('#bp-ws-chart-bar');
    if (!bar || bar.dataset.bound) return;
    bar.dataset.bound = '1';
    const resetBtn = bar.querySelector('#bp-ws-reset-zoom');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (proChart && typeof proChart.fit === 'function') {
          try { proChart.fit(); } catch { /* ignore */ }
        } else if (proChart && proChart.chart && typeof proChart.chart.timeScale === 'function') {
          try { proChart.chart.timeScale().fitContent(); } catch { /* ignore */ }
        } else {
          refreshProChart(true);
        }
      });
    }
    bar.addEventListener('click', event => {
      const tfBtn = event.target && event.target.closest && event.target.closest('[data-ws-tf]');
      if (!tfBtn) return;
      const tf = tfBtn.dataset.wsTf;
      if (window.BluePeakTerminal && typeof window.BluePeakTerminal.setTimeframe === 'function') {
        window.BluePeakTerminal.setTimeframe(tf);
      } else {
        document.querySelector(`.panel.center .tf[data-tf="${tf}"]`)?.click();
      }
      syncWorkspaceTimeframePills();
    });
    bar.addEventListener('change', event => {
      const input = event.target && event.target.closest && event.target.closest('[data-ws-ind]');
      if (!input) return;
      const map = loadWsIndicators();
      map[input.dataset.wsInd] = !!input.checked;
      saveWsIndicators(map);
      if (proChart) proChart.toggle(input.dataset.wsInd, !!input.checked);
    });
  }

  /* The pro chart lives in the workspace widget: it reads the candle series that
   * market-core already loaded, so there is one data path and no duplicate fetch. */
  let proChart = null;
  let chartSymbol = null;
  let chartSymbolTf = null;
  let chartSeriesLen = 0;
  let chartRaf = 0;
  let wsWorker = null;
  let wsWorkerFailed = false;
  let wsIndSeq = 0;
  let wsPendingWorkerMeta = null;

  function syncWorkspaceLevels() {
    if (!proChart || typeof proChart.setLevels !== 'function') return;
    const api = window.BluePeakTerminal;
    const levels = api && typeof api.getActiveLevels === 'function' ? api.getActiveLevels() : [];
    try { proChart.setLevels(Array.isArray(levels) ? levels : []); } catch { /* ignore */ }
  }

  function updateWorkspaceSourceBadge(detail) {
    const el = host ? host.querySelector('#bp-ws-source') : document.getElementById('bp-ws-source');
    if (!el) return;
    const api = window.BluePeakTerminal;
    const status = api && typeof api.getFeedStatus === 'function' ? api.getFeedStatus() : null;
    const label = (detail && detail.label)
      || (status && status.label)
      || (detail && detail.source ? `PUBLIC SPOT DATA · ${String(detail.source).toUpperCase()}` : '')
      || 'PUBLIC SPOT DATA';
    el.textContent = label;
  }

  function applyWorkspaceIndicatorsFallback(candles) {
    if (!proChart || !window.BPChart || typeof window.BPChart.computeAll !== 'function') return;
    try {
      const ind = window.BPChart.computeAll(candles);
      if (typeof proChart.setIndicators === 'function') proChart.setIndicators(ind);
    } catch { /* ignore */ }
  }

  function getWorkspaceWorker() {
    if (wsWorkerFailed || typeof window.Worker !== 'function') return null;
    if (wsWorker) return wsWorker;
    try {
      const worker = new window.Worker('/indicators-worker.js');
      worker.onmessage = event => {
        const data = event && event.data ? event.data : {};
        const meta = wsPendingWorkerMeta;
        if (!proChart || !meta || data.id !== wsIndSeq || data.id !== meta.id) return;
        if (chartSymbolTf !== meta.symbolTf || chartSeriesLen !== meta.length) return;
        const candles = window.BluePeakTerminal && typeof window.BluePeakTerminal.getKlines === 'function'
          ? window.BluePeakTerminal.getKlines()
          : null;
        if (!Array.isArray(candles) || candles.length !== meta.length) return;
        const first = candles[0];
        const last = candles[candles.length - 1];
        if (!first || !last || first.time !== meta.firstTime || last.time !== meta.lastTime) return;
        if (data.error || !data.indicators) {
          applyWorkspaceIndicatorsFallback(candles);
          return;
        }
        try {
          if (typeof proChart.setIndicators === 'function') proChart.setIndicators(data.indicators);
        } catch {
          applyWorkspaceIndicatorsFallback(candles);
        }
      };
      worker.onerror = () => {
        wsWorkerFailed = true;
        try { worker.terminate(); } catch { /* ignore */ }
        wsWorker = null;
        const candles = window.BluePeakTerminal && typeof window.BluePeakTerminal.getKlines === 'function'
          ? window.BluePeakTerminal.getKlines()
          : null;
        if (proChart && Array.isArray(candles) && candles.length >= 5) applyWorkspaceIndicatorsFallback(candles);
      };
      wsWorker = worker;
      return wsWorker;
    } catch {
      wsWorkerFailed = true;
      wsWorker = null;
      return null;
    }
  }

  function requestWorkspaceIndicators(candles, symbolTf) {
    const reqId = ++wsIndSeq;
    const last = candles[candles.length - 1];
    wsPendingWorkerMeta = {
      id: reqId,
      symbolTf,
      length: candles.length,
      firstTime: candles[0].time,
      lastTime: last.time,
    };
    const worker = getWorkspaceWorker();
    if (!worker) {
      applyWorkspaceIndicatorsFallback(candles);
      return;
    }
    try {
      worker.postMessage({ id: reqId, candles, options: {} });
    } catch {
      wsWorkerFailed = true;
      applyWorkspaceIndicatorsFallback(candles);
    }
  }

  function mountProChart() {
    const hostEl = host && host.querySelector('#bp-widget-chart-host');
    if (!hostEl || !window.BPChart) return;
    /* A hidden view measures 0px, and Lightweight Charts throws while painting at zero
     * height — so the chart is only created once the widget actually has a size. */
    if (hostEl.clientHeight < 80 || hostEl.clientWidth < 120) return;
    if (!proChart) {
      proChart = window.BPChart.create(hostEl, { isDark: isDarkTheme() });
      if (!proChart) return;
      proChart.setLegend(host.querySelector('#bp-widget-chart-legend'));
      const wsInd = loadWsIndicators();
      for (const def of window.BPChart.INDICATOR_DEFS) {
        const key = def.key;
        proChart.toggle(key, !!wsInd[key]);
      }
      chartSymbol = null;
      chartSymbolTf = null;
      chartSeriesLen = 0;
    }
    syncWorkspaceTimeframePills();
    updateWorkspaceSourceBadge();
    syncWorkspaceLevels();
    refreshProChart(true);
    requestAnimationFrame(() => { try { proChart && proChart.resize(); } catch { /* ignore */ } });
  }

  function refreshProChart(force, detail) {
    updateWorkspaceSourceBadge(detail);
    if (!proChart || !window.BluePeakTerminal) return;
    const candles = typeof window.BluePeakTerminal.getKlines === 'function' ? window.BluePeakTerminal.getKlines() : null;
    const symbol = typeof window.BluePeakTerminal.getSelected === 'function' ? window.BluePeakTerminal.getSelected() : null;
    const tf = typeof window.BluePeakTerminal.getInterval === 'function' ? window.BluePeakTerminal.getInterval() : '';
    const symbolTf = `${symbol}:${tf}`;
    if (!Array.isArray(candles) || candles.length < 5) {
      wsIndSeq += 1;
      wsPendingWorkerMeta = null;
      if (chartSeriesLen > 0 || chartSymbolTf !== symbolTf || force) {
        try { proChart.setData([], null); } catch { /* ignore */ }
      }
      chartSymbol = null;
      chartSymbolTf = symbolTf;
      chartSeriesLen = 0;
      syncWorkspaceLevels();
      const legend = host && host.querySelector('#bp-widget-chart-legend');
      if (legend) legend.textContent = 'Waiting for candle history…';
      return;
    }
    const last = candles[candles.length - 1];
    const key = `${symbolTf}:${candles.length}:${candles[0].time}:${last.time}:${last.open}:${last.high}:${last.low}:${last.close}:${last.vol}`;
    if (!force && key === chartSymbol) return;
    const sameSymbolAndTf = chartSymbolTf === symbolTf;
    const canPreserve = sameSymbolAndTf && chartSeriesLen > 0 && Math.abs(candles.length - chartSeriesLen) <= 5;
    chartSymbol = key;
    chartSymbolTf = symbolTf;
    chartSeriesLen = candles.length;
    try {
      proChart.setData(candles, null, { preserveRange: canPreserve });
      if (!detail || !detail.liveTick) syncWorkspaceLevels();
      requestWorkspaceIndicators(candles, symbolTf);
    } catch { /* a partially built series simply redraws on the next tick */ }
  }

  function scheduleProChartRefresh() {
    if (chartRaf) return;
    chartRaf = requestAnimationFrame(() => {
      chartRaf = 0;
      refreshProChart();
    });
  }

  window.addEventListener('bp:symbol-change', () => {
    chartSymbol = null;
    chartSymbolTf = null;
    chartSeriesLen = 0;
    wsIndSeq += 1;
    wsPendingWorkerMeta = null;
    refreshProChart(true);
  });
  window.addEventListener('bp:timeframe-change', () => {
    chartSymbol = null;
    chartSymbolTf = null;
    chartSeriesLen = 0;
    wsIndSeq += 1;
    wsPendingWorkerMeta = null;
    syncWorkspaceTimeframePills();
    refreshProChart(true);
  });
  window.addEventListener('bp:candles-updated', event => {
    const detail = event && event.detail ? event.detail : null;
    if (detail && detail.liveTick) {
      updateWorkspaceSourceBadge(detail);
      scheduleProChartRefresh();
    } else {
      refreshProChart(false, detail);
    }
  });
  window.addEventListener('bp:trade-levels', () => syncWorkspaceLevels());
  window.addEventListener('bp:precision-change', () => refreshProChart(true));
  window.addEventListener('bp-theme-change', event => {
    const next = event && event.detail && event.detail.theme ? event.detail.theme !== 'light' : isDarkTheme();
    if (host) {
      for (const s of WS_STUDIES) {
        const dot = host.querySelector(`[data-ws-ind="${s.key}"]`)?.parentElement?.querySelector('.bp-swatch');
        if (dot) dot.style.background = next ? s.color : (s.lightColor || s.color);
      }
    }
    if (proChart && typeof proChart.setTheme === 'function') {
      try { proChart.setTheme(next); } catch { /* ignore */ }
    }
  });

  /* The view is toggled by class, so create the chart the first time the board opens. */
  (function watchView() {
    const view = document.getElementById('view-workspace');
    if (!view) return;
    const observer = new MutationObserver(() => {
      if (!view.classList.contains('is-active')) {
        /* The view is display:none now. Lightweight Charts cannot paint at zero size, so
         * the instance is torn down and rebuilt on the next visit instead of erroring in
         * the background. */
        if (proChart) {
          try { proChart.destroy(); } catch { /* already gone */ }
          proChart = null;
          chartSymbol = null;
          chartSymbolTf = null;
          chartSeriesLen = 0;
          wsIndSeq += 1;
          wsPendingWorkerMeta = null;
        }
        return;
      }
      syncWorkspaceTimeframePills();
      updateWorkspaceSourceBadge();
      mountProChart();
      if (proChart) setTimeout(() => { try { proChart.resize(); } catch { /* ignore */ } }, 60);
    });
    observer.observe(view, { attributes: true, attributeFilter: ['class'] });
  })();
  setInterval(() => { if (document.visibilityState === 'visible') refreshProChart(); }, 4000);

  function wireDrag() {
    for (const el of host.querySelectorAll('.bp-widget')) {
      el.addEventListener('pointerdown', onPointerDown);
    }
    for (const handle of host.querySelectorAll('[data-resize]')) {
      handle.addEventListener('pointerdown', onResizeDown);
    }
    for (const button of host.querySelectorAll('[data-widget-hide]')) {
      button.addEventListener('click', () => hide(button.dataset.widgetHide));
    }
    for (const btn of host.querySelectorAll('[data-action="menu"]')) {
      btn.addEventListener('click', () => {
        const widget = btn.closest('.bp-widget');
        if (widget) openMenu(widget, btn);
      });
    }
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const head = event.target.closest('[data-drag-handle]');
    if (!head || event.target.closest('button')) return;
    const widget = head.closest('.bp-widget');
    if (!widget) return;
    dragging = { id: widget.dataset.widget, startX: event.clientX, startY: event.clientY, moved: false, widget, pointerId: event.pointerId };
    widget.classList.add('is-dragging');
    try { widget.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp, { once: true });
    window.addEventListener('pointercancel', onPointerCancel, { once: true });
  }

  function onPointerMove(event) {
    if (!dragging) return;
    const dx = event.clientX - dragging.startX;
    const dy = event.clientY - dragging.startY;
    if (!dragging.moved && Math.hypot(dx, dy) < 6) return;
    dragging.moved = true;
    dragging.widget.style.transform = `translate(${dx}px, ${dy}px)`;
    dragging.widget.style.zIndex = '5';
    /* highlight the widget under the pointer so the drop target is obvious */
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.bp-widget');
    for (const el of host.querySelectorAll('.bp-widget')) el.classList.toggle('is-drop-target', !!target && el === target && el !== dragging.widget);
  }

  function cleanupDrag(pointerId) {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    if (!dragging) return null;
    const current = dragging;
    try { current.widget.releasePointerCapture?.(pointerId ?? current.pointerId); } catch { /* ignore */ }
    current.widget.style.transform = '';
    current.widget.style.zIndex = '';
    current.widget.classList.remove('is-dragging');
    for (const el of host.querySelectorAll('.bp-widget')) el.classList.remove('is-drop-target');
    dragging = null;
    return current;
  }

  function onPointerCancel(event) {
    cleanupDrag(event.pointerId);
  }

  function onPointerUp(event) {
    /* Resolve drop target before removing .is-dragging (pointer-events: none) and transform. */
    const target = dragging && dragging.moved
      ? document.elementFromPoint(event.clientX, event.clientY)?.closest('.bp-widget')
      : null;
    const current = cleanupDrag(event.pointerId);
    if (!current || !current.moved) return;
    const { widget, id } = current;
    if (target && target !== widget) {
      const targetId = target.dataset.widget;
      const order = layout.order.filter(x => !layout.hidden.includes(x));
      const from = order.indexOf(id), to = order.indexOf(targetId);
      if (from > -1 && to > -1) {
        order.splice(from, 1);
        order.splice(to, 0, id);
        layout.order = [...order, ...layout.order.filter(x => !order.includes(x))];
        save(layout);
        render();
      }
    }
  }

  function onResizeDown(event) {
    const id = event.currentTarget.dataset.resize;
    const start = { x: event.clientX, y: event.clientY, w: layout.sizes[id].w, h: layout.sizes[id].h };
    event.preventDefault();
    const move = e => {
      const colWidth = (host.querySelector('.bp-workspace-grid').clientWidth / MAX_COLS) || 80;
      const dw = Math.round((e.clientX - start.x) / colWidth);
      const dh = Math.round((e.clientY - start.y) / 90);
      layout.sizes[id] = {
        w: Math.max(3, Math.min(MAX_COLS, start.w + dw)),
        h: Math.max(1, Math.min(3, start.h + dh)),
      };
      const widget = host.querySelector(`[data-widget="${id}"]`);
      if (widget) { widget.style.setProperty('--w', layout.sizes[id].w); widget.style.setProperty('--h', layout.sizes[id].h); }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      save(layout);
      render();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
  }

  /* Keyboard operation: a small menu anchored to the focused widget. */
  function wireKeyboard() {
    for (const widget of host.querySelectorAll('.bp-widget')) {
      widget.addEventListener('keydown', event => {
        if (event.key.toLowerCase() === 'm' && event.ctrlKey && event.shiftKey) {
          event.preventDefault();
          openMenu(widget);
        }
      });
    }
  }

  let activeMenuCleanup = null;
  let activeAddMenuCleanup = null;

  function closeWorkspaceMenu() {
    if (typeof activeMenuCleanup === 'function') {
      const cleanup = activeMenuCleanup;
      activeMenuCleanup = null;
      cleanup();
    }
    const menu = host?.querySelector('#bp-ws-menu');
    if (menu) {
      menu.hidden = true;
      menu.onclick = null;
    }
  }

  function closeAddMenu() {
    if (typeof activeAddMenuCleanup === 'function') {
      const cleanup = activeAddMenuCleanup;
      activeAddMenuCleanup = null;
      cleanup();
    }
    const existing = host?.querySelector('#bp-ws-addmenu');
    if (existing) existing.remove();
    const button = host?.querySelector('#bp-ws-add');
    if (button) button.setAttribute('aria-expanded', 'false');
  }

  function openMenu(widget, trigger) {
    closeAddMenu();
    closeWorkspaceMenu();
    const id = widget.dataset.widget;
    const meta = WIDGETS[id];
    const menu = host.querySelector('#bp-ws-menu');
    const size = layout.sizes[id];
    const actions = [
      { label: 'Move left', run: () => shift(id, -1) },
      { label: 'Move right', run: () => shift(id, 1) },
      { label: 'Narrower', run: () => resizeBy(id, -1, 0) },
      { label: 'Wider', run: () => resizeBy(id, 1, 0) },
      { label: 'Shorter', run: () => resizeBy(id, 0, -1) },
      { label: 'Taller', run: () => resizeBy(id, 0, 1) },
      meta.removable ? { label: 'Hide widget', run: () => hide(id) } : null,
      { label: 'Reset layout', run: reset },
    ].filter(Boolean);
    menu.innerHTML = actions.map((a, i) => `<li role="none"><button type="button" role="menuitem" data-menu-index="${i}">${a.label}</button></li>`).join('');
    menu.hidden = false;
    const anchorRect = (trigger && typeof trigger.getBoundingClientRect === 'function')
      ? trigger.getBoundingClientRect()
      : widget.getBoundingClientRect();
    const mw = menu.offsetWidth || 170;
    const mh = menu.offsetHeight || 200;
    const maxTop = Math.max(8, window.innerHeight - mh - 8);
    const maxLeft = Math.max(8, window.innerWidth - mw - 8);
    let rawTop = trigger ? anchorRect.bottom + 4 : anchorRect.top + 8;
    if (trigger && anchorRect.bottom + 4 + mh > window.innerHeight - 8 && anchorRect.top - mh - 4 >= 8) {
      rawTop = anchorRect.top - mh - 4;
    }
    const rawLeft = trigger ? anchorRect.left : anchorRect.left + 8;
    menu.style.top = `${Math.max(8, Math.min(rawTop, maxTop))}px`;
    menu.style.left = `${Math.max(8, Math.min(rawLeft, maxLeft))}px`;
    menu.querySelector('button')?.focus();
    const closeOnEscape = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeWorkspaceMenu();
        (trigger && trigger.isConnected ? trigger : widget).focus();
      }
    };
    const closeOnOutside = e => {
      if (!menu.contains(e.target) && (!trigger || !trigger.contains(e.target))) {
        closeWorkspaceMenu();
      }
    };
    const outsideTimer = setTimeout(() => {
      if (activeMenuCleanup) document.addEventListener('click', closeOnOutside);
    }, 0);
    document.addEventListener('keydown', closeOnEscape);
    activeMenuCleanup = () => {
      clearTimeout(outsideTimer);
      document.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('click', closeOnOutside);
    };
    menu.onclick = e => {
      const button = e.target.closest('[data-menu-index]');
      if (!button) return;
      const action = actions[Number(button.dataset.menuIndex)];
      closeWorkspaceMenu();
      action?.run();
      if (widget.isConnected) widget.focus();
    };
    menu.dataset.size = `${size.w}x${size.h}`;
  }

  function shift(id, delta) {
    const visible = layout.order.filter(x => !layout.hidden.includes(x));
    const from = visible.indexOf(id), to = from + delta;
    if (from < 0 || to < 0 || to >= visible.length) return;
    [visible[from], visible[to]] = [visible[to], visible[from]];
    layout.order = [...visible, ...layout.order.filter(x => !visible.includes(x))];
    save(layout); render();
    host.querySelector(`[data-widget="${id}"]`)?.focus();
  }

  function resizeBy(id, dw, dh) {
    const size = layout.sizes[id] || { w: WIDGETS[id].w, h: WIDGETS[id].h };
    layout.sizes[id] = {
      w: Math.max(3, Math.min(MAX_COLS, size.w + dw)),
      h: Math.max(1, Math.min(3, size.h + dh)),
    };
    save(layout); render();
    host.querySelector(`[data-widget="${id}"]`)?.focus();
  }

  function hide(id) {
    if (!WIDGETS[id] || !WIDGETS[id].removable) return;
    if (!layout.hidden.includes(id)) layout.hidden.push(id);
    save(layout); render();
    announce(`${WIDGETS[id].title} hidden. Use Add widget to bring it back.`);
  }

  function show(id) {
    layout.hidden = layout.hidden.filter(x => x !== id);
    save(layout); render();
    announce(`${WIDGETS[id].title} shown.`);
  }

  function reset() {
    layout = defaults();
    save(layout); render();
    announce('Layout reset to the default.');
  }

  function toggleAddMenu(event) {
    const button = event.currentTarget;
    const existing = host.querySelector('#bp-ws-addmenu');
    if (existing) { closeAddMenu(); return; }
    closeWorkspaceMenu();
    closeAddMenu();
    const menu = document.createElement('ul');
    menu.id = 'bp-ws-addmenu';
    menu.className = 'bp-ws-menu';
    menu.setAttribute('role', 'menu');
    const hidden = layout.hidden;
    menu.innerHTML = hidden.length
      ? hidden.map(id => `<li role="none"><button type="button" role="menuitem" data-add="${id}">${WIDGETS[id].title}</button></li>`).join('')
      : '<li role="none"><span class="bp-muted">All widgets are already on the board.</span></li>';
    button.parentElement.append(menu);
    button.setAttribute('aria-expanded', 'true');
    const rect = button.getBoundingClientRect();
    const mw = menu.offsetWidth || 180;
    const mh = menu.offsetHeight || 120;
    const maxTop = Math.max(8, window.innerHeight - mh - 8);
    const maxLeft = Math.max(8, window.innerWidth - mw - 8);
    const rawTop = (rect.bottom + 4 + mh > window.innerHeight - 8 && rect.top - mh - 4 >= 8)
      ? rect.top - mh - 4
      : rect.bottom + 4;
    const rawLeft = rect.right - mw;
    menu.style.top = `${Math.max(8, Math.min(rawTop, maxTop))}px`;
    menu.style.left = `${Math.max(8, Math.min(rawLeft, maxLeft))}px`;
    menu.querySelector('button')?.focus();
    menu.onclick = e => {
      const id = e.target.closest('[data-add]')?.dataset.add;
      if (id) { closeAddMenu(); show(id); button.focus(); }
    };
    const closeOnEscape = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAddMenu();
        button.focus();
      }
    };
    const closeOnOutside = e => {
      if (!menu.contains(e.target) && !button.contains(e.target)) {
        closeAddMenu();
      }
    };
    const outsideTimer = setTimeout(() => {
      if (activeAddMenuCleanup) document.addEventListener('click', closeOnOutside);
    }, 0);
    document.addEventListener('keydown', closeOnEscape);
    activeAddMenuCleanup = () => {
      clearTimeout(outsideTimer);
      document.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('click', closeOnOutside);
    };
  }

  function announce(message) {
    let live = document.querySelector('#bp-ws-live');
    if (!live) {
      live = document.createElement('p');
      live.id = 'bp-ws-live';
      live.className = 'sr-only';
      live.setAttribute('aria-live', 'polite');
      document.body.append(live);
    }
    live.textContent = message;
  }

  function mount() {
    /* the host node is created once; re-mounting after a view switch re-attaches the chart
     * because the canvas lives inside that same node */
    if (proChart && host && !host.isConnected) {
      try { proChart.destroy(); } catch { /* already gone */ }
      proChart = null;
      chartSymbol = null;
      chartSymbolTf = null;
      chartSeriesLen = 0;
      wsIndSeq += 1;
      wsPendingWorkerMeta = null;
    }
    if (!ensureHost()) return;
    syncWorkspaceTimeframePills();
    updateWorkspaceSourceBadge();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();

  window.BPWorkspace = {
    mount, render, reset, show, hide,
    getLayout: () => JSON.parse(JSON.stringify(layout)),
    widgets: WIDGETS,
  };
})();
