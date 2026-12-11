-- BluePeak Terminal — server-side scan & alert persistence.
-- Run this in Supabase (SQL editor or `supabase db push`) before deploying the
-- `bluepeak-alerts` function. Everything is additive; no existing table is altered.

create table if not exists public.bp_signal_ledger (
  id text primary key,
  symbol text not null,
  strategy text not null,
  side text not null check (side in ('LONG', 'SHORT')),
  timeframe text not null,
  entry numeric not null,
  stop numeric not null,
  take_profit1 numeric,
  take_profit2 numeric,
  signal_time timestamptz not null,
  status text not null default 'OPEN' check (status in ('OPEN', 'WIN', 'LOSS', 'EXPIRED')),
  exit_price numeric,
  exit_time timestamptz,
  realized_r numeric,
  payload jsonb,
  created_at timestamptz not null default now()
);
create index if not exists bp_signal_ledger_status_idx on public.bp_signal_ledger (status, signal_time desc);
create index if not exists bp_signal_ledger_symbol_idx on public.bp_signal_ledger (symbol, signal_time desc);

create table if not exists public.bp_alert_deliveries (
  signal_id text not null,
  channel text not null check (channel in ('telegram', 'discord', 'webpush')),
  status text not null default 'sent',
  detail text,
  sent_at timestamptz not null default now(),
  primary key (signal_id, channel)
);
create index if not exists bp_alert_deliveries_sent_idx on public.bp_alert_deliveries (sent_at desc);

-- One row, id = true. Holds the knobs the cron reads on each run.
create table if not exists public.bp_alert_settings (
  id boolean primary key default true,
  symbols text[] not null default '{BTCUSDT,ETHUSDT,SOLUSDT}',
  interval text not null default '1h',
  min_quote_volume numeric not null default 5000000,
  per_symbol_limit integer not null default 6,
  min_rr numeric,
  side text check (side in ('LONG', 'SHORT')),
  strategies text[],
  channels text[] not null default '{telegram,discord}',
  updated_at timestamptz not null default now()
);
insert into public.bp_alert_settings (id) values (true) on conflict (id) do nothing;

-- Lock the tables down: the edge function uses the service role, so no anon access.
alter table public.bp_signal_ledger enable row level security;
alter table public.bp_alert_deliveries enable row level security;
alter table public.bp_alert_settings enable row level security;

comment on table public.bp_signal_ledger is 'Forward-only signal journal written by the bluepeak-alerts edge function. Read-only research, not financial advice.';
comment on table public.bp_alert_deliveries is 'Per-signal delivery record so a retry never double-posts to Telegram or Discord.';
