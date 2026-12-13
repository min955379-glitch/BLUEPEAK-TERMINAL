/* BluePeak Terminal — market data layer.
 *
 * Original implementation. The *design* (one provider module per data source, a scored
 * fallback chain per endpoint, stale-while-revalidate caching) was studied from
 * OpenTerminal (MIT) and HyperData Terminal (Apache-2.0); no code was copied.
 *
 * Every value this module returns carries a provenance stamp so the UI can label it:
 *   live    — fetched from the primary provider within the fresh window
 *   delayed — served from cache inside the fresh window but past the "live" threshold
 *   cached  — served from cache past the fresh window, background refresh running
 *   stale   — served from cache past the hard limit (callers should refuse to scan)
 *   demo    — synthetic data, clearly labelled
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BPData = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BAR_MS = { '1m': 60000, '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 };

  /* ------------------------------------------------------------------ provenance */

  const PROVENANCE = {
    live:    { label: 'LIVE',    detail: 'Fetched from the primary feed just now' },
    delayed: { label: 'DELAYED', detail: 'Cached copy, within tolerance' },
    cached:  { label: 'CACHED',  detail: 'Cached copy, refreshing in background' },
    stale:   { label: 'STALE',   detail: 'Cached copy past its hard limit — not used for signals' },
    demo:    { label: 'DEMO',    detail: 'Synthetic data for layout only — not market data' },
  };

  function stamp(value, provenance, extra) {
    const meta = PROVENANCE[provenance] || PROVENANCE.delayed;
    return Object.assign({
      value,
      provenance,
      label: meta.label,
      detail: meta.detail,
      asOf: Date.now(),
    }, extra || {});
  }

  /* Classify a cached entry by age against its soft and hard limits. */
  function classifyAge(ageMs, softMs, hardMs) {
    if (!Number.isFinite(ageMs)) return 'stale';
    if (ageMs <= softMs * 0.25) return 'live';
    if (ageMs <= softMs) return 'delayed';
    if (ageMs <= hardMs) return 'cached';
    return 'stale';
  }

  /* ------------------------------------------------------------------ freshness */

  function latestCompletedBar(interval, now) {
    const step = BAR_MS[interval] || BAR_MS['1h'];
    return Math.floor((Number(now) || Date.now()) / step) * step - step;
  }

  /* A series is usable for a *signal* only when it ends exactly on the latest completed
   * bar. The age cap is a second net for clock-skewed series that happen to align. */
  function candleFreshness(candles, interval, now) {
    const step = BAR_MS[interval] || BAR_MS['1h'];
    const at = Number(now) || Date.now();
    const last = Array.isArray(candles) && candles.length ? Number(candles[candles.length - 1].time) : null;
    const expected = latestCompletedBar(interval, at);
    if (!Number.isFinite(last)) {
      return { fresh: false, lastTime: null, ageMs: null, expectedTime: expected, missingBars: null };
    }
    const ageMs = Math.max(0, at - last);
    const missingBars = Math.max(0, Math.round((expected - last) / step));
    return {
      fresh: missingBars === 0 && ageMs <= 2 * step,
      lastTime: last,
      ageMs,
      expectedTime: expected,
      missingBars,
    };
  }

  /* ------------------------------------------------------------------ provider chain */

  /* A provider is { id, label, url(fn), parse(fn), mapErr? }. The chain tries them in
   * order, remembers which one worked, and scores each attempt so a perpetually failing
   * provider stops being tried first. */
  function createChain(id, providers, options) {
    const opts = options || {};
    const stats = new Map(providers.map(p => [p.id, { ok: 0, fail: 0, lastOk: 0, lastFail: 0 }]));
    const history = [];

    function rank() {
      return providers.slice().sort((a, b) => {
        const sa = stats.get(a.id), sb = stats.get(b.id);
        /* success ratio with a prior so a provider that has never run is not starved */
        const ra = (sa.ok + 1) / (sa.ok + sa.fail + 2);
        const rb = (sb.ok + 1) / (sb.ok + sb.fail + 2);
        if (ra !== rb) return rb - ra;
        return (sb.lastOk || 0) - (sa.lastOk || 0);
      });
    }

    async function attempt(provider, ctx) {
      const url = typeof provider.url === 'function' ? provider.url(ctx) : provider.url;
      const response = await ctx.fetchImpl(url, { headers: { accept: 'application/json' }, signal: ctx.signal });
      if (!response.ok) throw new Error(`${provider.label}: HTTP ${response.status}`);
      const raw = await response.json();
      const parsed = provider.parse(raw, ctx);
      if (parsed == null) throw new Error(`${provider.label}: unexpected response shape`);
      return parsed;
    }

    return {
      id,
      providers: providers.map(p => p.id),
      stats: () => Object.fromEntries(stats),
      history: () => history.slice(-20),
      /* Returns { ok:true, value, provider } or { ok:false, attempts:[...] }. */
      async run(ctx) {
        const attempts = [];
        for (const provider of rank()) {
          const started = Date.now();
          try {
            const value = await attempt(provider, ctx);
            const s = stats.get(provider.id);
            s.ok += 1; s.lastOk = Date.now();
            attempts.push({ provider: provider.id, ok: true, ms: Date.now() - started });
            history.push({ chain: id, provider: provider.id, ok: true, at: Date.now(), ms: Date.now() - started });
            return { ok: true, value, provider: provider.id, label: provider.label, attempts };
          } catch (error) {
            const s = stats.get(provider.id);
            s.fail += 1; s.lastFail = Date.now();
            const message = String(error && error.message || error).slice(0, 160);
            attempts.push({ provider: provider.id, ok: false, ms: Date.now() - started, error: message });
            history.push({ chain: id, provider: provider.id, ok: false, at: Date.now(), error: message });
          }
        }
        return { ok: false, attempts };
      },
    };
  }

  /* ------------------------------------------------------------------ cache */

  /* Stale-while-revalidate over localStorage with a memory mirror, capped writes, and an
   * explicit provenance on every read. Never throws: a corrupt or unavailable store simply
   * misses the cache. */
  function createCache(options) {
    const opts = options || {};
    const prefix = opts.prefix || 'bp_dl2:';
    const memory = new Map();
    const inflight = new Map();

    function store(kind) {
      try {
        const s = (typeof globalThis !== 'undefined' && globalThis[kind]) || null;
        if (!s) return null;
        const probe = prefix + 'probe';
        s.setItem(probe, '1'); s.removeItem(probe);
        return s;
      } catch { return null; }
    }
    const local = store('localStorage');
    const session = store('sessionStorage');
    const backing = opts.session ? session : local;

    function read(key) {
      const now = Date.now();
      if (memory.has(key)) {
        const hit = memory.get(key);
        return { value: hit.value, savedAt: hit.savedAt, ageMs: now - hit.savedAt, source: hit.source, from: 'memory' };
      }
      if (!backing) return null;
      try {
        const raw = backing.getItem(prefix + key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || !('value' in parsed) || !Number.isFinite(parsed.savedAt)) return null;
        memory.set(key, parsed);
        return { value: parsed.value, savedAt: parsed.savedAt, ageMs: now - parsed.savedAt, source: parsed.source, from: 'storage' };
      } catch { return null; }
    }

    function write(key, value, source) {
      const entry = { value, savedAt: Date.now(), source: source || null };
      memory.set(key, entry);
      if (!backing) return entry;
      try { backing.setItem(prefix + key, JSON.stringify(entry)); }
      catch {
        /* Quota exceeded: drop the oldest half of our own keys and retry once. */
        try {
          const mine = [];
          for (let i = 0; i < backing.length; i++) {
            const k = backing.key(i);
            if (k && k.startsWith(prefix)) mine.push({ k, savedAt: (JSON.parse(backing.getItem(k) || '{}').savedAt) || 0 });
          }
          mine.sort((a, b) => a.savedAt - b.savedAt).slice(0, Math.ceil(mine.length / 2)).forEach(x => backing.removeItem(x.k));
          backing.setItem(prefix + key, JSON.stringify(entry));
        } catch { /* give up silently — memory cache still works */ }
      }
      return entry;
    }

    /* The core primitive: return cached data immediately (with provenance), refresh in the
     * background when it is older than `softMs`, and hand back fresh data when `forceRefresh`
     * is set or nothing usable is cached. */
    async function swr(key, loader, timing) {
      const t = Object.assign({ softMs: 120000, hardMs: 900000, forceRefresh: false }, timing || {});
      const hit = read(key);
      const fresh = hit && classifyAge(hit.ageMs, t.softMs, t.hardMs);

      if (hit && fresh !== 'stale' && !t.forceRefresh) {
        if (fresh === 'cached' && !inflight.has(key)) {
          /* revalidate in the background; the caller already has usable data */
          const task = (async () => {
            try {
              const result = await loader();
              write(key, result.value, result.source);
              return result;
            } catch { return null; }
            finally { inflight.delete(key); }
          })();
          inflight.set(key, task);
        }
        return stamp(hit.value, fresh, { savedAt: hit.savedAt, ageMs: hit.ageMs, source: hit.source });
      }

      if (inflight.has(key)) {
        const shared = await inflight.get(key);
        if (shared) return stamp(shared.value, 'live', { savedAt: shared.savedAt || Date.now(), source: shared.source });
      }

      const task = (async () => {
        const result = await loader();
        write(key, result.value, result.source);
        return { value: result.value, source: result.source, savedAt: Date.now() };
      })();
      inflight.set(key, task);
      try {
        const result = await task;
        return stamp(result.value, 'live', { savedAt: result.savedAt, source: result.source });
      } catch (error) {
        /* The network failed. A cache inside the hard limit is still better than a blank
         * screen — but it is labelled `stale` so no signal is built on it. */
        if (hit) return stamp(hit.value, 'stale', { savedAt: hit.savedAt, ageMs: hit.ageMs, source: hit.source, error: String(error && error.message || error) });
        throw error;
      } finally {
        if (inflight.get(key) === task) inflight.delete(key);
      }
    }

    return {
      read, write, swr,
      clear(key) {
        memory.delete(key);
        try { backing && backing.removeItem(prefix + key); } catch { /* noop */ }
      },
      clearAll() {
        memory.clear();
        if (!backing) return;
        try {
          const mine = [];
          for (let i = 0; i < backing.length; i++) { const k = backing.key(i); if (k && k.startsWith(prefix)) mine.push(k); }
          mine.forEach(k => backing.removeItem(k));
        } catch { /* noop */ }
      },
      size: () => memory.size,
    };
  }

  return {
    BAR_MS, PROVENANCE, stamp, classifyAge,
    latestCompletedBar, candleFreshness,
    createChain, createCache,
  };
});
