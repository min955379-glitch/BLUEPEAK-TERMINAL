/* Regression tests for custom <select> dropdown placement (.bp-field), Top-Layer popover
 * stacking, programmatic .value sync, workspace menu positioning & live widget preservation,
 * and CSS dialog/drag/admin fixes.
 * Run with: node test-ui-dropdowns.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ui = fs.readFileSync(path.join(__dirname, 'bluepeak-ui.js'), 'utf8');
const ws = fs.readFileSync(path.join(__dirname, 'bluepeak-workspace.js'), 'utf8');
const dsCss = fs.readFileSync(path.join(__dirname, 'bluepeak-design-system.css'), 'utf8');
const termCss = fs.readFileSync(path.join(__dirname, 'bluepeak-terminal.css'), 'utf8');

class MiniElement {
  constructor(tag, owner) {
    this.tagName = tag.toUpperCase();
    this.owner = owner;
    this.children = [];
    this.childNodes = this.children;
    this.parentNode = null;
    this.parentElement = null;
    this.attrs = {};
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.tabIndex = 0;
    this.id = '';
    this.htmlFor = '';
    this.style = {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    };
    this.listeners = {};
    this._className = '';
    this._popoverOpen = false;
    this.popoverCalls = [];
    this.classList = {
      add: (...xs) => xs.forEach(x => this._classSet().add(x)),
      remove: (...xs) => xs.forEach(x => this._classSet().delete(x)),
      contains: x => this._classSet().has(x),
      toggle: (x, on) => {
        const set = this._classSet();
        if (on === undefined) on = !set.has(x);
        on ? set.add(x) : set.delete(x);
        return on;
      },
    };
  }
  _classSet() {
    if (!this._classes) this._classes = new Set(this._className.split(/\s+/).filter(Boolean));
    return this._classes;
  }
  set className(value) { this._className = String(value); this._classes = new Set(this._className.split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classSet()].join(' '); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); if (k === 'for') this.htmlFor = String(v); }
  getAttribute(k) { if (k === 'id' && this.id) return this.id; if (k === 'for' && this.htmlFor) return this.htmlFor; return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; if (k === 'for') this.htmlFor = ''; }
  addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); }
  removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter(f => f !== fn); }
  dispatchEvent(e) { e.target ??= this; for (const fn of [...(this.listeners[e.type] || [])]) fn(e); return !e.defaultPrevented; }
  append(...nodes) {
    for (const n of nodes) {
      if (!n) continue;
      if (n.parentNode) n.parentNode.removeChild(n);
      this.children.push(n);
      n.parentNode = this;
      n.parentElement = this;
    }
  }
  appendChild(n) { this.append(n); return n; }
  insertBefore(n, ref) {
    if (n.parentNode) n.parentNode.removeChild(n);
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(n);
    else this.children.splice(i, 0, n);
    n.parentNode = this;
    n.parentElement = this;
    return n;
  }
  removeChild(n) {
    const i = this.children.indexOf(n);
    if (i >= 0) this.children.splice(i, 1);
    n.parentNode = null;
    n.parentElement = null;
    return n;
  }
  replaceChildren(...nodes) {
    for (const n of this.children) { n.parentNode = null; n.parentElement = null; }
    this.children = [];
    this.childNodes = this.children;
    this.append(...nodes);
  }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) {
      if (sel === 'dialog[open]' && n.tagName === 'DIALOG' && n.open) return n;
      if (sel.startsWith('.') && n.classList?.contains(sel.slice(1))) return n;
      if (n.tagName?.toLowerCase() === sel.toLowerCase()) return n;
    }
    return null;
  }
  matches(sel) {
    if (sel === ':popover-open') return this._popoverOpen;
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }
  showPopover() {
    if (this._popoverOpen) throw new Error('InvalidStateError: already open');
    this._popoverOpen = true;
    this.owner._popoverLog.push(`${this.className || this.tagName}:show`);
  }
  hidePopover() {
    if (!this._popoverOpen) return;
    this._popoverOpen = false;
    this.owner._popoverLog.push(`${this.className || this.tagName}:hide`);
  }
  querySelectorAll(sel) {
    const all = [];
    const walk = n => (n.children || []).forEach(c => { all.push(c); walk(c); });
    walk(this);
    const parts = sel.split(',').map(s => s.trim());
    return all.filter(n => parts.some(p => {
      if (p === '[role="option"]') return n.getAttribute('role') === 'option';
      if (p === '[role="listbox"]') return n.getAttribute('role') === 'listbox';
      if (p === '[aria-selected="true"]') return n.getAttribute('aria-selected') === 'true';
      if (p === '[data-bp-select-header]') return Object.hasOwn(n.dataset, 'bpSelectHeader');
      if (p === '[data-bp-select-title]') return Object.hasOwn(n.dataset, 'bpSelectTitle');
      if (p.startsWith('select:not(')) return n.tagName === 'SELECT';
      const labelFor = /^label\[for="([^"]+)"\]$/.exec(p);
      if (labelFor) return n.tagName === 'LABEL' && n.getAttribute('for') === labelFor[1];
      if (p.startsWith('#')) return n.id === p.slice(1);
      if (p.startsWith('.')) return n.classList.contains(p.slice(1));
      return n.tagName.toLowerCase() === p.toLowerCase();
    }));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  focus() { this.owner.activeElement = this; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.owner.body; }
  getBoundingClientRect() { return { top: 100, left: 20, right: 180, bottom: 140, width: 160, height: 40 }; }
  get offsetHeight() { return 120; }
  get scrollHeight() { return 120; }
  get textContent() { return this._textContent !== undefined ? this._textContent : this.children.map(x => x.textContent || '').join(''); }
  set textContent(x) { this._textContent = String(x); this.replaceChildren(); }
}

const MiniSelectProto = Object.create(MiniElement.prototype);
Object.defineProperty(MiniSelectProto, 'selectedIndex', {
  configurable: true,
  get() { return this._selectedIndex; },
  set(i) { this._selectedIndex = Number(i); },
});
Object.defineProperty(MiniSelectProto, 'value', {
  configurable: true,
  get() { return this.options[this._selectedIndex]?.value ?? ''; },
  set(v) {
    const idx = this.options.findIndex(o => o.value === String(v));
    if (idx >= 0) this._selectedIndex = idx;
  },
});
Object.defineProperty(MiniSelectProto, 'selectedOptions', {
  configurable: true,
  get() { return [this.options[this._selectedIndex]]; },
});

function makeSelect(doc, id, optionValues) {
  const sel = new MiniElement('select', doc);
  Object.setPrototypeOf(sel, MiniSelectProto);
  sel.id = id;
  sel.options = optionValues.map(([value, label]) => ({ value, textContent: label, disabled: false }));
  sel._selectedIndex = 0;
  return sel;
}

// 1. Test .bp-field wrapping, .setting-row label extraction, trailing sibling (#bp-strategy-volume-custom),
//    <label for="compare-select"> forwarding, Top-Layer showPopover ordering, programmatic .value sync,
//    ArrowUp wrap & Escape focus restoration.
const doc = {
  readyState: 'loading',
  listeners: {},
  activeElement: null,
  _popoverLog: [],
  addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
  removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter(f => f !== fn); },
  createElement(tag) { return new MiniElement(tag, this); },
  querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
  querySelector(sel) { return this.body.querySelector(sel); },
  getElementById(id) { return this.body.querySelector(`#${id}`); },
};
doc.body = new MiniElement('body', doc);
doc.documentElement = new MiniElement('html', doc);
doc.documentElement.setAttribute('data-theme', 'dark');

// A: Settings row (<label class="setting-row"><span><b>Default timeframe</b><small>Apply next reload</small></span><select>)
const settingsCard = new MiniElement('section', doc);
const settingLabel = new MiniElement('label', doc);
settingLabel.className = 'setting-row';
const settingSpan = new MiniElement('span', doc);
const bEl = new MiniElement('b', doc); bEl.textContent = 'Default timeframe';
const smallEl = new MiniElement('small', doc); smallEl.textContent = 'Apply on the next chart reload';
settingSpan.append(bEl, smallEl);
const settingSel = makeSelect(doc, 'default-timeframe', [['15m', '15m'], ['1h', '1h'], ['4h', '4h']]);
settingLabel.append(settingSpan, settingSel);
settingsCard.append(settingLabel);

// B: Strategy volume with trailing custom input
const formHost = new MiniElement('div', doc);
const volLabel = new MiniElement('label', doc);
const volSel = makeSelect(doc, 'bp-strategy-volume', [['5000000', '$5M'], ['custom', 'Custom…']]);
const volCustom = new MiniElement('input', doc); volCustom.id = 'bp-strategy-volume-custom';
volLabel.append(volSel, volCustom);
formHost.append(volLabel);

// C: External <label for="compare-select">
const toolbar = new MiniElement('div', doc);
const cmpLabel = new MiniElement('label', doc); cmpLabel.setAttribute('for', 'compare-select'); cmpLabel.textContent = 'Compare';
const cmpSel = makeSelect(doc, 'compare-select', [['', 'Off'], ['ETHUSDT', 'ETH']]);
toolbar.append(cmpLabel, cmpSel);

doc.body.append(settingsCard, formHost, toolbar);

const win = {
  innerWidth: 1280,
  innerHeight: 800,
  listeners: {},
  navigator: { maxTouchPoints: 10 }, // Touchscreen laptop MUST stay desktop mode!
  matchMedia: () => ({ matches: false }),
  addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
  removeEventListener(k, fn) { if (this.listeners[k]) this.listeners[k] = this.listeners[k].filter(f => f !== fn); },
};
const ctx = {
  window: win,
  document: doc,
  HTMLSelectElement: { prototype: MiniSelectProto },
  setTimeout,
  clearTimeout,
  console,
  Event: function (t) { this.type = t; },
  CustomEvent: function (t) { this.type = t; },
  MutationObserver: function () { this.observe = () => {}; },
  localStorage: { getItem() { return null; }, setItem() {} },
};
const instrumentedUi = ui.replace(
  "if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initialize,{once:true});else initialize();",
  "window.__testInitSelects=initializeSelects;"
);
vm.runInNewContext(instrumentedUi, ctx);
win.__testInitSelects();

// Verify settings row stayed ONE single flex item with setting-row moved to .bp-field
assert.equal(settingsCard.children.length, 1, 'setting-row must remain a single child inside page-card');
const settingField = settingsCard.children[0];
assert.ok(settingField.classList.contains('bp-field') && settingField.classList.contains('setting-row'), 'setting-row class moved onto .bp-field');
assert.equal(settingLabel.classList.contains('setting-row'), false, 'inner label no longer duplicates setting-row');
assert.equal(settingLabel.contains(settingSel), false, 'native select moved outside label');
const settingTrigger = settingField.querySelector('.bp-select-control');
assert.equal(settingTrigger.getAttribute('aria-label'), 'Default timeframe', 'setting-row label extracts <b> text cleanly without concatenated <small>');

// Verify #bp-strategy-volume-custom stays AFTER .bp-select-wrap inside the same .bp-field
assert.equal(formHost.children.length, 1, 'volume field remains a single child in .bp-form');
const volField = formHost.children[0];
assert.equal(volField.children[0], volLabel);
assert.ok(volField.children[1].classList.contains('bp-select-wrap'));
assert.equal(volField.children[2], volCustom, 'trailing custom input sits after .bp-select-wrap');

// Verify <label for="compare-select"> forwards to custom trigger
const cmpTrigger = toolbar.querySelector('.bp-select-control');
assert.equal(cmpLabel.getAttribute('for'), cmpTrigger.id, 'external label for= points to custom button');

// Verify programmatic .value assignment updates visible trigger text
cmpSel.value = 'ETHUSDT';
assert.match(cmpTrigger.textContent, /ETH/, 'programmatic select.value updates trigger text');
cmpSel.value = '';
assert.match(cmpTrigger.textContent, /Off/, 'programmatic reset to empty value updates trigger text');

// Verify touchscreen desktop laptop opens desktop portal via showPopover() (NOT mobile bottom-sheet)
settingTrigger.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
const portal = doc.body.children.find(x => x.classList.contains('bp-select-menu'));
assert.equal(portal.classList.contains('is-mobile'), false, 'touchscreen desktop laptop must not force mobile bottom sheet');
assert.equal(portal._popoverOpen, true, 'selectPortal.showPopover() must be called so menu stacks above modal dialogs');

// Verify ArrowUp when current === -1 focuses last option, and Escape restores focus to active trigger
const listbox = portal.querySelector('[role="listbox"]');
doc.activeElement = null;
listbox.dispatchEvent({ type: 'keydown', key: 'ArrowUp', preventDefault() {} });
const opts = portal.querySelectorAll('[role="option"]');
assert.equal(doc.activeElement, opts[opts.length - 1], 'ArrowUp with no active option wraps to last option');
listbox.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
assert.equal(portal.hidden, true, 'Escape closes select portal');
assert.equal(doc.activeElement, settingTrigger, 'Escape restores focus to trigger button');

// Verify opening a select inside an open <dialog> mounts selectPortal inside that dialog (avoiding showModal inertness)
// and restores it to document.body on close.
const modalDialog = new MiniElement('dialog', doc);
modalDialog.setAttribute('open', '');
modalDialog.open = true;
const modalSel = makeSelect(doc, 'alert-asset', [['BTCUSDT', 'Bitcoin (BTC)'], ['ETHUSDT', 'Ethereum (ETH)']]);
const modalLabel = new MiniElement('label', doc);
modalLabel.textContent = 'Asset';
modalLabel.append(modalSel);
modalDialog.append(modalLabel);
doc.body.append(modalDialog);
win.__testInitSelects();
const modalTrigger = modalDialog.querySelector('.bp-select-control');
modalTrigger.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
assert.equal(portal.parentNode, modalDialog, 'selectPortal must mount inside open <dialog> so showModal() does not mark it inert');
assert.equal(portal._popoverOpen, true, 'selectPortal still uses Top-Layer showPopover inside <dialog>');
portal.querySelectorAll('[role="option"]')[1].dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
assert.equal(modalSel.value, 'ETHUSDT', 'clicking option inside modal <dialog> updates selection');
assert.equal(portal.parentNode, doc.body, 'selectPortal returns to document.body after close');

// 2. Verify workspace menu positioning (no scrollY/scrollX offset on position:fixed) & live widget preservation
assert.doesNotMatch(ws, /rect\.top\s*\+\s*window\.scrollY/, '#bp-ws-menu must not add window.scrollY to position:fixed');
assert.doesNotMatch(ws, /rect\.left\s*\+\s*window\.scrollX/, '#bp-ws-menu must not add window.scrollX to position:fixed');
assert.match(ws, /toggleAddMenu[\s\S]*getBoundingClientRect/, '#bp-ws-addmenu must anchor to its trigger rect');
assert.match(ws, /EMBEDDED_SELECTORS|preserve|detach/i, 'workspace render preserves live embedded widgets');

// 3. Verify CSS fixes (scrollable dialogs, dark-mode admin theme toggle, dragging pointer-events, monitor-controls specificity)
assert.doesNotMatch(dsCss, /\.app-dialog[^{]*\{[^}]*overflow:\s*visible\s*!important/, 'modal dialogs must remain vertically scrollable');
assert.match(dsCss, /\.top\s+\.bp-theme-toggle[^{]*\{[^}]*position:\s*static/, 'admin header theme toggle must be position:static in both dark and light modes');
assert.match(dsCss, /\.bp-widget\.is-dragging[^{]*\{[^}]*pointer-events:\s*none/, 'dragging widget must have pointer-events:none for elementFromPoint drop detection');
assert.match(termCss, /\.monitor-controls\s+\.bp-field\s*>\s*\.bp-select-wrap/, 'monitor-controls select wrap selector must out-specify .bp-field>.bp-select-wrap');

// 4. Verify Market Watch renderCoins() reconciles rows in-place with delegated clicks (never wipes innerHTML on live ticks)
const marketCore = fs.readFileSync(path.join(__dirname, 'market-core.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
assert.match(marketCore, /function bindCoinListDelegation\(/, 'Market Watch must use delegated click handling on #coin-list');
assert.match(marketCore, /function updateCoinRow\(/, 'Market Watch must update existing .coinrow nodes in-place during live ticks');
assert.doesNotMatch(marketCore, /function renderCoins[\s\S]{0,600}\$\('#coin-list'\)\.innerHTML=list\.map/, 'renderCoins must not destroy and recreate all .coinrow nodes via innerHTML on every tick');

// 5. Verify unified indicator math, Chart Studio mode switcher, Workspace menu button, beginner UX & 5-screen responsive CSS
assert.match(marketCore, /function calcEMA\(values,period\)/, 'Canvas chart must use shared SMA-seeded calcEMA');
assert.match(marketCore, /bp:timeframe-change/, 'setTimeframe must dispatch bp:timeframe-change for Pro Chart sync');
assert.match(marketCore, /bp:candles-updated/, 'live kline updates must dispatch bp:candles-updated for Pro Chart live ticks');
assert.match(indexHtml, /id="bp-cs-mode-bar"/, 'Chart Studio must provide unified Pro / Drawing mode switcher');
assert.match(ws, /bp-widget-menu-btn/, 'Workspace widgets must expose a visible menu trigger button');
assert.match(dsCss, /\.bp-health-dot\s*\{/, 'Server alerts health dot must be styled');
assert.match(termCss, /max-width:\s*1920px/, 'Big-screen ultrawide container max-width must be defined');
assert.match(termCss, /max-height:\s*500px/, 'Landscape mobile compact sticky header media query must be defined');

console.log('PASS test-ui-dropdowns: .bp-field wrapping, .setting-row extraction, trailing inputs, label forwarding, programmatic .value sync, Top-Layer showPopover, keyboard focus restore, workspace menus, Market Watch in-place updates, unified charts/indicators, and 5-screen responsive CSS contracts.');
