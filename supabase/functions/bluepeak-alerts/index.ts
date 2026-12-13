/* BluePeak Terminal — server-side scan & alerts.
 *
 * Two ways in:
 *   • POST with `Authorization: Bearer <cron secret>` — used by the Supabase cron job
 *     and by anyone who wants the scan to keep running with the terminal closed.
 *   • POST/GET with a signed-in user's JWT — "scan now" from the Alerts dialog, and
 *     reading back the ledger metrics.
 *
 * Everything is read-only market research. No order is ever placed.
 */
import { createClient } from 'npm:@supabase/supabase-js@2.49.1';
import { runScan, createSignalLedger, metrics } from './scan.js';
import { createNotifier, createDeliveryStore, formatJournalDigest } from './notify.js';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CRON_SECRET = Deno.env.get('BLUEPEAK_CRON_SECRET') || '';
const TELEGRAM_TOKEN = Deno.env.get('BLUEPEAK_TELEGRAM_TOKEN') || '';
const TELEGRAM_CHAT = Deno.env.get('BLUEPEAK_TELEGRAM_CHAT_ID') || '';
const DISCORD_HOOK = Deno.env.get('BLUEPEAK_DISCORD_WEBHOOK') || '';

const db = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'content-type': 'application/json',
};
const out = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
const bad = (message: string, status = 400) => out({ error: message }, status);

/* Constant-time-ish compare so a wrong secret cannot be brute-forced by timing. */
function sameSecret(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function claims(token: string) {
  try {
    return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return {};
  }
}

async function signedInUser(request: Request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token || sameSecret(token, CRON_SECRET)) return null;
  const client = createClient(URL_, ANON, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return null;
  return { user: data.user, claims: claims(token) };
}

/* A user may only trigger a scan if their profile is approved and their session is active. */
async function authorizedMember(userId: string, sessionId?: string) {
  if (!sessionId) return null;
  const [{ data: profile }, { data: session }] = await Promise.all([
    db.from('bp_profiles').select('role,access_status,revoked_at').eq('user_id', userId).maybeSingle(),
    db.from('bp_active_sessions').select('id,revoked_at').eq('user_id', userId).eq('auth_session_id', sessionId).maybeSingle(),
  ]);
  if (!profile || profile.access_status !== 'approved' || profile.revoked_at) return null;
  if (!session || session.revoked_at) return null;
  return profile;
}

function notifier() {
  return createNotifier({
    telegramToken: TELEGRAM_TOKEN,
    telegramChatId: TELEGRAM_CHAT,
    discordWebhook: DISCORD_HOOK,
  });
}

function parseSymbols(input: unknown): string[] | undefined {
  if (Array.isArray(input)) {
    const list = input.map(s => String(s).toUpperCase()).filter(s => /^[A-Z0-9]{5,20}$/.test(s));
    return list.length ? list.slice(0, 60) : undefined;
  }
  if (typeof input === 'string') {
    const list = input.split(',').map(s => s.trim().toUpperCase()).filter(s => /^[A-Z0-9]{5,20}$/.test(s));
    return list.length ? list.slice(0, 60) : undefined;
  }
  return undefined;
}

async function readConfig() {
  const { data } = await db.from('bp_alert_settings').select('*').eq('id', true).maybeSingle();
  return data || null;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const url = new URL(request.url);
  const isCron = sameSecret((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), CRON_SECRET) && Boolean(CRON_SECRET);

  let body: any = {};
  if (request.method === 'POST') {
    try { body = await request.json(); } catch { body = {}; }
  }
  const action = String(body.action || url.searchParams.get('action') || (isCron ? 'cron' : 'scan'));

  const dryRun = body.dry_run === true;
  const authUser = isCron ? null : await signedInUser(request);
  if (!isCron) {
    if (!authUser) return bad('Sign in to run a scan.', 401);
    const profile = await authorizedMember(authUser.user.id, authUser.claims.session_id);
    if (!profile) return bad('Access pending approval or revoked.', 403);
    if (!['status', 'metrics', 'scan', 'scan-only', 'test-notify'].includes(action)) {
      return bad('Unknown alert action.', 400);
    }
    const needsAdmin = action === 'test-notify' || (action === 'scan' && !dryRun);
    if (needsAdmin && (profile.role !== 'admin' || authUser.claims?.aal !== 'aal2')) {
      return bad('Administrator MFA verification required.', 403);
    }
  }

  /* Health probe: which channels are wired, without leaking any secret. */
  if (action === 'status') {
    const instance = notifier() as any;
    return out({
      ok: true,
      channels: {
        telegram: instance.channels.telegram.ready,
        discord: instance.channels.discord.ready,
        cron: Boolean(CRON_SECRET),
      },
      scan: { interval: '1h', default_symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] },
    });
  }

  const config = await readConfig();
  const symbols = parseSymbols(body.symbols) || parseSymbols(config?.symbols) || undefined;
  const options = {
    interval: String(body.interval || config?.interval || '1h'),
    minQuoteVolume: Number(config?.min_quote_volume ?? 5_000_000),
    perSymbolLimit: Math.max(1, Math.min(20, Number(body.per_symbol_limit || config?.per_symbol_limit || 6))),
    userFilters: {
      minR: config?.min_rr == null ? null : Number(config.min_rr),
      side: config?.side || null,
      strategies: config?.strategies || null,
    },
  };

  if (action === 'metrics') {
    const { data } = await db.from('bp_signal_ledger').select('*').order('signal_time', { ascending: false }).limit(1000);
    return out({ ok: true, metrics: metrics(data || []), rows: (data || []).slice(0, 100) });
  }

  if (action === 'test-notify') {
    const instance = notifier() as any;
    const text = 'BluePeak · test alert. Your channel is wired correctly. Read-only research, not financial advice.';
    const delivery = await instance.deliver(text);
    const wired = Object.values(delivery).some((r: any) => r.ok);
    return out({ ok: wired, delivery }, wired ? 200 : 502);
  }

  const ledger = createSignalLedger(db);
  const deliveryStore = createDeliveryStore(db);
  const report = await runScan({
    client: db,
    symbols,
    options,
    notifier: notifier(),
    deliveryStore,
    ledger,
    notify: action !== 'scan-only',
    dryRun: dryRun || action === 'scan-only',
  });

  /* After the cron pass, append one performance line a day so the ledger is visible
   * even when nobody opens the terminal. */
  if (action === 'cron' && report.alerted > 0) {
    try {
      const { data } = await db.from('bp_signal_ledger').select('*').order('signal_time', { ascending: false }).limit(1000);
      const summary = formatJournalDigest(metrics(data || []));
      if (summary) await notifier().deliver(summary);
    } catch { /* the digest is optional */ }
  }

  return out({ ok: true, report });
});
