/* BluePeak Terminal — server-side market scan.
 *
 * Runs in a Supabase edge function on a cron. It fetches public Binance candles, runs the
 * exact same rule engine the browser uses (`pattern-scanner.js`, MIT, original work),
 * then fans the fresh setups out to Telegram/Discord and records them in the signal
 * ledger. Because it lives on the server it keeps working with the terminal closed.
 *
 * Icons and message copy live in notify.js; this file is only orchestration.
 */
/* The rule engine is the browser's own pattern-scanner.js, vendored unchanged into
 * supabase/functions/_shared so the edge function and the UI can never disagree. */
import '../_shared/pattern-scanner.js';
import { createNotifier, createDeliveryStore, formatDigest, selectNewSignals } from './notify.js';

const SPOT = 'https://data-api.binance.vision';

async function publicJson(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

/* Binance klines are arrays; the scanner wants objects with millisecond timestamps. */
export function mapKlines(rows) {
  return (rows || []).map(row => ({
    time: Number(row[0]),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    vol: Number(row[5]),
  })).filter(c => [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite));
}

export function loadCandles(symbol, interval, limit, fetchImpl) {
  const url = `${SPOT}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;
  return publicJson(url, fetchImpl).then(mapKlines);
}

/* The scanner is a UMD bundle: importing it defines root.BPPatterns. */
function engine(root = globalThis) {
  const api = root.BPPatterns;
  if (!api || typeof api.scanStrategies !== 'function') throw new Error('pattern-scanner.js did not register BPPatterns');
  return api;
}

const DEFAULTS = {
  symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
  interval: '1h',
  limit: 500,
  dailyLimit: 400,
  concurrency: 4,
  minQuoteVolume: 5_000_000,
  perSymbolLimit: 6,
  lookback: 2,
  only: null,
};

function intervalToMs(interval) {
  const match = /^(\d+)([mhdw])$/i.exec(String(interval || '').trim());
  if (!match) return 3_600_000;
  const n = Number(match[1]);
  const unit = match[2].toLowerCase();
  const mult = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 604_800_000;
  return n > 0 ? n * mult : 3_600_000;
}

/* Scan one symbol and return at most `perSymbolLimit` setups from the newest candles.
 * The scanner looks at the whole array and labels each setup with its own candle time,
 * so the newest `maxAgeBars` matter. */
export async function scanSymbol(symbol, options, fetchImpl) {
  const opts = { ...DEFAULTS, ...options };
  const rules = engine();
  const [candles, daily] = await Promise.all([
    loadCandles(symbol, opts.interval, opts.limit, fetchImpl),
    loadCandles(symbol, '1d', opts.dailyLimit, fetchImpl).catch(() => []),
  ]);
  if (candles.length < 120) return { symbol, candles, closed: [], signals: [], skipped: 'not enough history' };
  /* Binance returns the candle that is still forming. `scanStrategies` evaluates only the
   * last bar of whatever it is given, so the forming bar is dropped and the completed
   * ones are replayed one at a time. A cron that runs a minute late therefore still sees
   * a setup that printed on the previous close. */
  const closed = candles.slice(0, -1);
  const barsIn24h = Math.max(1, Math.round(86_400_000 / intervalToMs(opts.interval)));
  const recent = closed.slice(-barsIn24h);
  const quoteVolume24h = recent.reduce((sum, c) => sum + c.close * c.vol, 0);
  if (quoteVolume24h < opts.minQuoteVolume) {
    return { symbol, candles, closed, signals: [], skipped: `thin volume (${Math.round(quoteVolume24h).toLocaleString('en-US')} USDT)` };
  }
  const lookback = Math.max(1, Math.min(12, opts.lookback || 2));
  const signals = [];
  for (let back = 0; back < lookback; back++) {
    const window = closed.slice(0, closed.length - back);
    if (window.length < 120) break;
    const found = rules.scanStrategies({
      candles: window,
      dailyCandles: daily.filter(c => c.time <= window[window.length - 1].time),
      timeframe: opts.interval,
      quoteVolume24h,
      ...(opts.only ? { only: opts.only } : {}),
    }) || [];
    for (const signal of found) signals.push(signal);
  }
  const seen = new Set();
  const fresh = signals
    .filter(signal => {
      if (!signal || !Number.isFinite(signal.time)) return false;
      const key = `${signal.strategy}:${signal.side}:${signal.time}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.time - a.time)
    .slice(0, opts.perSymbolLimit);
  return { symbol, candles, closed, signals: fresh };
}

/* Scan every configured symbol with bounded concurrency so we never open 45 sockets. */
export async function scanSymbols(symbols, options = {}, fetchImpl) {
  const opts = { ...DEFAULTS, ...options };
  const list = (symbols && symbols.length ? symbols : opts.symbols).slice(0, 60);
  const results = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(opts.concurrency, list.length) }, async () => {
    while (cursor < list.length) {
      const symbol = list[cursor++];
      try {
        results.push(await scanSymbol(symbol, opts, fetchImpl));
      } catch (error) {
        results.push({ symbol, candles: [], closed: [], signals: [], error: String(error && error.message || error).slice(0, 160) });
      }
    }
  });
  await Promise.all(workers);
  /* A stable id is what makes delivery idempotent: the same setup rescanned tomorrow
   * maps to the same row, so the user is never told twice. */
  const signals = results.flatMap(r => r.signals.map(s => ({
    ...s,
    symbol: r.symbol,
    id: [r.symbol, s.strategy, s.timeframe, s.time].join('|'),
  })));
  return { results, signals, scanned: list.length, failed: results.filter(r => r.error).length };
}

/* ------------------------------------------------------------------ ledger */

export function createSignalLedger(client, table = 'bp_signal_ledger') {
  return {
    async listOpen() {
      const { data, error } = await client.from(table).select('*').eq('status', 'OPEN').limit(500);
      if (error) throw new Error(error.message);
      return data || [];
    },
    async upsertOpen(signals) {
      if (!signals.length) return 0;
      const rows = signals.map(s => ({
        id: s.id,
        symbol: s.symbol,
        strategy: s.strategy,
        side: s.side,
        timeframe: s.timeframe,
        entry: s.entry,
        stop: s.stop,
        take_profit1: s.takeProfit1 ?? null,
        take_profit2: s.takeProfit2 ?? null,
        signal_time: new Date(Number(s.time)).toISOString(),
        status: 'OPEN',
        payload: s,
      }));
      const { error } = await client.from(table).upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw new Error(error.message);
      return rows.length;
    },
    /* Settle open rows against the candles we just downloaded. The conservative rule is
     * copied from journal.js: if the stop and the target fall inside the same candle the
     * trade is booked as a loss, never a win. */
    async settle(symbol, candles) {
      const open = (await this.listOpen()).filter(r => r.symbol === symbol);
      if (!open.length || !candles.length) return 0;
      let settled = 0;
      for (const row of open) {
        const started = new Date(row.signal_time).getTime();
        for (const candle of candles) {
          if (candle.time <= started) continue;
          const long = row.side === 'LONG';
          const stopHit = long ? candle.low <= row.stop : candle.high >= row.stop;
          const target = row.take_profit1 ?? row.take_profit2;
          const targetHit = target != null && (long ? candle.high >= target : candle.low <= target);
          if (!stopHit && !targetHit) continue;
          const win = targetHit && !stopHit;
          const exit = win ? Number(target) : Number(row.stop);
          const r = long ? (exit - Number(row.entry)) / Math.abs(Number(row.entry) - Number(row.stop))
            : (Number(row.entry) - exit) / Math.abs(Number(row.entry) - Number(row.stop));
          const { error } = await client.from(table).update({
            status: win ? 'WIN' : 'LOSS',
            exit_price: exit,
            exit_time: new Date(candle.time).toISOString(),
            realized_r: Number.isFinite(r) ? r : null,
          }).eq('id', row.id).eq('status', 'OPEN');
          if (error) throw new Error(error.message);
          settled += 1;
          break;
        }
      }
      return settled;
    },
  };
}

export function metrics(rows) {
  const decided = (rows || [])
    .filter(r => r.status === 'WIN' || r.status === 'LOSS')
    .slice()
    .sort((a, b) => {
      const ta = a.signal_time ? new Date(a.signal_time).getTime() : 0;
      const tb = b.signal_time ? new Date(b.signal_time).getTime() : 0;
      return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
    });
  const wins = decided.filter(r => r.status === 'WIN');
  const totalR = decided.reduce((sum, r) => sum + Number(r.realized_r || 0), 0);
  const grossWin = wins.reduce((sum, r) => sum + Math.max(0, Number(r.realized_r || 0)), 0);
  const grossLoss = Math.abs(decided.filter(r => r.status !== 'WIN').reduce((sum, r) => sum + Math.min(0, Number(r.realized_r || 0)), 0));
  let running = 0, peak = 0, maxDrawdown = 0;
  for (const r of decided) {
    running += Number(r.realized_r || 0);
    peak = Math.max(peak, running);
    maxDrawdown = Math.max(maxDrawdown, peak - running);
  }
  return {
    decided: decided.length,
    wins: wins.length,
    losses: decided.length - wins.length,
    winRate: decided.length ? (wins.length / decided.length) * 100 : null,
    averageR: decided.length ? totalR / decided.length : null,
    profitFactor: grossLoss ? grossWin / grossLoss : (grossWin > 0 ? null : null),
    maxDrawdownR: maxDrawdown,
    totalR,
  };
}

/* ------------------------------------------------------------------ run */

export async function runScan({
  client,
  fetchImpl = (...args) => fetch(...args),
  symbols,
  options = {},
  notifier,
  deliveryStore,
  ledger,
  notify = true,
  dryRun = false,
} = {}) {
  const opts = { ...DEFAULTS, ...options };
  const scan = await scanSymbols(symbols, opts, fetchImpl);
  const report = { scanned: scan.scanned, failed: scan.failed, signals: scan.signals.length, alerted: 0, settled: 0, delivery: {} };

  if (ledger && !dryRun) {
    for (const result of scan.results) {
      const closedCandles = result.closed && result.closed.length ? result.closed : [];
      if (result.error || !closedCandles.length) continue;
      try { report.settled += await ledger.settle(result.symbol, closedCandles); } catch { /* ledger is best effort */ }
    }
    try { await ledger.upsertOpen(scan.signals); } catch { /* same */ }
  }

  if (!notify || !notifier || !scan.signals.length) {
    if (!scan.signals.length) report.skipped = 'no fresh setups';
    return report;
  }

  const signalIds = scan.signals.map(s => s.id);
  const readyChannels = Object.entries(notifier.channels || {})
    .filter(([, cfg]) => cfg && cfg.ready)
    .map(([name]) => name);

  if (!readyChannels.length) {
    const sent = deliveryStore ? await deliveryStore.alreadySent(signalIds).catch(() => new Set()) : new Set();
    const fresh = selectNewSignals(scan.signals, sent, opts.userFilters || {});
    if (!fresh.length) {
      report.skipped = 'every setup was already delivered';
      return report;
    }
    const text = formatDigest(fresh, { title: `BluePeak · ${fresh.length} new setup${fresh.length === 1 ? '' : 's'}` });
    if (!text) return report;
    if (dryRun) {
      report.preview = text;
      return report;
    }
    report.delivery = await notifier.deliver(text);
    return report;
  }

  const channelBatches = new Map();
  const previewSignals = [];
  const previewSeen = new Set();
  for (const channel of readyChannels) {
    const sent = deliveryStore ? await deliveryStore.alreadySent(signalIds, channel).catch(() => new Set()) : new Set();
    const fresh = selectNewSignals(scan.signals, sent, opts.userFilters || {});
    if (!fresh.length) continue;
    for (const signal of fresh) {
      if (!previewSeen.has(signal.id)) {
        previewSeen.add(signal.id);
        previewSignals.push(signal);
      }
    }
    const batchKey = fresh.map(s => s.id).join('\0');
    if (!channelBatches.has(batchKey)) channelBatches.set(batchKey, { channels: [], fresh });
    channelBatches.get(batchKey).channels.push(channel);
  }

  if (!channelBatches.size) {
    report.skipped = 'every setup was already delivered';
    return report;
  }

  if (dryRun) {
    const previewText = formatDigest(previewSignals, { title: `BluePeak · ${previewSignals.length} new setup${previewSignals.length === 1 ? '' : 's'}` });
    if (previewText) report.preview = previewText;
    return report;
  }

  const alertedIds = new Set();
  for (const { channels, fresh } of channelBatches.values()) {
    const text = formatDigest(fresh, { title: `BluePeak · ${fresh.length} new setup${fresh.length === 1 ? '' : 's'}` });
    if (!text) continue;
    const results = await notifier.deliver(text, channels);
    for (const [channel, outcome] of Object.entries(results)) {
      report.delivery[channel] = outcome;
      if (!outcome.ok) continue;
      for (const signal of fresh) {
        if (deliveryStore) await deliveryStore.record(signal.id, channel, 'sent').catch(() => {});
        alertedIds.add(signal.id);
      }
    }
  }
  report.alerted = alertedIds.size;
  return report;
}

export { DEFAULTS, createNotifier, createDeliveryStore, formatDigest, selectNewSignals };
