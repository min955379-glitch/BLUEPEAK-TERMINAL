/* BluePeak Terminal — command palette (Ctrl/⌘ + K).
 *
 * Original implementation. The keyboard-first palette idea was studied from OpenTerminal
 * (MIT) and cointop (Apache-2.0); no code was copied.
 *
 * Behaviour:
 *   Ctrl/⌘+K  open        ↑ ↓  move        Enter  run        Esc  close
 *   Type to filter across views, assets and actions. Fully keyboard operable, announced
 *   through an aria-live region, and it never traps focus if it is not open.
 */
(function () {
  'use strict';

  const $ = s => document.querySelector(s);
  const ACTIONS = [
    { id: 'view:overview', title: 'Go to Market Overview', hint: 'view', keywords: 'overview home market' },
    { id: 'view:chart', title: 'Go to Chart Studio', hint: 'view', keywords: 'chart studio candles' },
    { id: 'view:workspace', title: 'Go to Workspace', hint: 'view', keywords: 'workspace board widgets layout' },
    { id: 'view:scanners', title: 'Go to Pattern Scanners', hint: 'view', keywords: 'scanner patterns signals' },
    { id: 'view:backtester', title: 'Go to Backtester', hint: 'view', keywords: 'backtest history' },
    { id: 'view:paper', title: 'Go to Paper Trade', hint: 'view', keywords: 'paper simulation' },
    { id: 'view:settings', title: 'Go to Settings', hint: 'view', keywords: 'settings preferences theme' },
    { id: 'action:scan', title: 'Run a strategy scan', hint: 'action', keywords: 'scan run strategies' },
    { id: 'action:refresh', title: 'Refresh market data', hint: 'action', keywords: 'refresh reload data' },
    { id: 'action:deriv', title: 'Reload derivatives context', hint: 'action', keywords: 'funding open interest liquidation' },
    { id: 'action:journal', title: 'Recalculate journal metrics', hint: 'action', keywords: 'journal stats r multiple' },
    { id: 'action:theme', title: 'Toggle light / dark theme', hint: 'action', keywords: 'theme dark light contrast' },
    { id: 'action:alerts', title: 'Open price alerts', hint: 'action', keywords: 'alerts notifications price' },
    { id: 'action:shortcuts', title: 'Show keyboard shortcuts', hint: 'action', keywords: 'keyboard shortcuts help keys' },
    { id: 'action:clear-cache', title: 'Clear cached market data', hint: 'action', keywords: 'cache clear reset storage' },
  ];

  let elements = null;
  let items = [];
  let active = 0;
  let open = false;
  let previousFocus = null;

  function assetItems() {
    const assets = (window.BPChartAssets || window.__bpAssets || []) || [];
    return assets.map(a => ({
      id: `asset:${a.symbol}`,
      title: a.name || a.symbol,
      hint: a.ticker || a.symbol,
      keywords: `${a.symbol} ${a.name || ''} ${a.ticker || ''}`.toLowerCase(),
    }));
  }

  function build() {
    if (elements) return elements;
    const host = document.createElement('div');
    host.className = 'bp-palette';
    host.hidden = true;
    host.innerHTML = `
      <div class="bp-palette-backdrop" data-palette-close></div>
      <div class="bp-palette-dialog" role="dialog" aria-modal="true" aria-labelledby="bp-palette-label">
        <label id="bp-palette-label" class="sr-only" for="bp-palette-input">Search views, assets and actions</label>
        <div class="bp-palette-search">
          <span aria-hidden="true">⌕</span>
          <input id="bp-palette-input" type="text" placeholder="Search views, assets and actions…" autocomplete="off" spellcheck="false" aria-autocomplete="list" aria-controls="bp-palette-list" aria-expanded="true">
          <kbd>Esc</kbd>
        </div>
        <ul id="bp-palette-list" class="bp-palette-list" role="listbox" aria-label="Commands"></ul>
        <div class="bp-palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>Enter</kbd> run</span><span id="bp-palette-status" class="sr-only" aria-live="polite"></span></div>
      </div>`;
    document.body.append(host);

    const input = host.querySelector('#bp-palette-input');
    const list = host.querySelector('#bp-palette-list');

    host.addEventListener('click', e => {
      if (e.target.closest('[data-palette-close]')) close();
      const li = e.target.closest('[role="option"]');
      if (li) { active = Number(li.dataset.index); run(active); }
    });
    input.addEventListener('input', () => filter(input.value));
    input.addEventListener('keydown', onKeyDown);
    host.querySelector('.bp-palette-backdrop').addEventListener('click', close);

    elements = { host, input, list, status: host.querySelector('#bp-palette-status') };
    return elements;
  }

  function filter(query) {
    const q = String(query || '').trim().toLowerCase();
    const all = [...ACTIONS, ...assetItems()];
    items = !q ? all.slice(0, 40) : all
      .map(item => {
        const haystack = `${item.title} ${item.keywords || ''}`.toLowerCase();
        let score = 0;
        if (haystack.startsWith(q)) score = 100;
        else if (haystack.includes(q)) score = 50;
        /* subsequence match keeps "mktov" finding "Market Overview" */
        else {
          let i = 0;
          for (const ch of q) { i = haystack.indexOf(ch, i); if (i === -1) break; i++; }
          if (i !== -1) score = 10;
        }
        return { item, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map(x => x.item);
    active = 0;
    paint();
  }

  function paint() {
    const { list, status } = elements;
    if (!items.length) {
      list.innerHTML = '<li class="bp-palette-empty" role="presentation">No matches. Try a coin name, a view, or an action.</li>';
      if (status) status.textContent = 'No matches';
      return;
    }
    list.innerHTML = items.map((item, index) => `
      <li role="option" id="bp-palette-opt-${index}" data-index="${index}" aria-selected="${index === active}" class="${index === active ? 'is-active' : ''}">
        <span class="bp-palette-title">${escapeHtml(item.title)}</span>
        <span class="bp-palette-hint">${escapeHtml(item.hint || '')}</span>
      </li>`).join('');
    if (status) status.textContent = `${items.length} result${items.length === 1 ? '' : 's'}`;
    const input = elements.input;
    input.setAttribute('aria-activedescendant', `bp-palette-opt-${active}`);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function move(delta) {
    if (!items.length) return;
    active = (active + delta + items.length) % items.length;
    const list = elements.list;
    [...list.children].forEach((li, index) => {
      li.classList.toggle('is-active', index === active);
      li.setAttribute('aria-selected', String(index === active));
    });
    const node = list.children[active];
    if (node && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
    elements.input.setAttribute('aria-activedescendant', `bp-palette-opt-${active}`);
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
    else if (event.key === 'Enter') { event.preventDefault(); run(active); }
    else if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'Tab') {
      /* the palette has one focusable control; keep focus on it */
      event.preventDefault();
    }
  }

  function run(index) {
    const item = items[index];
    if (!item) return;
    close();
    const [kind, value] = item.id.split(':');
    if (kind === 'view') {
      if (typeof window.bpSetPage === 'function') window.bpSetPage(value);
      return;
    }
    if (kind === 'asset') {
      if (window.BluePeakTerminal && typeof window.BluePeakTerminal.loadAssetTimeframe === 'function') {
        window.BluePeakTerminal.loadAssetTimeframe(value, window.BluePeakTerminal.getInterval?.() || '1h');
      }
      if (typeof window.bpSetPage === 'function') window.bpSetPage('chart');
      return;
    }
    switch (value) {
      case 'scan': {
        if (typeof window.bpSetPage === 'function') window.bpSetPage('scanners');
        const startedAt = Date.now();
        let tabActivated = false;
        const attempt = () => {
          const stratTab = document.querySelector('[data-bp-tab="strategies"]');
          const stratBtn = document.querySelector('#bp-run-strategies');
          if (stratTab && stratBtn) {
            if (!stratTab.classList.contains('is-active')) {
              stratTab.click();
              tabActivated = true;
              requestAnimationFrame(() => {
                if (!stratTab.classList.contains('is-active')) stratTab.click();
                stratBtn.click();
              });
              return;
            }
            if (tabActivated || stratTab.classList.contains('is-active')) {
              stratBtn.click();
              return;
            }
          }
          if (Date.now() - startedAt < 3000) {
            requestAnimationFrame(attempt);
          } else {
            document.querySelector('#bp-scan')?.click();
          }
        };
        requestAnimationFrame(attempt);
        break;
      }
      case 'refresh':
        if (window.BluePeakTerminal && typeof window.BluePeakTerminal.refreshMarketOverview === 'function') window.BluePeakTerminal.refreshMarketOverview();
        break;
      case 'deriv':
        window.BPDerivUI?.DerivativesView?.load(true);
        break;
      case 'journal':
        window.BPDerivUI?.JournalView?.render();
        break;
      case 'theme':
        document.querySelector('[data-bp-theme-toggle]')?.click();
        break;
      case 'alerts':
        document.querySelector('#open-alerts')?.click();
        break;
      case 'shortcuts':
        document.querySelector('#shortcuts-dialog')?.showModal?.();
        break;
      case 'clear-cache': {
        let cleared = 0;
        try { window.BPData?.createCache({ prefix: 'bp_dl2:' }).clearAll(); window.BPData?.createCache({ prefix: 'bp_deriv2:', session: true }).clearAll(); } catch { /* noop */ }
        const cachePrefixes = ['bp_dl2:', 'bp_deriv2:', 'bp_klines_v1:'];
        const cacheKeys = ['bp_market_overview_cache_v1', 'bp_ticker_24h_cache_v1', 'bp_last_full_scan_snapshot_v2'];
        for (const storeName of ['localStorage', 'sessionStorage']) {
          try {
            const store = window[storeName];
            if (!store) continue;
            const keys = [];
            for (let i = 0; i < store.length; i++) {
              const k = store.key(i);
              if (k && (cacheKeys.includes(k) || cachePrefixes.some(p => k.startsWith(p)))) keys.push(k);
            }
            for (const k of keys) { store.removeItem(k); cleared++; }
          } catch { /* storage blocked */ }
        }
        const msg = cleared > 0
          ? `Cleared ${cleared} cached market entr${cleared === 1 ? 'y' : 'ies'}. The next load will fetch fresh values.`
          : 'Cached market data cleared. The next load will fetch fresh values.';
        if (window.bpToast && typeof window.bpToast.success === 'function') {
          window.bpToast.success('Cache cleared', msg);
        }
        window.dispatchEvent(new CustomEvent('bp:toast', { detail: { message: msg } }));
        break;
      }
      default: break;
    }
  }

  function show() {
    if (open) return;
    build();
    previousFocus = document.activeElement;
    open = true;
    elements.host.hidden = false;
    elements.host.classList.add('is-open');
    document.documentElement.classList.add('bp-palette-open');
    elements.input.value = '';
    filter('');
    requestAnimationFrame(() => elements.input.focus());
  }

  function close() {
    if (!open) return;
    open = false;
    elements.host.hidden = true;
    elements.host.classList.remove('is-open');
    document.documentElement.classList.remove('bp-palette-open');
    if (previousFocus && previousFocus.focus) previousFocus.focus();
  }

  function toggle() { open ? close() : show(); }

  document.addEventListener('keydown', event => {
    const isK = (event.key || '').toLowerCase() === 'k';
    if (isK && (event.metaKey || event.ctrlKey)) { event.preventDefault(); toggle(); return; }
    /* Escape closes even when focus has drifted out of the input */
    if (open && event.key === 'Escape') { event.preventDefault(); close(); }
  });

  /* expose for the topbar button and for tests */
  window.BPCommandPalette = { show, close, toggle, isOpen: () => open };

  document.addEventListener('DOMContentLoaded', () => {
    const assets = window.__bpAssets || [];
    if (!assets.length) {
      /* market-core owns the asset list; read it once it is ready */
      const timer = setInterval(() => {
        if (Array.isArray(window.__bpAssets) && window.__bpAssets.length) { clearInterval(timer); }
      }, 250);
      setTimeout(() => clearInterval(timer), 10000);
    }
  });
})();
