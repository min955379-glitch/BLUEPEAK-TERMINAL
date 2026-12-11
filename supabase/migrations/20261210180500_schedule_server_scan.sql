-- BluePeak Terminal — schedule the server-side scan.
--
-- Requires the `pg_cron` and `pg_net` extensions (both enabled by default on Supabase).
-- Set the cron secret first, in the SQL editor:
--
--   select vault.create_secret('<random-long-string>', 'bluepeak_cron_secret');
--
-- then run this file. It calls the edge function every 15 minutes; the function itself
-- decides whether anything is new, so a duplicate call is harmless.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Expose the project URL once so the job body stays readable.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'bluepeak_project_url') then
    perform vault.create_secret('https://ivpzznjunvxdfnpzggxp.supabase.co', 'bluepeak_project_url');
  end if;
end $$;

/* Remove a previous version of the job so this file can be re-run. */
do $$
begin
  if exists (select 1 from cron.job where jobname = 'bluepeak-scan-15m') then
    perform cron.unschedule('bluepeak-scan-15m');
  end if;
end $$;

select cron.schedule(
  'bluepeak-scan-15m',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'bluepeak_project_url') || '/functions/v1/bluepeak-alerts',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'bluepeak_cron_secret')
    ),
    body := jsonb_build_object('action', 'cron'),
    timeout_milliseconds := 25000
  );
  $$
);

-- Inspect recent runs:
--   select * from cron.job_run_details where jobname = 'bluepeak-scan-15m' order by start_time desc limit 10;
