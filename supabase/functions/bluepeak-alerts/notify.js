/* BluePeak Terminal — server-side alert delivery.
 *
 * The client cannot alert while the tab is closed, so the scan runs in a Supabase
 * cron and pushes here. Telegram and Discord are HTTP POSTs with a webhook/bot token
 * held in Supabase secrets; no third-party SDK is needed.
 *
 * Sending is deliberately dumb and idempotent: the caller passes the rows to send and
 * the delivery layer records which ones succeeded, so a retry never double-posts.
 */

export const CHANNELS = ['telegram', 'discord', 'webpush'];

/* Telegram's Bot API caps a message at 4096 characters; leave headroom for the footer. */
const TELEGRAM_LIMIT = 3800;
const DISCORD_LIMIT = 1900;

export function money(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const d = abs >= 1000 ? 2 : abs >= 1 ? digits : 6;
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function pct(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%` : '—';
}

function arrow(side) {
  return side === 'LONG' ? '▲' : '▼';
}

/* One signal rendered as plain text. Telegram and Discord both accept this; Telegram
 * only needs Markdown escaping, which we avoid entirely by sending no markup. */
export function formatSignal(signal, options = {}) {
  const s = symbolLabel(signal, options);
  const lines = [
    `${arrow(signal.side)} ${s} · ${signal.side} · ${String(signal.timeframe || '').toUpperCase()}`,
    `${signal.name || signal.strategy}`,
    `Entry ${money(signal.entry)} · Stop ${money(signal.stop)}`,
  ];
  if (signal.takeProfit1 != null) lines.push(`TP1 ${money(signal.takeProfit1)}${signal.takeProfit2 != null ? ` · TP2 ${money(signal.takeProfit2)}` : ''}`);
  if (signal.rr1 != null) lines.push(`R:R ${Number(signal.rr1).toFixed(1)}${signal.rr2 != null ? ` / ${Number(signal.rr2).toFixed(1)}` : ''}`);
  if (Array.isArray(signal.confirmations) && signal.confirmations.length) {
    lines.push('', ...signal.confirmations.slice(0, 4).map(c => `· ${c}`));
  }
  lines.push('', 'Read-only research. Not financial advice.');
  return lines.join('\n');
}

function symbolLabel(signal, options) {
  if (options.assetName) return `${options.assetName} (${signal.symbol})`;
  return signal.symbol || 'Market';
}

/* Batch several signals into one message so a 40-setup scan is one notification,
 * not forty. Long lists are truncated with a count of what was left out. */
export function formatDigest(signals, options = {}) {
  const list = (signals || []).filter(Boolean);
  if (!list.length) return null;
  const header = options.title || `BluePeak · ${list.length} new setup${list.length === 1 ? '' : 's'}`;
  const parts = [header, ''];
  const limit = options.limit || TELEGRAM_LIMIT;
  /* Reserve room for the "…and N more" line and the disclaimer, so they survive. */
  const footerReserve = 120;
  let used = header.length + 2;
  let shown = 0;
  for (const signal of list) {
    const line = `${arrow(signal.side)} ${signal.symbol || '—'} ${String(signal.timeframe || '').toUpperCase()} · ${signal.side} · ${signal.name || signal.strategy} · entry ${money(signal.entry)} · stop ${money(signal.stop)}`;
    if (used + line.length + 1 > limit - footerReserve) break;
    parts.push(line);
    used += line.length + 1;
    shown += 1;
  }
  if (shown < list.length) parts.push(`…and ${list.length - shown} more in the terminal.`);
  parts.push('', 'Read-only research. Not financial advice.');
  let text = parts.join('\n');
  if (text.length > limit) text = `${text.slice(0, limit - 40)}\n…truncated. Not financial advice.`;
  return text;
}

export function formatJournalDigest(metrics, options = {}) {
  if (!metrics) return null;
  const lines = [options.title || 'BluePeak · signal performance', ''];
  if (metrics.decided != null) lines.push(`Settled ${metrics.decided} · win rate ${metrics.winRate == null ? '—' : `${Number(metrics.winRate).toFixed(1)}%`}`);
  if (metrics.averageR != null) lines.push(`Average R ${Number(metrics.averageR).toFixed(2)} · profit factor ${metrics.profitFactor == null ? '—' : Number(metrics.profitFactor).toFixed(2)}`);
  if (metrics.maxDrawdownR != null) lines.push(`Max drawdown ${Number(metrics.maxDrawdownR).toFixed(2)}R`);
  if (metrics.totalR != null) lines.push(`Net ${Number(metrics.totalR).toFixed(2)}R`);
  lines.push('', 'Forward-tested, no hindsight. Not financial advice.');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ transport */

async function postJson(url, body, fetchImpl, extraHeaders = {}) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 200); } catch { /* ignore */ }
    throw new Error(`HTTP ${res.status}${detail ? ` ${detail}` : ''}`);
  }
  return true;
}

export function createNotifier({ fetchImpl, telegramToken, telegramChatId, discordWebhook } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));

  const channels = {
    telegram: { ready: Boolean(telegramToken && telegramChatId) },
    discord: { ready: Boolean(discordWebhook) },
  };

  async function sendTelegram(text) {
    const url = `https://api.telegram.org/bot${telegramToken}/sendMessage`;
    return postJson(url, {
      chat_id: telegramChatId,
      text: text.slice(0, 4000),
      disable_web_page_preview: true,
    }, doFetch);
  }

  async function sendDiscord(text) {
    return postJson(discordWebhook, {
      content: text.slice(0, DISCORD_LIMIT),
      allowed_mentions: { parse: [] },
    }, doFetch);
  }

  /* Send to every configured channel. Returns a per-channel result so the caller can
   * record partial success instead of retrying a delivery that already went out. */
  async function deliver(text, wanted = CHANNELS) {
    const results = {};
    const targets = wanted.filter(name => channels[name] && channels[name].ready);
    await Promise.all(targets.map(async name => {
      try {
        if (name === 'telegram') await sendTelegram(text);
        else if (name === 'discord') await sendDiscord(text);
        results[name] = { ok: true };
      } catch (error) {
        results[name] = { ok: false, error: String(error && error.message || error).slice(0, 200) };
      }
    }));
    return results;
  }

  return { deliver, channels };
}

/* ------------------------------------------------------------------ state store */

/* Delivery state is a tiny table, kept abstract so the Supabase function can pass its
 * own client and the tests can pass a fake. */
export function createDeliveryStore(client, table = 'bp_alert_deliveries') {
  return {
    async alreadySent(signalIds, channel) {
      if (!signalIds || !signalIds.length) return new Set();
      let query = client.from(table).select('signal_id').in('signal_id', signalIds);
      if (channel) query = query.eq('channel', channel);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return new Set((data || []).map(row => row.signal_id));
    },
    async record(signalId, channel, status, detail = null) {
      const { error } = await client.from(table).upsert({
        signal_id: signalId,
        channel,
        status,
        detail,
        sent_at: new Date().toISOString(),
      }, { onConflict: 'signal_id,channel' });
      if (error) throw new Error(error.message);
      return true;
    },
  };
}

/* Filter a fresh scan down to setups the user has not already been told about and that
 * pass the user's own thresholds. Keeping this pure makes it testable. */
export function selectNewSignals(signals, sentIds, options = {}) {
  const minR = Number.isFinite(options.minR) ? options.minR : null;
  const side = options.side || null;
  const strategies = options.strategies && options.strategies.length ? new Set(options.strategies) : null;
  const seen = sentIds instanceof Set ? sentIds : new Set(sentIds || []);
  return (signals || []).filter(signal => {
    if (!signal || !signal.id) return false;
    if (seen.has(signal.id)) return false;
    if (side && signal.side !== side) return false;
    if (strategies && !strategies.has(signal.strategy)) return false;
    if (minR != null && !(Number(signal.rr1) >= minR)) return false;
    return true;
  });
}

export function signalId(signal, symbol) {
  return [symbol || signal.symbol, signal.strategy, signal.timeframe, signal.time].join('|');
}
