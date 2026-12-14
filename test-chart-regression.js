/* Black-box regression tests for chart rendering, indicator worker, market-core
 * fallbacks/sync, scanner/journal, derivatives health, and alerts contracts.
 *
 * Run with: node test-chart-regression.js (or via `npm test`).
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const tests = [];
function check(name, fn) {
  tests.push({ name, fn });
}

function makeCandles(count, { startTime = Date.UTC(2026, 10, 1), stepMs = 3_600_000, basePrice = 67500 } = {}) {
  const out = [];
  let price = basePrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    price = Math.max(1, price + Math.sin(i / 6) * (basePrice * 0.004) + 1.25);
    out.push({
      time: startTime + i * stepMs,
      open,
      high: Math.max(open, price) + basePrice * 0.002,
      low: Math.min(open, price) - basePrice * 0.002,
      close: price,
      vol: 120 + (i % 11) * 9,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ shared DOM & LWCharts mocks */

const VOID_TAGS = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'i']);

function parseHtmlInto(parent, html, doc) {
  const str = String(html == null ? '' : html);
  const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  const stack = [parent];
  let m;
  while ((m = tokenRe.exec(str))) {
    if (m[4] !== undefined) {
      const txt = m[4];
      const cur = stack[stack.length - 1];
      if (cur && txt) {
        cur._rawText = (cur._rawText || '') + txt;
      }
      continue;
    }
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrStr = m[3] || '';
    if (isClose) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName.toLowerCase() === tag) {
          const closed = stack[i];
          stack.length = i;
          if (tag === 'select') {
            const opts = closed.querySelectorAll('option');
            const selOpt = opts.find(o => o.selected) || opts[0];
            if (selOpt) closed.value = selOpt.value || selOpt.textContent;
          }
          break;
        }
      }
      continue;
    }
    const el = new FakeElement(tag, doc);
    const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrStr))) {
      const k = am[1];
      const v = am[2] ?? am[3] ?? am[4] ?? '';
      if (k === 'class') el.className = v;
      else if (k === 'checked') el.checked = true;
      else if (k === 'hidden') el.hidden = true;
      else if (k === 'selected') el.selected = true;
      else if (k === 'disabled') el.disabled = true;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v);
    }
    const cur = stack[stack.length - 1];
    cur.append(el);
    if (tag === 'option') el._inSelect = cur;
    if (!VOID_TAGS.has(tag) && !attrStr.trim().endsWith('/')) {
      stack.push(el);
    }
  }
  if (parent.tagName === 'SELECT') {
    const opts = parent.querySelectorAll('option');
    const selOpt = opts.find(o => o.selected) || opts[0];
    if (selOpt) parent.value = selOpt.value || selOpt.textContent;
  }
}

function matchSimpleSelector(el, part) {
  if (!part) return false;
  let rest = part.trim();
  if (!rest) return false;
  // Extract tag prefix if present
  const tagM = /^([a-zA-Z0-9_-]+)/.exec(rest);
  if (tagM) {
    if (el.tagName.toLowerCase() !== tagM[1].toLowerCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  while (rest.length) {
    if (rest[0] === '#') {
      const idM = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!idM || el.id !== idM[1]) return false;
      rest = rest.slice(idM[0].length);
    } else if (rest[0] === '.') {
      const clsM = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!clsM || !el.classList.contains(clsM[1])) return false;
      rest = rest.slice(clsM[0].length);
    } else if (rest[0] === '[') {
      const attrM = /^\[([^=\]]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
      if (!attrM) return false;
      const attr = attrM[1];
      const val = attrM[2] ?? attrM[3] ?? attrM[4];
      let actual = el.getAttribute(attr);
      if (actual === null && attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(el.dataset, camel)) actual = el.dataset[camel];
      }
      if (val === undefined ? actual === null : actual !== val) return false;
      rest = rest.slice(attrM[0].length);
    } else {
      return false;
    }
  }
  return true;
}

class FakeElement {
  constructor(tagName = 'div', ownerDoc = null) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDoc;
    this.id = '';
    this.children = [];
    this.childNodes = this.children;
    this.parentNode = null;
    this.parentElement = null;
    this.attrs = {};
    this.dataset = {};
    this.style = {
      setProperty: (k, v) => { this.style[k] = v; },
      removeProperty: (k) => { delete this.style[k]; },
    };
    this.listeners = {};
    this._className = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.selected = false;
    this.value = '';
    this.clientWidth = 800;
    this.clientHeight = 420;
    this.offsetWidth = 800;
    this.offsetHeight = 420;
    this.scrollLeft = 0;
    this._innerHTML = '';
    this.innerHTMLSets = 0;
    this._rawText = '';
    this.open = false;
    this.classList = {
      add: (...xs) => xs.forEach(x => this._classSet().add(x)),
      remove: (...xs) => xs.forEach(x => this._classSet().delete(x)),
      contains: x => this._classSet().has(x),
      toggle: (x, on) => {
        const set = this._classSet();
        if (on === undefined) on = !set.has(x);
        if (on) set.add(x); else set.delete(x);
        return on;
      },
    };
  }
  _classSet() {
    if (!this._classes) this._classes = new Set(this._className.split(/\s+/).filter(Boolean));
    return this._classes;
  }
  set className(val) {
    this._className = String(val || '');
    this._classes = new Set(this._className.split(/\s+/).filter(Boolean));
  }
  get className() { return [...this._classSet()].join(' '); }
  get childElementCount() { return this.children.length; }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return !this.ownerDocument || cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement || cur.id === 'view-workspace' || cur.tagName === 'MAIN';
  }
  set innerHTML(val) {
    this.innerHTMLSets += 1;
    this._innerHTML = String(val == null ? '' : val);
    this._rawText = '';
    for (const c of this.children) { c.parentNode = null; c.parentElement = null; }
    this.children = [];
    this.childNodes = this.children;
    if (this._innerHTML) parseHtmlInto(this, this._innerHTML, this.ownerDocument);
  }
  insertAdjacentHTML(pos, html) {
    if (pos === 'beforeend' && html) parseHtmlInto(this, String(html), this.ownerDocument);
  }
  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    return `<${tag}>${this.innerHTML || this.textContent}</${tag}>`;
  }
  get innerHTML() {
    if (this.children.length && !this._innerHTML) {
      return this.children.map(c => `<${c.tagName.toLowerCase()}>${c.innerHTML || c.textContent}</${c.tagName.toLowerCase()}>`).join('');
    }
    return this._innerHTML;
  }
  set textContent(val) {
    this._rawText = String(val == null ? '' : val);
    this._innerHTML = '';
    for (const c of this.children) { c.parentNode = null; c.parentElement = null; }
    this.children = [];
    this.childNodes = this.children;
  }
  get textContent() {
    if (this.children.length) return (this._rawText || '') + this.children.map(c => c.textContent).join('');
    if (this._rawText) return this._rawText;
    return this._innerHTML.replace(/<[^>]+>/g, '');
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'id') this.id = String(v);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) {
    if (k === 'id' && this.id) return this.id;
    return this.attrs[k] ?? null;
  }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) {
    if (this.listeners[type]) this.listeners[type] = this.listeners[type].filter(f => f !== fn);
  }
  dispatchEvent(ev) {
    if (!ev) return true;
    if (!ev.target) ev.target = this;
    if (!ev.stopPropagation) ev.stopPropagation = () => { ev.cancelBubble = true; };
    if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
    let cur = this;
    while (cur && !ev.cancelBubble) {
      const propHandler = cur['on' + ev.type];
      if (typeof propHandler === 'function') propHandler.call(cur, ev);
      for (const fn of [...(cur.listeners[ev.type] || [])]) fn(ev);
      if (ev.bubbles === false) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      if (n.textContent !== undefined && n.tagName === undefined) {
        this._rawText = (this._rawText || '') + n.textContent;
        continue;
      }
      if (n.parentNode) n.parentNode.removeChild(n);
      this.children.push(n);
      n.parentNode = this;
      n.parentElement = this;
    }
  }
  appendChild(n) { this.append(n); return n; }
  insertBefore(n, ref) {
    if (!n || typeof n !== 'object') return n;
    if (n.parentNode) n.parentNode.removeChild(n);
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx < 0) this.children.push(n);
    else this.children.splice(idx, 0, n);
    n.parentNode = this;
    n.parentElement = this;
    return n;
  }
  removeChild(n) {
    const idx = this.children.indexOf(n);
    if (idx >= 0) this.children.splice(idx, 1);
    n.parentNode = null;
    n.parentElement = null;
    return n;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) {
    for (const n of this.children) { n.parentNode = null; n.parentElement = null; }
    this.children = [];
    this.childNodes = this.children;
    this._rawText = '';
    this._innerHTML = '';
    this.append(...nodes);
  }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) {
      if (n.matches(sel)) return n;
    }
    return null;
  }
  matches(sel) {
    if (!sel) return false;
    for (const branch of String(sel).split(',').map(s => s.trim())) {
      const tokens = branch.split(/\s+/).filter(Boolean);
      if (!tokens.length) continue;
      if (!matchSimpleSelector(this, tokens[tokens.length - 1])) continue;
      let ok = true;
      let cur = this.parentNode;
      for (let i = tokens.length - 2; i >= 0; i--) {
        while (cur && !matchSimpleSelector(cur, tokens[i])) cur = cur.parentNode;
        if (!cur) { ok = false; break; }
        cur = cur.parentNode;
      }
      if (ok) return true;
    }
    return false;
  }
  querySelectorAll(sel) {
    const all = [];
    const walk = node => {
      for (const c of node.children || []) {
        all.push(c);
        walk(c);
      }
    };
    walk(this);
    return all.filter(n => n.matches(sel));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() { return { top: 0, left: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight }; }
  getClientRects() { return [this.getBoundingClientRect()]; }
  scrollIntoView() {}
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  getContext() {
    return {
      fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '', textAlign: 'left',
      globalAlpha: 1, shadowBlur: 0, shadowColor: 'transparent',
      setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {},
      beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, rect() {}, clip() {},
      closePath() {}, fill() {}, stroke() {}, save() {}, restore() {},
      setLineDash() {}, fillText() {}, measureText: t => ({ width: String(t || '').length * 6 }),
      createLinearGradient: () => ({ addColorStop() {} }),
    };
  }
}

function createMockLightweightCharts(rafQueue) {
  const createdCharts = [];
  const lib = {
    ColorType: { Solid: 'solid' },
    CrosshairMode: { Normal: 0 },
    CandlestickSeries: 'CandlestickSeries',
    HistogramSeries: 'HistogramSeries',
    LineSeries: 'LineSeries',
    createChart(container, chartOptions) {
      const seriesList = [];
      const panes = [{ index: 0, height: 300, setHeight() {}, paneIndex: () => 0 }];
      let dataLen = 0;
      let visibleRange = null;
      let fitPending = false;
      const rangeCalls = [];
      const fitCalls = [];
      let crosshairHandler = null;
      const logicalSubs = [];

      function scheduleFit() {
        fitPending = true;
        fitCalls.push({ at: Date.now(), dataLen });
        rafQueue.push(() => {
          if (!fitPending) return;
          fitPending = false;
          visibleRange = dataLen > 0 ? { from: 0, to: Math.max(0, dataLen - 1) } : null;
        });
      }

      const timeScaleObj = {
        fitContent() { scheduleFit(); },
        getVisibleLogicalRange() {
          if (visibleRange) return { ...visibleRange };
          if (!dataLen) return null;
          return { from: Math.max(0, dataLen - 115), to: dataLen + 3 };
        },
        setVisibleLogicalRange(r) {
          fitPending = false;
          visibleRange = r ? { ...r } : null;
          rangeCalls.push(r ? { ...r } : null);
          for (const cb of logicalSubs) cb(visibleRange);
        },
        subscribeVisibleLogicalRangeChange(cb) { logicalSubs.push(cb); },
        unsubscribeVisibleLogicalRangeChange(cb) {
          const i = logicalSubs.indexOf(cb);
          if (i >= 0) logicalSubs.splice(i, 1);
        },
        applyOptions(o) { Object.assign(chartOptions.timeScale, o); },
      };

      const chartObj = {
        _options: chartOptions,
        _seriesList: seriesList,
        _rangeCalls: rangeCalls,
        _fitCalls: fitCalls,
        _triggerCrosshair(param) { if (crosshairHandler) crosshairHandler(param); },
        _triggerLogicalRange(r) {
          visibleRange = r ? { ...r } : null;
          for (const cb of logicalSubs) cb(visibleRange);
        },
        addSeries(type, opts, paneIndex = 0) {
          const priceLines = [];
          const s = {
            type,
            opts: { ...(opts || {}) },
            paneIndex,
            data: [],
            setDataCalls: 0,
            priceLines,
            setData(arr) {
              s.setDataCalls += 1;
              s.data = Array.isArray(arr) ? arr.slice() : [];
              if (type === 'CandlestickSeries') {
                dataLen = s.data.length;
                if (dataLen === 0) visibleRange = null;
              }
            },
            applyOptions(next) { Object.assign(s.opts, next); },
            createPriceLine(lineOpts) {
              const line = { ...lineOpts, removed: false };
              priceLines.push(line);
              return line;
            },
            removePriceLine(line) {
              line.removed = true;
              const idx = priceLines.indexOf(line);
              if (idx >= 0) priceLines.splice(idx, 1);
            },
          };
          seriesList.push(s);
          return s;
        },
        removeSeries(s) {
          const idx = seriesList.indexOf(s);
          if (idx >= 0) seriesList.splice(idx, 1);
        },
        addPane() {
          const idx = panes.length;
          const p = { index: idx, height: 100, setHeight(h) { p.height = h; }, paneIndex: () => idx };
          panes.push(p);
          return p;
        },
        removePane(idx) {
          const pos = panes.findIndex(p => p.paneIndex() === idx);
          if (pos > 0) panes.splice(pos, 1);
        },
        priceScale() { return { applyOptions() {} }; },
        timeScale() { return timeScaleObj; },
        subscribeCrosshairMove(cb) { crosshairHandler = cb; },
        applyOptions(next) { Object.assign(chartOptions, next); },
        resize() {},
        remove() { chartObj._removed = true; },
      };

      const canvas = new FakeElement('canvas');
      container.appendChild(canvas);
      createdCharts.push(chartObj);
      return chartObj;
    },
  };
  return { lib, createdCharts };
}

/* ================================================================== M1: bluepeak-chart.js */

check('BPChart.create sets fixLeftEdge:true, lockVisibleTimeRangeOnResize:false, wires ResizeObserver, and exposes setIndicators/fit/setLevels', () => {
  const chartSource = fs.readFileSync(path.join(__dirname, 'bluepeak-chart.js'), 'utf8');
  const rafQueue = [];
  const { lib, createdCharts } = createMockLightweightCharts(rafQueue);
  const observers = [];
  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      observers.push(this);
    }
    observe(el) { this.observed.push(el); }
    disconnect() { this.disconnected = true; }
  }
  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map,
    document: { getElementById: () => null },
    globalThis: null,
    LightweightCharts: lib,
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    module: { exports: {} },
    exports: {},
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(chartSource, sandbox);
  const BPChart = sandbox.module.exports;

  const container = new FakeElement('div');
  const ctrl = BPChart.create(container, { isDark: true });
  assert.ok(ctrl, 'BPChart.create returns controller');
  assert.equal(typeof ctrl.setIndicators, 'function', 'exposes setIndicators()');
  assert.equal(typeof ctrl.fit, 'function', 'exposes fit()');
  assert.equal(typeof ctrl.setLevels, 'function', 'exposes setLevels()');

  const chart = createdCharts[0];
  assert.equal(chart._options.timeScale.fixLeftEdge, true, 'timeScale.fixLeftEdge must be true');
  assert.equal(chart._options.timeScale.lockVisibleTimeRangeOnResize, false, 'lockVisibleTimeRangeOnResize must be false when fixLeftEdge is true');
  assert.equal(observers.length, 1, 'ResizeObserver must be attached to container');
  assert.equal(observers[0].observed[0], container, 'ResizeObserver observes the chart container');

  ctrl.destroy();
  assert.equal(observers[0].disconnected, true, 'destroy() disconnects ResizeObserver');
});

check('BPChart.setData([]) clears stale candles/volume/overlays, updates legend, and guards preserveRange races & jumps', () => {
  const chartSource = fs.readFileSync(path.join(__dirname, 'bluepeak-chart.js'), 'utf8');
  const rafQueue = [];
  const flushRaf = () => {
    while (rafQueue.length) {
      const fn = rafQueue.shift();
      fn();
    }
  };
  const { lib, createdCharts } = createMockLightweightCharts(rafQueue);
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; }
    observe() {}
    disconnect() {}
  }
  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map,
    document: { getElementById: () => null },
    globalThis: null,
    LightweightCharts: lib,
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    module: { exports: {} },
    exports: {},
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(chartSource, sandbox);
  const BPChart = sandbox.module.exports;

  const container = new FakeElement('div');
  const legend = new FakeElement('div');
  const ctrl = BPChart.create(container, { isDark: true });
  ctrl.setLegend(legend);
  const chart = createdCharts[0];
  const candleSeries = chart._seriesList.find(s => s.type === 'CandlestickSeries');
  const volumeSeries = chart._seriesList.find(s => s.type === 'HistogramSeries');

  // 1. Pre-fit rAF race: setData(500) then immediate preserveRange:true and toggle() BEFORE rAF flushes
  const bars500 = makeCandles(500);
  ctrl.setData(bars500, null, { preserveRange: false });
  assert.ok(chart._fitCalls.length >= 1, 'initial setData queues fitContent');

  ctrl.setData(bars500, null, { preserveRange: true });
  ctrl.toggle('sma50', true);
  assert.equal(chart._rangeCalls.length, 0, 'pre-fit same-frame preserveRange/toggle must NOT clobber queued fitContent with partial slice');
  flushRaf();
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), { from: 0, to: 499 }, 'after rAF flushes, full 500-bar range is visible');

  // 2. setIndicators() does NOT clobber visible range or re-call candleSeries.setData
  chart.timeScale().setVisibleLogicalRange({ from: 120, to: 280 });
  const candleSetCallsBeforeInd = candleSeries.setDataCalls;
  const computed = BPChart.computeAll(bars500);
  ctrl.setIndicators(computed);
  assert.equal(candleSeries.setDataCalls, candleSetCallsBeforeInd, 'setIndicators must not re-set candle series data');
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), { from: 120, to: 280 }, 'setIndicators preserves existing visible range');

  // 3. paintLegend precision on BTC-priced asset (no Math.max(6, ...) decimal bloat)
  assert.doesNotMatch(legend.innerHTML, /\d+\.\d{5,}/, 'high-priced BTC legend values must not print 6 trailing decimal places');

  // 4. Continuity guards: 91 -> 500 demo->live jump must refit instead of preserving [10..80]
  const bars91 = makeCandles(91);
  ctrl.setData(bars91, null, { preserveRange: false });
  flushRaf();
  chart.timeScale().setVisibleLogicalRange({ from: 10, to: 80 });
  const fitsBeforeDemoToLive = chart._fitCalls.length;
  ctrl.setData(bars500, null, { preserveRange: true });
  assert.ok(chart._fitCalls.length > fitsBeforeDemoToLive, '91 -> 500 demo->live length jump must call fit() instead of preserving stale range');
  flushRaf();

  // 5. Continuity guards: +500 history prepend (500 -> 1000) must refit instead of locking onto old raw indices
  chart.timeScale().setVisibleLogicalRange({ from: 400, to: 499 });
  const fitsBeforePrepend = chart._fitCalls.length;
  const bars1000 = makeCandles(1000, { startTime: Date.UTC(2026, 9, 1) });
  ctrl.setData(bars1000, null, { preserveRange: true });
  assert.ok(chart._fitCalls.length > fitsBeforePrepend, '500 -> 1000 history prepend must not lock onto stale raw bar indices');
  flushRaf();

  // 6. Minor live tick (1000 -> 1001) after fit completed preserves user range
  chart.timeScale().setVisibleLogicalRange({ from: 250, to: 450 });
  const rangeCallsBeforeTick = chart._rangeCalls.length;
  const bars1001 = [...bars1000, {
    time: bars1000[999].time + 3_600_000,
    open: bars1000[999].close,
    high: bars1000[999].close + 50,
    low: bars1000[999].close - 50,
    close: bars1000[999].close + 10,
    vol: 200,
  }];
  ctrl.setData(bars1001, null, { preserveRange: true });
  assert.ok(chart._rangeCalls.length > rangeCallsBeforeTick, '1000 -> 1001 live tick preserves visible range');
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), { from: 250, to: 450 });

  // 7. setLevels adds price lines and clears previous lines on []
  ctrl.setLevels([
    { price: 67000, label: 'ENTRY', color: '#38BDF8' },
    { price: 66000, label: 'SL', color: '#F23645' },
  ]);
  assert.equal(candleSeries.priceLines.length, 2, 'setLevels creates price lines');
  ctrl.setLevels([]);
  assert.equal(candleSeries.priceLines.length, 0, 'setLevels([]) clears prior price lines');

  // 8. ResizeObserver refits when !hasUserZoomedOrPanned, and respects user zoom/pan once interacted
  const bars200 = makeCandles(200);
  ctrl.setData(bars200, null, { preserveRange: false });
  flushRaf();
  const fitsBeforeResize = chart._fitCalls.length;
  // Simulate ResizeObserver callback while !hasUserZoomedOrPanned
  // (re-using a chart created with captured ResizeObserver in the next assertion or via api.resize)
  ctrl.resize();
  assert.ok(chart._fitCalls.length > fitsBeforeResize, 'api.resize() refits when user has not zoomed/panned');

  // 9. Empty setData([]) clears stale bars & updates legend
  ctrl.setData([], null);
  assert.equal(candleSeries.data.length, 0, 'setData([]) clears candle series');
  assert.equal(volumeSeries.data.length, 0, 'setData([]) clears volume series');
  assert.match(legend.textContent, /Waiting for candle history/i);
});

check('BPChart.setData([], ...) and setData(..., { preserveRange: false }) reset savedRange and hasUserZoomedOrPanned across switches', () => {
  const chartSource = fs.readFileSync(path.join(__dirname, 'bluepeak-chart.js'), 'utf8');
  const rafQueue = [];
  const flushRaf = () => {
    while (rafQueue.length) rafQueue.shift()();
  };
  const { lib, createdCharts } = createMockLightweightCharts(rafQueue);
  const winListeners = {};
  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map,
    document: { getElementById: () => null },
    globalThis: null,
    LightweightCharts: lib,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    addEventListener: (k, fn) => { (winListeners[k] ??= []).push(fn); },
    removeEventListener: (k, fn) => {
      if (winListeners[k]) winListeners[k] = winListeners[k].filter(f => f !== fn);
    },
    dispatchEvent: ev => { for (const fn of [...(winListeners[ev.type] || [])]) fn(ev); },
    module: { exports: {} },
    exports: {},
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(chartSource, sandbox);
  const BPChart = sandbox.module.exports;

  const container = new FakeElement('div');
  const ctrl = BPChart.create(container, { isDark: true });
  const chart = createdCharts[0];

  // Load Symbol A (500 bars) and flush initial fit
  const symABars = makeCandles(500, { basePrice: 67500 });
  ctrl.setData(symABars, null, { preserveRange: false });
  flushRaf();

  // Simulate user gesture zoom/pan on Symbol A
  container.dispatchEvent({ type: 'pointerdown' });
  chart._triggerLogicalRange({ from: 150, to: 300 });
  sandbox.dispatchEvent({ type: 'pointerup' });

  const fitsWhileZoomed = chart._fitCalls.length;
  ctrl.resize();
  assert.equal(chart._fitCalls.length, fitsWhileZoomed, 'resize() must NOT refit while hasUserZoomedOrPanned is true');

  // Switch Path A: clear with setData([], null) then load Symbol B (500 bars) with preserveRange:true
  ctrl.setData([], null);
  chart._rangeCalls.length = 0;
  const fitsBeforeEmptySwitch = chart._fitCalls.length;
  const symBBars = makeCandles(500, { basePrice: 3500 });
  ctrl.setData(symBBars, null, { preserveRange: true });
  assert.equal(chart._rangeCalls.length, 0, 'after setData([], ...), subsequent setData must not inherit prior savedRange');
  assert.ok(chart._fitCalls.length > fitsBeforeEmptySwitch, 'after setData([], ...), subsequent setData calls fit()');
  flushRaf();
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), { from: 0, to: 499 }, 'Symbol B fits full range');

  const fitsAfterEmptySwitchResize = chart._fitCalls.length;
  ctrl.resize();
  assert.ok(chart._fitCalls.length > fitsAfterEmptySwitchResize, 'setData([], ...) resets hasUserZoomedOrPanned so resize() refits');

  // Switch Path B: user zooms Symbol B, then direct setData(symCBars, null, { preserveRange: false })
  container.dispatchEvent({ type: 'pointerdown' });
  chart._triggerLogicalRange({ from: 180, to: 320 });
  sandbox.dispatchEvent({ type: 'pointerup' });
  const fitsWhileZoomedB = chart._fitCalls.length;
  ctrl.resize();
  assert.equal(chart._fitCalls.length, fitsWhileZoomedB, 'resize() respects user zoom on Symbol B');

  chart._rangeCalls.length = 0;
  const fitsBeforeDirectSwitch = chart._fitCalls.length;
  const symCBars = makeCandles(500, { basePrice: 170 });
  ctrl.setData(symCBars, null, { preserveRange: false });
  assert.equal(chart._rangeCalls.length, 0, 'preserveRange:false must not inherit prior savedRange');
  assert.ok(chart._fitCalls.length > fitsBeforeDirectSwitch, 'preserveRange:false calls fit()');
  flushRaf();
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), { from: 0, to: 499 }, 'Symbol C fits full range');

  const fitsAfterDirectSwitchResize = chart._fitCalls.length;
  ctrl.resize();
  assert.ok(chart._fitCalls.length > fitsAfterDirectSwitchResize, 'preserveRange:false resets hasUserZoomedOrPanned so resize() refits');
});

/* ================================================================== M1: indicators-worker.js */

check('indicators-worker.js loads bluepeak-chart.js and handles { id, candles, options } -> { id, indicators } and error', () => {
  const workerSource = fs.readFileSync(path.join(__dirname, 'indicators-worker.js'), 'utf8');
  const chartSource = fs.readFileSync(path.join(__dirname, 'bluepeak-chart.js'), 'utf8');
  const posted = [];

  const sandbox = {
    console, Date, Math, Number, Array, Object, String,
    self: null,
    importScripts(url) {
      assert.equal(url, '/bluepeak-chart.js');
      vm.runInContext(chartSource, ctx);
    },
    postMessage(msg) { posted.push(msg); },
  };
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(workerSource, ctx);

  const candles = makeCandles(240);
  sandbox.onmessage({ data: { id: 42, candles, options: {} } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].id, 42);
  assert.ok(posted[0].indicators && Array.isArray(posted[0].indicators.sma50), 'returns computed indicators');
  assert.equal(posted[0].indicators.sma50.length, 240);
  assert.equal(posted[0].indicators.macd.line.length, 240);

  const errPosted = [];
  const errSandbox = {
    console, Date, Math, Number, Array, Object, String,
    self: null,
    importScripts() { throw new Error('network error'); },
    postMessage(msg) { errPosted.push(msg); },
  };
  errSandbox.self = errSandbox;
  vm.runInNewContext(workerSource, errSandbox);
  errSandbox.onmessage({ data: { id: 9, candles } });
  assert.equal(errPosted.length, 1);
  assert.equal(errPosted[0].id, 9);
  assert.ok(typeof errPosted[0].error === 'string' && errPosted[0].error.length > 0);
});

/* ================================================================== M1: bluepeak-studio.js & bluepeak-workspace.js */

check('bluepeak-studio.js renders candles immediately, offloads indicators via Worker, updates #bp-studio-source, and clears empty series', () => {
  const studioSource = fs.readFileSync(path.join(__dirname, 'bluepeak-studio.js'), 'utf8');
  const chartSource = fs.readFileSync(path.join(__dirname, 'bluepeak-chart.js'), 'utf8');

  const elements = new Map();
  const makeEl = (id, tag = 'div') => {
    const e = new FakeElement(tag);
    e.id = id;
    elements.set(id, e);
    return e;
  };
  const view = makeEl('view-chart-studio', 'section');
  view.classList.add('view', 'is-active');
  const slot = makeEl('cs-chart-slot');
  const modeBar = makeEl('bp-cs-mode-bar');
  const wrap = makeEl('bp-studio-chart');
  const tfs = makeEl('bp-studio-tfs');
  tfs.className = 'bp-studio-tfs';
  const tf1h = makeEl('tf-1h', 'button'); tf1h.className = 'tf active'; tf1h.setAttribute('data-tf', '1h');
  const tf4h = makeEl('tf-4h', 'button'); tf4h.className = 'tf'; tf4h.setAttribute('data-tf', '4h');
  tfs.append(tf1h, tf4h);
  const srcEl = makeEl('bp-studio-source', 'span');
  const toggles = makeEl('bp-studio-toggles');
  const host = makeEl('bp-studio-host');
  const legend = makeEl('bp-studio-legend');
  const resetBtn = makeEl('bp-studio-reset-zoom', 'button');
  wrap.append(tfs, srcEl, resetBtn, toggles, host, legend);
  slot.append(modeBar, wrap);
  view.append(slot);

  const workerJobs = [];
  class FakeWorker {
    constructor(url) { this.url = url; this.onmessage = null; this.onerror = null; }
    postMessage(msg) { workerJobs.push({ worker: this, msg }); }
    terminate() {}
  }

  let currentKlines = makeCandles(120);
  let currentSymbol = 'BTCUSDT';
  let currentTf = '1h';
  let feedStatus = { source: 'coinbase', label: 'Coinbase Exchange', mode: 'fallback', wsConnected: false, fallbackUsed: true };
  let activeLevels = [{ price: 67200, label: 'ENTRY', color: '#38BDF8' }];

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    visibilityState: 'visible',
    listeners: {},
    createElement: tag => new FakeElement(tag, doc),
    getElementById: id => elements.get(id) || view.querySelector(`#${id}`),
    querySelector: sel => {
      if (sel === '.tf.active') return tfs.querySelector('.tf.active');
      const m = /^#([a-zA-Z0-9_-]+)$/.exec(sel);
      return m ? (elements.get(m[1]) || view.querySelector(sel)) : view.querySelector(sel);
    },
    querySelectorAll: sel => view.querySelectorAll(sel),
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
  };
  doc.documentElement.setAttribute('data-theme', 'dark');

  const rafQueue = [];
  const { lib } = createMockLightweightCharts(rafQueue);
  const winListeners = {};
  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map, JSON,
    document: doc,
    window: null,
    globalThis: null,
    LightweightCharts: lib,
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    Worker: FakeWorker,
    localStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    Event: function (t) { this.type = t; },
    CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
    addEventListener: (k, fn) => { (winListeners[k] ??= []).push(fn); },
    dispatchEvent: ev => { for (const fn of winListeners[ev.type] || []) fn(ev); },
    BluePeakTerminal: {
      getKlines: () => currentKlines,
      getSelected: () => currentSymbol,
      getInterval: () => currentTf,
      getFeedStatus: () => feedStatus,
      getActiveLevels: () => activeLevels,
    },
    module: { exports: {} },
    exports: {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(chartSource, sandbox);
  const BPChart = sandbox.module.exports;
  sandbox.BPChart = BPChart;
  const setIndicatorsCalls = [];
  const setDataCalls = [];
  let destroyCalls = 0;
  let throwOnDestroy = false;
  let createCalls = 0;
  const origCreate = BPChart.create;
  BPChart.create = function (c, o) {
    createCalls += 1;
    const ctrl = origCreate(c, o);
    const origSetData = ctrl.setData;
    const origSetInd = ctrl.setIndicators;
    const origDestroy = ctrl.destroy;
    ctrl.setData = function (bars, ind, opts) {
      setDataCalls.push({ len: bars ? bars.length : 0, ind, opts });
      return origSetData.call(this, bars, ind, opts);
    };
    ctrl.setIndicators = function (ind) {
      setIndicatorsCalls.push(ind);
      return origSetInd.call(this, ind);
    };
    ctrl.destroy = function () {
      destroyCalls += 1;
      if (throwOnDestroy) throw new Error('destroy error');
      return origDestroy.call(this);
    };
    return ctrl;
  };

  vm.runInNewContext(studioSource, sandbox);
  assert.ok(setDataCalls.length >= 1, 'Studio calls setData immediately');
  assert.equal(setDataCalls[0].ind, null, 'initial setData passes null indicators so Worker computes off-thread');
  assert.ok(workerJobs.length >= 1, 'Studio posts indicator computation job to Worker');

  const job = workerJobs[workerJobs.length - 1];
  const computed = BPChart.computeAll(job.msg.candles, job.msg.options);
  job.worker.onmessage({ data: { id: job.msg.id, indicators: computed } });
  assert.equal(setIndicatorsCalls.length, 1, 'Worker reply is applied via ctrl.setIndicators()');

  assert.match(srcEl.textContent, /COINBASE/i, '#bp-studio-source reflects feed provenance');

  currentTf = '4h';
  sandbox.BPStudio.show(true);
  assert.equal(tf4h.classList.contains('active'), true, 'show(true) syncs timeframe pills');
  assert.equal(tf1h.classList.contains('active'), false);

  currentSymbol = 'ETHUSDT';
  currentKlines = [];
  sandbox.BPStudio.refresh(true);
  assert.equal(setDataCalls[setDataCalls.length - 1].len, 0, 'empty candle switch clears stale bars via setData([])');

  // Gap 3: ensure() destroys prior controller when ctrl exists and canvas is missing
  const createsBeforeMissingCanvas = createCalls;
  host.replaceChildren();
  assert.equal(host.querySelector('canvas'), null);
  currentKlines = makeCandles(80);
  sandbox.BPStudio.refresh(true);
  assert.equal(destroyCalls, 1, 'ensure() calls destroy() on prior controller when canvas is missing');
  assert.equal(createCalls, createsBeforeMissingCanvas + 1, 'ensure() recreates chart controller after destroying stale one');

  // Verify destroy() exception is caught safely
  throwOnDestroy = true;
  host.replaceChildren();
  assert.doesNotThrow(() => sandbox.BPStudio.refresh(true), 'ensure() guards ctrl.destroy() errors');
  assert.equal(destroyCalls, 2);
  assert.equal(createCalls, createsBeforeMissingCanvas + 2);
});

check('bluepeak-workspace.js adds Reset zoom & source label, offloads indicators via Worker, and clears empty series', () => {
  const wsSource = fs.readFileSync(path.join(__dirname, 'bluepeak-workspace.js'), 'utf8');
  const chartSource = fs.readFileSync(path.join(__dirname, 'bluepeak-chart.js'), 'utf8');

  const view = new FakeElement('section');
  view.id = 'view-workspace';
  view.className = 'view is-active';
  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    visibilityState: 'visible',
    listeners: {},
    createElement: tag => new FakeElement(tag, doc),
    getElementById: id => (id === 'view-workspace' ? view : view.querySelector(`#${id}`)),
    querySelector: sel => (sel === '#view-workspace' ? view : view.querySelector(sel)),
    querySelectorAll: sel => view.querySelectorAll(sel),
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
  };
  doc.documentElement.setAttribute('data-theme', 'dark');

  const workerJobs = [];
  class FakeWorker {
    constructor() { this.onmessage = null; this.onerror = null; }
    postMessage(msg) { workerJobs.push({ worker: this, msg }); }
    terminate() {}
  }

  let currentKlines = makeCandles(100);
  let currentSymbol = 'BTCUSDT';
  let currentTf = '1h';
  const rafQueue = [];
  const { lib } = createMockLightweightCharts(rafQueue);
  const winListeners = {};
  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map, JSON,
    document: doc,
    window: null,
    globalThis: null,
    LightweightCharts: lib,
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    Worker: FakeWorker,
    localStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    Event: function (t) { this.type = t; },
    CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
    addEventListener: (k, fn) => { (winListeners[k] ??= []).push(fn); },
    dispatchEvent: ev => { for (const fn of winListeners[ev.type] || []) fn(ev); },
    BluePeakTerminal: {
      getKlines: () => currentKlines,
      getSelected: () => currentSymbol,
      getInterval: () => currentTf,
      getFeedStatus: () => ({ source: 'binance', label: 'Binance', mode: 'live', wsConnected: true }),
      getActiveLevels: () => [],
    },
    module: { exports: {} },
    exports: {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(chartSource, sandbox);
  const BPChart = sandbox.module.exports;
  sandbox.BPChart = BPChart;
  const setDataCalls = [];
  const setIndicatorsCalls = [];
  let fitCount = 0;
  let destroyCalls = 0;
  let throwOnDestroy = false;
  const origCreate = BPChart.create;
  BPChart.create = function (c, o) {
    const ctrl = origCreate(c, o);
    const origSetData = ctrl.setData;
    const origSetInd = ctrl.setIndicators;
    const origFit = ctrl.fit;
    const origDestroy = ctrl.destroy;
    ctrl.setData = function (bars, ind, opts) {
      setDataCalls.push({ len: bars ? bars.length : 0, ind, opts });
      return origSetData.call(this, bars, ind, opts);
    };
    ctrl.setIndicators = function (ind) {
      setIndicatorsCalls.push(ind);
      return origSetInd.call(this, ind);
    };
    ctrl.fit = function () {
      fitCount += 1;
      return origFit.call(this);
    };
    ctrl.destroy = function () {
      destroyCalls += 1;
      if (throwOnDestroy) throw new Error('destroy error');
      return origDestroy.call(this);
    };
    return ctrl;
  };

  vm.runInNewContext(wsSource, sandbox);
  sandbox.BPWorkspace.mount();

  const resetBtn = view.querySelector('#bp-ws-reset-zoom');
  const srcBadge = view.querySelector('#bp-ws-source');
  assert.ok(resetBtn, 'Workspace chart bar includes #bp-ws-reset-zoom');
  assert.ok(srcBadge, 'Workspace chart bar includes #bp-ws-source');
  assert.ok(setDataCalls.length >= 1, 'Workspace calls setData immediately');
  assert.equal(setDataCalls[0].ind, null, 'Workspace offloads indicators instead of blocking main thread');
  assert.ok(workerJobs.length >= 1, 'Workspace posts job to indicators worker');

  const job = workerJobs[workerJobs.length - 1];
  job.worker.onmessage({ data: { id: job.msg.id, indicators: BPChart.computeAll(job.msg.candles) } });
  assert.equal(setIndicatorsCalls.length, 1, 'Workspace applies worker results via setIndicators()');

  resetBtn.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  assert.ok(fitCount >= 1, 'Clicking #bp-ws-reset-zoom fits chart');

  currentSymbol = 'SOLUSDT';
  currentKlines = [];
  for (const fn of winListeners['bp:symbol-change'] || []) fn({ detail: { symbol: 'SOLUSDT' } });
  for (const fn of winListeners['bp:candles-updated'] || []) fn({ detail: { symbol: 'SOLUSDT', timeframe: '1h', liveTick: false } });
  assert.equal(setDataCalls[setDataCalls.length - 1].len, 0, 'Workspace clears stale bars when symbol switch has empty klines');

  // Gap 3: mount() calls proChart.destroy() when !host.isConnected
  const wsHost = view.querySelector('#bp-workspace');
  assert.ok(wsHost, 'Workspace #bp-workspace host exists');
  wsHost.remove();
  assert.equal(wsHost.isConnected, false, 'removed #bp-workspace host is disconnected');
  sandbox.BPWorkspace.mount();
  assert.equal(destroyCalls, 1, 'mount() calls proChart.destroy() when !host.isConnected');
  // Calling mount() again does not double-destroy nulled proChart
  sandbox.BPWorkspace.mount();
  assert.equal(destroyCalls, 1, 'mount() nulls proChart after destroy()');

  // Verify throwOnDestroy is also safely guarded when re-attached -> rendered -> detached
  view.append(wsHost);
  currentKlines = makeCandles(80);
  sandbox.BPWorkspace.render();
  throwOnDestroy = true;
  wsHost.remove();
  assert.doesNotThrow(() => sandbox.BPWorkspace.mount(), 'mount() guards proChart.destroy() errors');
  assert.equal(destroyCalls, 2);
});

/* ================================================================== M2: market-core.js & scan-watched-assets.js */

function createMarketCoreHarness({ fetchImpl, fallbackImpl, wsImpl } = {}) {
  const coreSource = fs.readFileSync(path.join(__dirname, 'market-core.js'), 'utf8');
  const scannerSource = fs.readFileSync(path.join(__dirname, 'scan-watched-assets.js'), 'utf8');
  const indexSource = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

  const els = new Map();
  const makeEl = (id, tag = 'div') => {
    if (els.has(id)) return els.get(id);
    const e = new FakeElement(tag);
    e.id = id;
    els.set(id, e);
    return e;
  };
  const tfButtons = ['1m', '5m', '15m', '1h', '4h', '1d'].map(tf => {
    const b = new FakeElement('button');
    b.className = tf === '1h' ? 'tf active' : 'tf';
    b.dataset.tf = tf;
    return b;
  });
  const filterButtons = ['all', 'rising', 'falling', 'volume'].map(f => {
    const b = new FakeElement('button');
    b.dataset.filter = f;
    if (f === 'all') b.className = 'active';
    return b;
  });
  for (const id of [
    'app', 'coin-list', 'ticker', 'chart', 'chart-source', 'chart-skeleton', 'chart-tooltip',
    'chart-time', 'ohlc', 'overlay-legend', 'market-overview-grid', 'market-regime',
    'market-overview-stamp', 'connection', 'connection-banner', 'banner-message', 'banner-close',
    'selected-icon', 'selected-title', 'selected-sub', 'selected-price', 'selected-delta',
    'high', 'low', 'volume', 'volume-asset', 'mcap', 'book-price', 'book-change', 'asks', 'bids',
    'spread', 'search', 'coin-count', 'reset-zoom', 'default-timeframe', 'precision-setting',
    'sound-setting', 'auto-theme-setting', 'compare-select', 'theme', 'clock', 'last-updated',
    'sma-toggle', 'sma200-toggle', 'ema-toggle', 'ema50-toggle', 'levels-toggle',
    'zigzag-toggle', 'zigzag-sensitivity', 'rsi-toggle', 'macd-toggle',
    'draw-hline', 'draw-trend', 'undo-drawing', 'clear-drawings', 'export-chart',
    'fullscreen-chart', 'settings-button', 'shortcuts-button', 'customer-logout',
    'open-alerts', 'open-paper', 'paper-asset', 'paper-qty', 'paper-mark-price',
    'paper-est-total', 'paper-buy', 'paper-sell', 'clear-paper', 'confirm-clear-paper',
    'paper-positions', 'paper-log', 'paper-msg', 'alert-asset', 'alert-kind', 'alert-value',
    'alert-value-label', 'alert-help', 'add-alert', 'alert-list', 'alert-count',
    'request-notifications', 'notification-status', 'alert-toast', 'alert-toast-message',
    'alert-toast-close', 'open-monitor', 'bot-run-now', 'bot-toggle', 'bot-cadence',
    'bot-notifications', 'bot-summaries', 'bot-events', 'bot-status', 'bot-dot',
    'bot-last-scan', 'bot-rate-limit', 'bot-announcer', 'monitor-button-dot',
    'large-trade-threshold', 'large-trade-highlight', 'large-trade-filter',
    'large-trade-notifications', 'large-trade-enable-notifications', 'open-large-trades-ribbon',
    'large-trade-status', 'large-trade-panel-status',
    'large-trades-strip', 'large-trades-log', 'large-trade-announcer', 'wallet-add',
    'wallet-refresh-all', 'wallet-label-input', 'wallet-address-input', 'wallet-form-error',
    'wallet-list', 'coin-details-dialog', 'coin-details-title', 'coin-details-body',
    'large-trades-dialog', 'monitor-dialog', 'alerts-dialog', 'reset-paper-dialog',
    'shortcuts-dialog', 'guide-banner', 'guide-dismiss', 'mobile-drawer', 'menu-button',
    'page-title', 'sub-page', 'tool-status',
  ]) makeEl(id);
  makeEl('app').dataset.page = 'overview';
  makeEl('default-timeframe', 'select').value = '1h';
  makeEl('precision-setting', 'select').value = 'auto';
  makeEl('zigzag-sensitivity', 'select').value = 'standard';
  makeEl('large-trade-status').appendChild(new FakeElement('span'));
  makeEl('large-trade-panel-status').appendChild(new FakeElement('span'));

  const centerPanel = new FakeElement('section');
  centerPanel.className = 'panel center';
  const chartArea = new FakeElement('div');
  chartArea.className = 'chartarea';

  const docListeners = {};
  const winListeners = {};
  const dispatched = [];
  const doc = {
    readyState: 'complete',
    hidden: false,
    visibilityState: 'visible',
    activeElement: null,
    documentElement: new FakeElement('html'),
    head: new FakeElement('head'),
    body: new FakeElement('body'),
    getElementById: id => makeEl(id),
    querySelector: sel => {
      if (sel.startsWith('#')) return makeEl(sel.slice(1));
      if (sel === '.panel.center' || sel === '.center') return centerPanel;
      if (sel === '.chartarea') return chartArea;
      if (sel === '[data-close-coin-details]') return new FakeElement('button');
      if (sel === '.tf.active') return tfButtons.find(b => b.classList.contains('active')) || null;
      return new FakeElement('div');
    },
    querySelectorAll: sel => {
      if (sel === '.tf') return tfButtons;
      if (sel === '.filter-pills button') return filterButtons;
      return [];
    },
    createElement: tag => new FakeElement(tag, doc),
    addEventListener(k, fn) { (docListeners[k] ??= []).push(fn); },
  };
  doc.documentElement.setAttribute('data-theme', 'dark');

  const studioModeCalls = [];
  let studioMode = 'pro';
  const store = { local: new Map(), session: new Map() };
  const makeStorage = map => ({
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  });

  const sockets = [];
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      sockets.push(this);
    }
    close() { this.readyState = 3; }
  }

  const quietConsole = Object.assign({}, console, { warn() {} });
  const sandbox = {
    console: quietConsole, Date, Math, Number, Array, Object, String, Set, Map, JSON, URL, Promise, Error, BigInt,
    document: doc,
    window: null,
    globalThis: null,
    self: null,
    Element: FakeElement,
    location: { href: 'https://bluepeak.local/', assign() {}, replace() {} },
    localStorage: makeStorage(store.local),
    sessionStorage: makeStorage(store.session),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    Event: function (t) { this.type = t; },
    CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
    AbortController: global.AbortController,
    WebSocket: wsImpl || FakeWS,
    fetch: fetchImpl || (async () => ({ ok: false, status: 503, json: async () => ({}) })),
    BPMarketFallbacks: fallbackImpl || null,
    BPStudio: {
      getMode: () => studioMode,
      setMode: m => { studioMode = m; studioModeCalls.push(m); },
    },
    addEventListener: (k, fn) => { (winListeners[k] ??= []).push(fn); },
    dispatchEvent: ev => {
      dispatched.push(ev);
      for (const fn of winListeners[ev.type] || []) fn(ev);
    },
    module: { exports: {} },
    exports: {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  const patSource = fs.readFileSync(path.join(__dirname, 'pattern-scanner.js'), 'utf8');
  vm.runInContext(patSource, ctx);
  vm.runInContext(scannerSource, ctx);
  const lastScriptStart = indexSource.lastIndexOf('<script>');
  const lastScriptEnd = indexSource.lastIndexOf('</script>');
  const bootScript = lastScriptStart >= 0 && lastScriptEnd > lastScriptStart
    ? indexSource.slice(lastScriptStart + '<script>'.length, lastScriptEnd)
    : '';
  vm.runInContext(coreSource + '\n' + bootScript + '\nwindow.__testState = state;\nwindow.__testAssets = assets;', ctx);
  sandbox.state = sandbox.__testState;
  sandbox.assets = sandbox.__testAssets;

  return { sandbox, els, tfButtons, dispatched, sockets, studioModeCalls, makeEl };
}

check('market-core.js wires BPMarketFallbacks in loadChart() before demo fallback and resets dailyKlines in makeDemoChart()', async () => {
  const fbCandles = makeCandles(120);
  let fallbackCalls = 0;
  const h = createMarketCoreHarness({
    fetchImpl: async () => { throw new Error('binance down'); },
    fallbackImpl: {
      loadFallbackCandles: async () => {
        fallbackCalls += 1;
        return { rows: fbCandles, source: 'coinbase', label: 'Coinbase Exchange', attempts: [] };
      },
      loadFallbackQuoteVolume: async () => new Map(),
    },
  });

  await h.sandbox.loadChart();
  assert.ok(fallbackCalls >= 1, 'loadChart() must consult BPMarketFallbacks.loadFallbackCandles when Binance fails');
  assert.equal(h.sandbox.state.demoChart, false, 'real fallback candles must not mark state.demoChart=true');
  assert.equal(h.sandbox.state.klines.length, 120);
  assert.match(h.els.get('chart-source').textContent, /COINBASE|FALLBACK/i);
  assert.equal(typeof h.sandbox.BluePeakTerminal.getFeedStatus, 'function', 'BluePeakTerminal exposes getFeedStatus()');
  const fsStatus = h.sandbox.BluePeakTerminal.getFeedStatus();
  assert.equal(fsStatus.mode, 'fallback');
  assert.equal(fsStatus.fallbackUsed, true);

  h.sandbox.state.dailyKlines = makeCandles(10);
  h.sandbox.makeDemoChart();
  assert.equal(h.sandbox.state.dailyKlines.length, 0, 'makeDemoChart() must clear stale dailyKlines');
});

check('market-core.js guards state.demoChart against WS kline Franken-series mixing and recovers on WS open', async () => {
  let binanceUp = false;
  const liveBars = makeCandles(80).map(c => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), String(c.vol)]);
  const h = createMarketCoreHarness({
    fetchImpl: async url => {
      if (!binanceUp) throw new Error('binance down');
      if (String(url).includes('/klines')) return { ok: true, json: async () => liveBars };
      return { ok: true, json: async () => [] };
    },
    fallbackImpl: {
      loadFallbackCandles: async () => ({ rows: null, source: null, label: null, attempts: ['down'] }),
      loadFallbackQuoteVolume: async () => new Map(),
    },
  });

  await h.sandbox.loadChart();
  assert.equal(h.sandbox.state.demoChart, true, 'enters demoChart when all real sources fail');
  const demoLen = h.sandbox.state.klines.length;
  const demoLastTime = h.sandbox.state.klines[demoLen - 1].time;

  const ws = h.sockets[h.sockets.length - 1];
  assert.ok(ws, 'WebSocket created');
  ws.readyState = 1;

  ws.onmessage({
    data: JSON.stringify({
      data: {
        e: 'kline',
        s: 'BTCUSDT',
        k: { t: demoLastTime + 3_600_000, o: '99999', h: '100000', l: '99900', c: '99950', v: '10' },
      },
    }),
  });
  assert.equal(h.sandbox.state.klines.length, demoLen, 'WS kline must not append onto synthetic demoChart candles');

  ws.onopen();
  await new Promise(r => setTimeout(r, 25));
  assert.match(h.els.get('chart-source').textContent, /DEMO/i, 'ws.onopen must keep DEMO label while demoChart is true');

  binanceUp = true;
  ws.onopen();
  await new Promise(r => setTimeout(r, 25));
  assert.equal(h.sandbox.state.demoChart, false, 'ws.onopen recovers state.demoChart to false when loadChart succeeds');
  assert.equal(h.sandbox.state.klines.length, 80);
});

check('market-core.js loadTickers() and scan-watched-assets.js loadAllTickers() fall back to BPMarketFallbacks.loadFallbackQuoteVolume', async () => {
  const fbMap = new Map([
    ['BTCUSDT', { symbol: 'BTCUSDT', lastPrice: 68000, priceChangePercent: 1.5, highPrice: 69000, lowPrice: 67000, quoteVolume: 1.2e9, source: 'coingecko' }],
  ]);
  let fbTickerCalls = 0;
  const h = createMarketCoreHarness({
    fetchImpl: async () => { throw new Error('binance down'); },
    fallbackImpl: {
      loadFallbackCandles: async () => ({ rows: null, source: null, label: null, attempts: [] }),
      loadFallbackQuoteVolume: async () => { fbTickerCalls += 1; return fbMap; },
    },
  });

  await h.sandbox.loadTickers();
  assert.ok(fbTickerCalls >= 1, 'market-core loadTickers() falls back to BPMarketFallbacks.loadFallbackQuoteVolume');
  assert.equal(h.sandbox.state.ticks.BTCUSDT.lastPrice, 68000);
  assert.equal(h.sandbox.state.demo, false, 'fallback tickers must not trigger synthetic demo state');

  const S = h.sandbox.BPAssetScanner;
  const res = await S.loadAllTickers({ fetchImpl: async () => { throw new Error('binance down'); }, symbols: ['BTCUSDT'], forceRefresh: true });
  assert.equal(res.get('BTCUSDT').lastPrice, 68000);
});

check('market-core.js loadAssetTimeframe(), plotTradeLevels() (preserves pro mode & emits bp:trade-levels), and refineMarketOverview() batching', async () => {
  const bars = makeCandles(80).map(c => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), String(c.vol)]);
  const fetchedUrls = [];
  const h = createMarketCoreHarness({
    fetchImpl: async url => {
      fetchedUrls.push(String(url));
      if (String(url).includes('/klines')) return { ok: true, json: async () => bars };
      if (String(url).includes('/depth')) return { ok: true, json: async () => ({ bids: [['67000', '1']], asks: [['67010', '1']] }) };
      if (String(url).includes('/ticker/24hr')) return { ok: true, json: async () => [] };
      if (String(url).includes('coingecko')) return { ok: true, json: async () => [{ id: 'ethereum', market_cap: 4e11 }] };
      return { ok: true, json: async () => ({}) };
    },
  });

  h.sandbox.state.compareSymbol = 'SOLUSDT';
  fetchedUrls.length = 0;
  h.dispatched.length = 0;
  await h.sandbox.loadAssetTimeframe('ETHUSDT', '4h');
  assert.equal(h.sandbox.state.selected, 'ETHUSDT');
  assert.equal(h.sandbox.state.interval, '4h');
  assert.equal(h.tfButtons.find(b => b.dataset.tf === '4h').classList.contains('active'), true, 'loadAssetTimeframe updates .tf.active');
  assert.ok(h.dispatched.some(e => e.type === 'bp:timeframe-change'), 'loadAssetTimeframe dispatches bp:timeframe-change');
  assert.ok(fetchedUrls.some(u => u.includes('SOLUSDT') && u.includes('interval=4h')), 'loadAssetTimeframe reloads compare series');

  h.dispatched.length = 0;
  h.studioModeCalls.length = 0;
  fetchedUrls.length = 0;
  h.sandbox.plotTradeLevels({
    symbol: 'BTCUSDT',
    timeframe: '1h',
    side: 'LONG',
    entry: 67500,
    stop: 66500,
    takeProfit1: 69500,
    takeProfit2: 71500,
    name: 'Test Signal',
  });
  assert.equal(h.studioModeCalls.includes('canvas'), false, 'plotTradeLevels must NOT force Chart Studio into canvas mode');
  const lvlEvent = h.dispatched.find(e => e.type === 'bp:trade-levels');
  assert.ok(lvlEvent, 'plotTradeLevels dispatches bp:trade-levels');
  assert.ok(Array.isArray(lvlEvent.detail.levels) && lvlEvent.detail.levels.length >= 3);
  assert.equal(typeof h.sandbox.BluePeakTerminal.getActiveLevels, 'function');
  assert.ok(h.sandbox.BluePeakTerminal.getActiveLevels().length >= 3);
  assert.ok(fetchedUrls.some(u => u.includes('/depth')), 'plotTradeLevels loads depth for switched symbol');

  const grid = h.els.get('market-overview-grid');
  grid.innerHTMLSets = 0;
  for (const a of h.sandbox.assets) {
    h.sandbox.state.ticks[a.symbol] = { symbol: a.symbol, lastPrice: 100, priceChangePercent: 1, highPrice: 105, lowPrice: 95, quoteVolume: 1e7 };
  }
  h.sandbox.BPAssetScanner.loadCandles = async () => makeCandles(80);
  await h.sandbox.refineMarketOverview();
  assert.ok(grid.innerHTMLSets >= 1 && grid.innerHTMLSets <= 15, `expected batched #market-overview-grid renders (got ${grid.innerHTMLSets})`);
});

check('market-core.js clears state.klines (and dailyKlines on symbol change) before dispatching bp:symbol-change / bp:timeframe-change in all 4 switch paths', async () => {
  const bars = makeCandles(80).map(c => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), String(c.vol)]);
  const h = createMarketCoreHarness({
    fetchImpl: async url => {
      if (String(url).includes('/klines')) return { ok: true, json: async () => bars };
      if (String(url).includes('/depth')) return { ok: true, json: async () => ({ bids: [], asks: [] }) };
      if (String(url).includes('/ticker/24hr')) return { ok: true, json: async () => [] };
      return { ok: true, json: async () => ({}) };
    },
  });

  const snapshots = [];
  const capture = type => ev => {
    snapshots.push({
      type,
      detail: ev && ev.detail,
      klinesLen: h.sandbox.state.klines.length,
      dailyLen: h.sandbox.state.dailyKlines.length,
    });
  };
  h.sandbox.addEventListener('bp:symbol-change', capture('bp:symbol-change'));
  h.sandbox.addEventListener('bp:timeframe-change', capture('bp:timeframe-change'));

  const seed = () => {
    h.sandbox.state.klines = makeCandles(80);
    h.sandbox.state.dailyKlines = makeCandles(30);
  };

  // 1. selectAsset()
  seed();
  snapshots.length = 0;
  h.sandbox.selectAsset('ETHUSDT');
  const symEvt1 = snapshots.find(s => s.type === 'bp:symbol-change');
  assert.ok(symEvt1, 'selectAsset dispatches bp:symbol-change');
  assert.equal(symEvt1.klinesLen, 0, 'selectAsset clears state.klines before bp:symbol-change');
  assert.equal(symEvt1.dailyLen, 0, 'selectAsset clears state.dailyKlines before bp:symbol-change');

  // 2. loadAssetTimeframe()
  seed();
  snapshots.length = 0;
  await h.sandbox.loadAssetTimeframe('SOLUSDT', '4h');
  const symEvt2 = snapshots.find(s => s.type === 'bp:symbol-change');
  const tfEvt2 = snapshots.find(s => s.type === 'bp:timeframe-change');
  assert.ok(symEvt2, 'loadAssetTimeframe dispatches bp:symbol-change');
  assert.ok(tfEvt2, 'loadAssetTimeframe dispatches bp:timeframe-change');
  assert.equal(symEvt2.klinesLen, 0, 'loadAssetTimeframe clears state.klines before bp:symbol-change');
  assert.equal(symEvt2.dailyLen, 0, 'loadAssetTimeframe clears state.dailyKlines before bp:symbol-change');
  assert.equal(tfEvt2.klinesLen, 0, 'loadAssetTimeframe clears state.klines before bp:timeframe-change');
  assert.equal(tfEvt2.dailyLen, 0, 'loadAssetTimeframe clears state.dailyKlines before bp:timeframe-change');

  // 3. setTimeframe()
  seed();
  snapshots.length = 0;
  h.sandbox.setTimeframe('15m');
  const tfEvt3 = snapshots.find(s => s.type === 'bp:timeframe-change');
  assert.ok(tfEvt3, 'setTimeframe dispatches bp:timeframe-change');
  assert.equal(tfEvt3.klinesLen, 0, 'setTimeframe clears state.klines before bp:timeframe-change');

  // 4. plotTradeLevels()
  seed();
  snapshots.length = 0;
  h.sandbox.plotTradeLevels({
    symbol: 'XRPUSDT',
    timeframe: '1d',
    side: 'LONG',
    entry: 0.62,
    stop: 0.55,
    takeProfit1: 0.72,
  });
  const symEvt4 = snapshots.find(s => s.type === 'bp:symbol-change');
  const tfEvt4 = snapshots.find(s => s.type === 'bp:timeframe-change');
  assert.ok(symEvt4, 'plotTradeLevels dispatches bp:symbol-change');
  assert.ok(tfEvt4, 'plotTradeLevels dispatches bp:timeframe-change');
  assert.equal(symEvt4.klinesLen, 0, 'plotTradeLevels clears state.klines before bp:symbol-change');
  assert.equal(symEvt4.dailyLen, 0, 'plotTradeLevels clears state.dailyKlines before bp:symbol-change');
  assert.equal(tfEvt4.klinesLen, 0, 'plotTradeLevels clears state.klines before bp:timeframe-change');
  assert.equal(tfEvt4.dailyLen, 0, 'plotTradeLevels clears state.dailyKlines before bp:timeframe-change');
});

check('market-core.js BluePeakTerminal.probeSpotHealth() probes Spot REST, supports fallback, and recovers demoChart', async () => {
  let mode = 'down';
  const tickerUrls = [];
  const liveBars = makeCandles(80).map(c => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), String(c.vol)]);
  const h = createMarketCoreHarness({
    fetchImpl: async url => {
      const u = String(url);
      if (u.includes('/ticker/24hr')) tickerUrls.push(u);
      if (mode === 'down' || mode === 'fallback') throw new Error('binance down');
      if (u.includes('/ticker/24hr')) {
        return {
          ok: true,
          json: async () => ({
            symbol: 'BTCUSDT', lastPrice: '68123.45', priceChange: '500', priceChangePercent: '0.74',
            highPrice: '68500', lowPrice: '67200', quoteVolume: '1500000000', volume: '22000',
          }),
        };
      }
      if (u.includes('/klines')) return { ok: true, json: async () => liveBars };
      return { ok: true, json: async () => ({}) };
    },
    fallbackImpl: {
      loadFallbackCandles: async () => ({ rows: null, source: null, label: null, attempts: [] }),
      loadFallbackQuoteVolume: async syms => {
        if (mode !== 'fallback') return new Map();
        return new Map([
          [syms[0], { symbol: syms[0], lastPrice: 67999, priceChangePercent: 0.5, quoteVolume: 9e8, source: 'coingecko' }],
        ]);
      },
    },
  });

  // Enter demoChart when sources are down
  await h.sandbox.loadChart();
  assert.equal(h.sandbox.state.demoChart, true, 'starts in demoChart when Spot feeds are down');

  // Recover via Binance Spot REST probe
  mode = 'binance';
  tickerUrls.length = 0;
  const status = await h.sandbox.BluePeakTerminal.probeSpotHealth();
  assert.ok(tickerUrls.some(u => u.includes('/api/v3/ticker/24hr?symbol=BTCUSDT')), 'probeSpotHealth queries /api/v3/ticker/24hr for selected symbol');
  assert.equal(status.source, 'binance');
  assert.equal(h.sandbox.state.demoChart, false, 'probeSpotHealth recovers demoChart back to false');
  assert.equal(h.sandbox.state.ticks.BTCUSDT.lastPrice, 68123.45);
  assert.equal(h.sandbox.BPAssetScanner.sourceStatus.lastSource, 'binance');
  assert.equal(h.sandbox.BPAssetScanner.sourceStatus.lastError, null);

  // Fallback path when Binance is down
  mode = 'fallback';
  const fbStatus = await h.sandbox.BluePeakTerminal.probeSpotHealth();
  assert.equal(fbStatus.fallbackUsed, true, 'probeSpotHealth marks fallbackUsed on CoinGecko fallback');
  assert.equal(h.sandbox.state.feed.tickerSource, 'coingecko');
  assert.equal(h.sandbox.BPAssetScanner.sourceStatus.lastSource, 'coingecko');
  assert.ok(h.sandbox.BPAssetScanner.sourceStatus.fallbacks >= 1);
});

/* ================================================================== M3: derivatives.js & bluepeak-deriv-ui.js */

check('derivatives.js short-circuits HTTP 400 -1121 across hosts instead of 25 retries', async () => {
  const BPDerivatives = require('./derivatives.js');
  let fetchCount = 0;
  const engine = BPDerivatives.create({
    symbol: () => 'TAOUSDT',
    fetchImpl: async () => {
      fetchCount += 1;
      return {
        ok: false,
        status: 400,
        clone() { return this; },
        json: async () => ({ code: -1121, msg: 'Invalid symbol.' }),
      };
    },
  });

  const snap = await engine.snapshot('TAOUSDT', { forceRefresh: true });
  assert.ok(snap);
  assert.equal(snap.coverage, '0/5 feeds');
  assert.ok(fetchCount <= 5, `expected -1121 short-circuit across hosts/feeds (got ${fetchCount} fetches, not 25)`);
  const errVals = Object.values(snap.errors || {});
  assert.ok(errVals.some(m => /-1121|no usdt perpetual/i.test(m)), `expected clear -1121 error message, got ${JSON.stringify(errVals)}`);
});

check('bluepeak-deriv-ui.js fixes duplicate "feeds feeds", re-probes on Check now, queues pendingSymbol, and handles missing .metrics', async () => {
  const derivUiSource = fs.readFileSync(path.join(__dirname, 'bluepeak-deriv-ui.js'), 'utf8');
  const BPData = require('./data-layer.js');
  const BPJournal = require('./journal.js');

  const overviewView = new FakeElement('section');
  overviewView.id = 'view-overview';
  overviewView.className = 'view is-active';
  const view = new FakeElement('section');
  view.id = 'view-workspace';
  view.className = 'view is-active';
  const settingsView = new FakeElement('section');
  settingsView.id = 'view-settings';
  const roots = [overviewView, view, settingsView];

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    hidden: false,
    listeners: {},
    createElement: tag => new FakeElement(tag, doc),
    getElementById: id => roots.find(r => r.id === id) || roots.map(r => r.querySelector(`#${id}`)).find(Boolean) || null,
    querySelector: sel => {
      for (const r of roots) {
        if (r.matches(sel)) return r;
        const found = r.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll: sel => roots.flatMap(r => r.querySelectorAll(sel)),
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
  };
  doc.body.append(overviewView, view, settingsView);

  const snapshotCalls = [];
  let pendingResolve = null;
  const fakeDerivatives = {
    create() {
      return {
        snapshot(sym) {
          snapshotCalls.push(sym);
          if (sym === 'ETHUSDT' && !pendingResolve) {
            return new Promise(resolve => {
              pendingResolve = () => resolve({
                symbol: sym, at: Date.now(),
                funding: null, openInterest: null, longShort: null, taker: null, liquidations: null,
                coverage: '0/5 feeds', provenance: 'stale', errors: {},
              });
            });
          }
          return Promise.resolve({
            symbol: sym, at: Date.now(),
            funding: null, openInterest: null, longShort: null, taker: null, liquidations: null,
            coverage: '4/5 feeds', provenance: 'live', errors: {},
          });
        },
      };
    },
  };

  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map, JSON, Promise,
    document: doc,
    window: null,
    globalThis: null,
    BPData,
    BPJournal,
    BPDerivatives: fakeDerivatives,
    BPAssetScanner: { sourceStatus: { lastSource: 'binance', fallbacks: 0 } },
    BluePeakTerminal: { getFeedStatus: () => ({ source: 'binance', label: 'Binance', mode: 'live', wsConnected: true }) },
    localStorage: { getItem: () => '[]', setItem() {} },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, action: 'metrics' }) }),
    MutationObserver: class { observe() {} },
    addEventListener() {},
    __bpSelectedSymbol: () => 'BTCUSDT',
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(derivUiSource, sandbox);
  await new Promise(r => setTimeout(r, 20));

  const healthBody = doc.getElementById('bp-health-body');
  assert.doesNotMatch(healthBody.innerHTML, /feeds\s+feeds/i, 'HealthView must not duplicate "feeds" word');

  const callsBeforeCheck = snapshotCalls.length;
  const refreshBtn = doc.getElementById('bp-health-refresh');
  refreshBtn.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(snapshotCalls.length > callsBeforeCheck, 'HealthView Check now must re-probe feeds');

  const { DerivativesView, JournalView } = sandbox.BPDerivUI;
  DerivativesView.setSymbol('ETHUSDT');
  DerivativesView.setSymbol('SOLUSDT');
  assert.ok(pendingResolve, 'ETHUSDT load is in flight');
  pendingResolve();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(snapshotCalls[snapshotCalls.length - 1], 'SOLUSDT', 'queued pendingSymbol SOLUSDT must load after busy finishes');

  assert.doesNotThrow(() => JournalView.render());
});

check('bluepeak-deriv-ui.js JournalView derives open/expired/total from rows when scan.js metrics omits them (including open-only ledgers) and no-ops when .metrics is absent', async () => {
  const derivUiSource = fs.readFileSync(path.join(__dirname, 'bluepeak-deriv-ui.js'), 'utf8');
  const BPData = require('./data-layer.js');
  const BPJournal = require('./journal.js');

  const overviewView = new FakeElement('section');
  overviewView.id = 'view-overview';
  overviewView.className = 'view is-active';
  const workspaceView = new FakeElement('section');
  workspaceView.id = 'view-workspace';
  const settingsView = new FakeElement('section');
  settingsView.id = 'view-settings';
  const roots = [overviewView, workspaceView, settingsView];

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    hidden: false,
    listeners: {},
    createElement: tag => new FakeElement(tag, doc),
    getElementById: id => roots.find(r => r.id === id) || roots.map(r => r.querySelector(`#${id}`)).find(Boolean) || null,
    querySelector: sel => {
      for (const r of roots) {
        if (r.matches(sel)) return r;
        const found = r.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll: sel => roots.flatMap(r => r.querySelectorAll(sel)),
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
  };
  doc.body.append(overviewView, workspaceView, settingsView);

  let serverPayload = { ok: true, action: 'metrics' };
  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map, JSON, Promise,
    document: doc,
    window: null,
    globalThis: null,
    BPData,
    BPJournal,
    BPDerivatives: {
      create: () => ({
        snapshot: async sym => ({
          symbol: sym, at: Date.now(),
          funding: null, openInterest: null, longShort: null, taker: null, liquidations: null,
          coverage: '4/5 feeds', provenance: 'live', errors: {},
        }),
      }),
    },
    BPAssetScanner: { sourceStatus: { lastSource: 'binance', fallbacks: 0 } },
    BluePeakTerminal: { getFeedStatus: () => ({ source: 'binance', label: 'Binance', mode: 'live', wsConnected: true }) },
    localStorage: { getItem: () => '[]', setItem() {} },
    fetch: async () => ({ ok: true, json: async () => serverPayload }),
    MutationObserver: class { observe() {} },
    addEventListener() {},
    __bpSelectedSymbol: () => 'BTCUSDT',
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(derivUiSource, sandbox);
  await new Promise(r => setTimeout(r, 20));

  const { JournalView } = sandbox.BPDerivUI;
  const journalBody = doc.getElementById('bp-journal-body');
  assert.match(journalBody.textContent, /No settled signals yet/i, 'absent .metrics gracefully shows empty state');

  // Open-only scan.js-shaped payload (decided: 0, no open/expired/total fields on metrics)
  serverPayload = {
    ok: true,
    action: 'metrics',
    metrics: { decided: 0, wins: 0, losses: 0, winRate: null, averageR: null, profitFactor: null, maxDrawdownR: 0, totalR: 0 },
    rows: [
      { id: 'r1', status: 'OPEN' },
      { id: 'r2', status: 'OPEN' },
    ],
  };
  await JournalView.fetchServerMetrics(true);
  assert.doesNotMatch(journalBody.textContent, /No settled signals yet/i, 'open-only server ledger must not be hidden');
  assert.match(journalBody.textContent, /2 still open · 0 expired · 2 recorded/, 'derives open, expired, and total from rows');
  assert.match(journalBody.textContent, /SERVER/, 'renders SERVER pill for server-only ledger');

  // Mixed rows with WIN + OPEN + EXPIRED
  serverPayload = {
    ok: true,
    action: 'metrics',
    metrics: { decided: 1, wins: 1, losses: 0, winRate: 100, averageR: 1.5, profitFactor: 2, maxDrawdownR: 0, totalR: 1.5 },
    rows: [
      { id: 'r1', status: 'WIN' },
      { id: 'r2', status: 'OPEN' },
      { id: 'r3', status: 'EXPIRED' },
    ],
  };
  await JournalView.fetchServerMetrics(true);
  assert.match(journalBody.textContent, /1 still open · 1 expired · 3 recorded/, 'derives open, expired, and total on mixed rows');
});

check('bluepeak-deriv-ui.js HealthView.checkNow() invokes probeSpotHealth() (or loadAllTickers fallback) alongside DerivativesView.load(true)', async () => {
  const derivUiSource = fs.readFileSync(path.join(__dirname, 'bluepeak-deriv-ui.js'), 'utf8');
  const BPData = require('./data-layer.js');
  const BPJournal = require('./journal.js');

  const overviewView = new FakeElement('section'); overviewView.id = 'view-overview';
  const workspaceView = new FakeElement('section'); workspaceView.id = 'view-workspace';
  const settingsView = new FakeElement('section'); settingsView.id = 'view-settings';
  const roots = [overviewView, workspaceView, settingsView];

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    hidden: false,
    listeners: {},
    createElement: tag => new FakeElement(tag, doc),
    getElementById: id => roots.find(r => r.id === id) || roots.map(r => r.querySelector(`#${id}`)).find(Boolean) || null,
    querySelector: sel => {
      for (const r of roots) {
        if (r.matches(sel)) return r;
        const found = r.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll: sel => roots.flatMap(r => r.querySelectorAll(sel)),
    addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
  };
  doc.body.append(overviewView, workspaceView, settingsView);

  const derivCalls = [];
  let spotProbeCalls = 0;
  const fallbackTickerCalls = [];
  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map, JSON, Promise,
    document: doc,
    window: null,
    globalThis: null,
    BPData,
    BPJournal,
    BPDerivatives: {
      create: () => ({
        snapshot: async (sym, opts) => {
          derivCalls.push({ sym, opts });
          return {
            symbol: sym, at: Date.now(),
            funding: null, openInterest: null, longShort: null, taker: null, liquidations: null,
            coverage: '4/5 feeds', provenance: 'live', errors: {},
          };
        },
      }),
    },
    BPAssetScanner: {
      sourceStatus: { lastSource: 'binance', fallbacks: 0 },
      loadAllTickers: async opts => {
        fallbackTickerCalls.push(opts);
        return new Map();
      },
    },
    BluePeakTerminal: {
      getFeedStatus: () => ({ source: 'binance', label: 'Binance', mode: 'live', wsConnected: true }),
      probeSpotHealth: async () => {
        spotProbeCalls += 1;
        return { source: 'binance', mode: 'rest' };
      },
    },
    localStorage: { getItem: () => '[]', setItem() {} },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, action: 'metrics' }) }),
    MutationObserver: class { observe() {} },
    addEventListener() {},
    __bpSelectedSymbol: () => 'BTCUSDT',
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(derivUiSource, sandbox);
  await new Promise(r => setTimeout(r, 20));

  derivCalls.length = 0;
  spotProbeCalls = 0;
  fallbackTickerCalls.length = 0;

  await sandbox.BPDerivUI.HealthView.checkNow();
  assert.equal(spotProbeCalls, 1, 'checkNow() invokes BluePeakTerminal.probeSpotHealth()');
  assert.equal(fallbackTickerCalls.length, 0, 'does not call fallback loadAllTickers when probeSpotHealth is available');
  assert.ok(derivCalls.some(c => c.opts && c.opts.forceRefresh === true), 'checkNow() invokes DerivativesView.load(true)');

  // Fallback path when probeSpotHealth is absent
  delete sandbox.BluePeakTerminal.probeSpotHealth;
  derivCalls.length = 0;
  await sandbox.BPDerivUI.HealthView.checkNow();
  assert.equal(fallbackTickerCalls.length, 1, 'checkNow() falls back to BPAssetScanner.loadAllTickers({ forceRefresh: true })');
  assert.equal(fallbackTickerCalls[0] && fallbackTickerCalls[0].forceRefresh, true);
  assert.ok(derivCalls.some(c => c.opts && c.opts.forceRefresh === true), 'fallback checkNow() still invokes DerivativesView.load(true)');
});

/* ================================================================== M3: bluepeak-alerts-ui.js */

check('bluepeak-alerts-ui.js gracefully no-ops when /api/alerts omits .metrics', async () => {
  const alertsSource = fs.readFileSync(path.join(__dirname, 'bluepeak-alerts-ui.js'), 'utf8');
  const view = new FakeElement('section');
  view.id = 'view-workspace';
  view.className = 'view is-active';
  const host = new FakeElement('div');
  host.id = 'bp-alert-host';
  view.append(host);

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: view,
    createElement: tag => new FakeElement(tag, doc),
    createTextNode: txt => ({ textContent: String(txt) }),
    getElementById: id => (id === 'view-workspace' ? view : id === 'bp-alert-host' ? host : null),
    querySelector: sel => (sel === '#bp-alert-host' ? host : null),
    addEventListener() {},
  };

  const sandbox = {
    console, Date, Math, Array, Object, String, JSON, Promise,
    document: doc,
    window: null,
    globalThis: null,
    MutationObserver: class { observe() {} },
    fetch: async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      if (url === '/api/protected') return { ok: true, json: async () => ({ signed_in: true, approved: true, role: 'buyer' }) };
      return { ok: true, json: async () => ({ ok: true, action: body.action }) };
    },
    addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(alertsSource, sandbox);
  await new Promise(r => setTimeout(r, 30));
  assert.ok(host.querySelector('.bp-alert-card'), 'Server alerts card renders without throwing when .metrics is absent');
  assert.equal(host.querySelector('.bp-alert-ledger'), null, 'Server alerts omits .bp-alert-ledger when .metrics is absent');
});

check('bluepeak-alerts-ui.js renders compact server-ledger summary when /api/alerts returns .metrics', async () => {
  const alertsSource = fs.readFileSync(path.join(__dirname, 'bluepeak-alerts-ui.js'), 'utf8');
  const view = new FakeElement('section');
  view.id = 'view-workspace';
  view.className = 'view is-active';
  const host = new FakeElement('div');
  host.id = 'bp-alert-host';
  view.append(host);

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: view,
    createElement: tag => new FakeElement(tag, doc),
    createTextNode: txt => ({ textContent: String(txt) }),
    getElementById: id => (id === 'view-workspace' ? view : id === 'bp-alert-host' ? host : null),
    querySelector: sel => (sel === '#bp-alert-host' ? host : null),
    addEventListener() {},
  };

  const actionsCalled = [];
  const sandbox = {
    console, Date, Math, Array, Object, String, JSON, Promise,
    document: doc,
    window: null,
    globalThis: null,
    MutationObserver: class { observe() {} },
    fetch: async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      if (url === '/api/protected') return { ok: true, json: async () => ({ signed_in: true, approved: true, role: 'buyer' }) };
      actionsCalled.push(body.action);
      if (body.action === 'metrics') {
        return { ok: true, json: async () => ({ ok: true, metrics: { decided: 12, winRate: 66.7, averageR: 0.85, totalR: 10.2, open: 3 } }) };
      }
      return { ok: true, json: async () => ({ ok: true, action: body.action }) };
    },
    addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(alertsSource, sandbox);
  await new Promise(r => setTimeout(r, 30));
  assert.ok(actionsCalled.includes('metrics'), 'ServerAlerts fetches action: metrics');
  assert.match(host.textContent, /12 decided|66\.7%/i, 'renders server-ledger summary when .metrics is present');
});

check('bluepeak-alerts-ui.js derives open/expired/total from rows when scan.js metrics omits them (including open-only ledgers)', async () => {
  const alertsSource = fs.readFileSync(path.join(__dirname, 'bluepeak-alerts-ui.js'), 'utf8');
  const view = new FakeElement('section');
  view.id = 'view-workspace';
  view.className = 'view is-active';
  const host = new FakeElement('div');
  host.id = 'bp-alert-host';
  view.append(host);

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    body: view,
    createElement: tag => new FakeElement(tag, doc),
    createTextNode: txt => ({ textContent: String(txt) }),
    getElementById: id => (id === 'view-workspace' ? view : id === 'bp-alert-host' ? host : null),
    querySelector: sel => (sel === '#bp-alert-host' ? host : null),
    addEventListener() {},
  };

  const sandbox = {
    console, Date, Math, Array, Object, String, JSON, Promise,
    document: doc,
    window: null,
    globalThis: null,
    MutationObserver: class { observe() {} },
    fetch: async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      if (url === '/api/protected') return { ok: true, json: async () => ({ signed_in: true, approved: true, role: 'buyer' }) };
      if (body.action === 'metrics') {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            metrics: { decided: 0, wins: 0, losses: 0, winRate: null, averageR: null, profitFactor: null, maxDrawdownR: 0, totalR: 0 },
            rows: [
              { id: '1', status: 'OPEN' },
              { id: '2', status: 'OPEN' },
              { id: '3', status: 'EXPIRED' },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true, action: body.action }) };
    },
    addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(alertsSource, sandbox);
  await new Promise(r => setTimeout(r, 30));
  const ledger = host.querySelector('.bp-alert-ledger');
  assert.ok(ledger, 'renders .bp-alert-ledger for open-only scan.js-shaped metrics');
  assert.match(ledger.textContent, /0 decided · 2 open · 3 recorded/i, 'derives open and total from rows when metrics omits them');
});

/* ================================================================== M3: bluepeak-access-ui.js */

check('bluepeak-access-ui.js fixes Bullish/Bearish direction, wires BPJournal, restores scan snapshot on mount, and parses backtest dates in UTC', async () => {
  const accessSource = fs.readFileSync(path.join(__dirname, 'bluepeak-access-ui.js'), 'utf8');
  const BPJournal = require('./journal.js');
  const BPPatterns = require('./pattern-scanner.js');

  const main = new FakeElement('main');
  const view = new FakeElement('section');
  view.id = 'view-scanners';
  view.className = 'view is-active';
  view.dataset.view = 'scanners';
  main.append(view);

  const doc = {
    readyState: 'complete',
    documentElement: new FakeElement('html'),
    head: new FakeElement('head'),
    body: main,
    createElement: tag => new FakeElement(tag, doc),
    createTextNode: txt => ({ textContent: String(txt) }),
    getElementById: id => (id === 'view-scanners' ? view : view.querySelector(`#${id}`)),
    querySelector: sel => {
      if (sel === '.view.is-active' || sel === '#view-scanners') return view;
      if (sel === 'main') return main;
      if (sel === 'body') return main;
      return view.querySelector(sel) || main.querySelector(sel);
    },
    querySelectorAll: sel => main.querySelectorAll(sel),
    addEventListener() {},
    dispatchEvent() {},
  };

  const markerCalls = [];
  const winEvents = [];
  const localMap = new Map();
  const sessionMap = new Map();
  const fakeBars = makeCandles(120);
  sessionMap.set('bp_last_full_scan_snapshot_v2', JSON.stringify({
    savedAt: Date.now(),
    results: [{
      asset: { symbol: 'BTCUSDT', name: 'Bitcoin', ticker: 'BTC' },
      interval: '1h',
      candles: fakeBars,
      daily: [],
      ticker: { lastPrice: fakeBars[fakeBars.length - 1].close, quoteVolume: 1e8 },
      quoteVolume24h: 1e8,
      analysis: {
        candles: 120,
        events: [{ type: 'bos', direction: 1, time: fakeBars[90].time, detail: 'Break' }],
        stats: { bos: { sample: 1, favorable: 1, percent: 100, windowCandles: 120, windowFrom: fakeBars[0].time, windowTo: fakeBars[119].time, excludedRecent: 0 } },
        uptrend: { up: false, price: fakeBars[119].close, reasons: [] },
        current: [],
      },
      v1: null,
      error: null,
    }],
  }));

  const sandbox = {
    console, Date, Math, Number, Array, Object, String, Set, Map, JSON, Promise, Error, Node: FakeElement,
    document: doc,
    window: null,
    globalThis: null,
    localStorage: { getItem: k => localMap.get(k) ?? null, setItem: (k, v) => localMap.set(k, String(v)) },
    sessionStorage: { getItem: k => sessionMap.get(k) ?? null, setItem: (k, v) => sessionMap.set(k, String(v)) },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ signed_in: true, approved: true, email: 'test@bluepeak.local' }) }),
    BPPatterns: Object.assign({}, BPPatterns, {
      historicalPatternStats: (candles, type) => {
        if (type !== 'bos') return { sampleCount: 0, occurrences: [] };
        return {
          sampleCount: 1,
          favorableRate: 100,
          averageFavorablePct: 2.5,
          averageAdversePct: 0.8,
          occurrences: [{
            direction: 'Bullish',
            time: fakeBars[80].time,
            entry: fakeBars[80].close,
            maxFavorablePct: 2.5,
            maxAdversePct: 0.8,
            change10Pct: 1.2,
            change24Pct: 2.1,
            barrierOutcome: 'WIN',
          }],
        };
      },
      scanStrategies: () => [{
        strategy: 'pump',
        timeframe: '1h',
        side: 'LONG',
        direction: 'Bullish',
        entry: 67500,
        stop: 66500,
        takeProfit1: 69500,
        takeProfit2: 71500,
        time: fakeBars[119].time,
        rr2: 2,
      }],
    }),
    BPAssetScanner: {
      latestCompletedBar: () => fakeBars[119].time,
      getMatches: () => [],
      getBacktests: () => [],
      loadAllTickers: async () => new Map(),
      loadCandles: async () => { throw new Error('feed down'); },
    },
    BPJournal,
    BluePeakTerminal: {
      plotPatternMarker: args => markerCalls.push(args),
      plotTradeLevels: () => {},
    },
    Event: function (t) { this.type = t; },
    CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
    addEventListener() {},
    dispatchEvent: ev => winEvents.push(ev),
    setTimeout, clearTimeout,
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(accessSource + '\nwindow.__testHooks = { runBacktestUI, renderHistoricalOutcomes, trackSignalsFromResults };', sandbox);
  await new Promise(r => setTimeout(r, 30));

  const po = view.querySelector('#bp-pattern-outcomes');
  assert.ok(po && !po.hidden, 'restoreScanSnapshot restores cached scan outcomes on authorized mount');
  assert.match(po.textContent, /Bullish/, 'renderHistoricalOutcomes must display Bullish for string direction="Bullish"');
  const viewChartBtns = po.querySelectorAll('.bp-chart-link');
  assert.ok(viewChartBtns.length >= 1, 'occurrence View on Chart button exists');
  viewChartBtns[0].dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  assert.equal(markerCalls.length, 1);
  assert.ok(markerCalls[0].direction === 'Bullish' || Number(markerCalls[0].direction) > 0, 'plotPatternMarker must receive positive/Bullish direction');

  const rawJournal = localMap.get('bp_signal_journal_v1');
  assert.ok(rawJournal && JSON.parse(rawJournal).length >= 1, 'trackSignalsFromResults persists setups to bp_signal_journal_v1 via BPJournal');
  assert.ok(winEvents.some(e => e.type === 'bp:signals-updated'), 'dispatches bp:signals-updated');

  assert.match(accessSource, /T00:00:00Z/, 'backtest start date must parse as UTC');
  assert.match(accessSource, /T23:59:59\.999Z/, 'backtest end date must parse as UTC');
  view.querySelector('#bp-backtest-asset').value = 'BTCUSDT';
  await sandbox.__testHooks.runBacktestUI();
  const btStatus = view.querySelector('#bp-backtest-status').textContent;
  const btResult = view.querySelector('#bp-backtest-result').innerHTML + view.querySelector('#bp-backtest-result').textContent;
  assert.doesNotMatch(btResult, /Trade log · 0 trades/, '0 loaded markets must not render misleading 0 trades metric card');
  assert.match(btStatus + ' ' + btResult, /unavailable|no market|could not load/i, '0 loaded markets shows explicit error message');
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      passed += 1;
      console.log(`  ok ${t.name}`);
    } catch (err) {
      failed += 1;
      console.error(`  FAIL ${t.name}: ${err && err.message ? err.message : err}`);
    }
  }
  console.log(`\nSummary: ${passed} passed, ${failed} failed (${tests.length} total)`);
  if (failed > 0) process.exitCode = 1;
})();
