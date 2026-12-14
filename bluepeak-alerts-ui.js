/* BluePeak Terminal — server-side alerts panel.
 *
 * The browser tab cannot alert you when it is closed, so the scan lives in a Supabase
 * edge function on a cron. This module is the UI for that function: whether the
 * channels are wired, a "scan now" button, a delivery preview and the saved ledger.
 *
 * It never asks for a Telegram token or Discord webhook in the browser — those are
 * Supabase secrets, set once with the CLI. Keep it that way.
 */
(function (root) {
  'use strict';

  /* Auth is an HttpOnly cookie, so the browser cannot call Supabase directly. The Vercel
   * gateway (/api/alerts) holds the session, attaches the token and forwards the action. */
  const ENDPOINT = '/api/alerts';

  let status = null;
  let accessProfile = null;
  let serverMetrics = null;
  let serverRowsCount = 0;
  let busy = false;

  async function call(action, body = {}) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function getProfile() {
    return root.BluePeakAccessProfile || accessProfile || null;
  }

  function isAdminAal2() {
    const p = getProfile();
    const role = (p && p.role) || (status && status.role) || '';
    if (role !== 'admin') return false;
    if (p && p.aal2 === false) return false;
    if (status && status.aal2 === false) return false;
    const aal = (p && (p.aal || p.current_aal)) || (status && status.aal) || '';
    if (aal && aal !== 'aal2') return false;
    return true;
  }

  async function loadAccessProfile() {
    if (root.BluePeakAccessProfile) {
      accessProfile = root.BluePeakAccessProfile;
      return accessProfile;
    }
    try {
      const res = await fetch('/api/protected', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status' }),
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data && typeof data === 'object') {
        accessProfile = data;
        if (!root.BluePeakAccessProfile) root.BluePeakAccessProfile = data;
      }
      return accessProfile;
    } catch {
      return null;
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function channelRow(name, ready, detail) {
    const row = el('div', 'bp-alert-channel');
    const dot = el('i', `bp-health-dot ${ready ? 'ok' : 'warn'}`);
    dot.setAttribute('aria-hidden', 'true');
    row.appendChild(dot);
    const label = el('div', 'bp-alert-channel-main');
    label.appendChild(el('b', null, name));
    label.appendChild(el('small', 'bp-muted', ready ? 'Wired' : detail || 'Not configured'));
    row.appendChild(label);
    return row;
  }

  function render(host) {
    host.innerHTML = '';
    const admin = isAdminAal2();
    const card = el('section', 'bp-card bp-alert-card');
    const head = el('div', 'bp-alert-head');
    head.appendChild(el('h3', null, 'Server-side alerts'));
    const badge = el('span', 'bp-prov bp-prov-live');
    const anyChannel = !!(status && status.channels && (status.channels.telegram || status.channels.discord));
    badge.textContent = anyChannel ? 'READY' : (admin ? 'SETUP NEEDED' : 'PREVIEW READY');
    head.appendChild(badge);
    card.appendChild(head);

    card.appendChild(el('p', 'bp-muted bp-alert-copy',
      'The scan runs on a schedule in Supabase, so setups reach you even when this tab is closed.'));

    const channels = el('div', 'bp-alert-channels');
    const c = (status && status.channels) || {};
    channels.appendChild(channelRow('Telegram', !!c.telegram, admin ? 'Add BLUEPEAK_TELEGRAM_TOKEN and BLUEPEAK_TELEGRAM_CHAT_ID' : 'Managed by workspace admin (not configured)'));
    channels.appendChild(channelRow('Discord', !!c.discord, admin ? 'Add BLUEPEAK_DISCORD_WEBHOOK' : 'Managed by workspace admin (not configured)'));
    channels.appendChild(channelRow('Cron schedule', !!c.cron, admin ? 'Add BLUEPEAK_CRON_SECRET and a pg_cron job' : 'Managed by workspace admin (not configured)'));
    card.appendChild(channels);

    const actions = el('div', 'bp-alert-actions');
    if (admin) {
      const scanBtn = el('button', 'toolbtn bp-btn-primary', busy ? 'Scanning…' : 'Scan now');
      scanBtn.type = 'button';
      scanBtn.disabled = busy;
      scanBtn.addEventListener('click', () => run(host, 'scan', {}));
      actions.appendChild(scanBtn);
    }

    const previewBtn = el('button', admin ? 'toolbtn' : 'toolbtn bp-btn-primary', busy && !admin ? 'Previewing…' : 'Preview digest');
    previewBtn.type = 'button';
    previewBtn.disabled = busy;
    previewBtn.title = 'Generate a read-only digest preview without sending messages';
    previewBtn.addEventListener('click', () => run(host, 'scan', { dry_run: true }));
    actions.appendChild(previewBtn);

    if (admin) {
      const testBtn = el('button', 'toolbtn', 'Send test');
      testBtn.type = 'button';
      testBtn.disabled = busy || !((c.telegram) || (c.discord));
      testBtn.addEventListener('click', () => run(host, 'test-notify', {}));
      actions.appendChild(testBtn);
    }
    card.appendChild(actions);

    const output = el('div', 'bp-alert-output');
    output.id = 'bp-alert-output';
    output.setAttribute('role', 'status');
    output.setAttribute('aria-live', 'polite');
    card.appendChild(output);
    renderLedgerSummary(card);
    host.appendChild(card);

    if (admin) {
      renderSetup(card);
    } else {
      card.appendChild(el('p', 'bp-muted bp-alert-disclaimer',
        'Nothing is ever bought or sold. Server-side alert delivery is managed by your workspace admin; you can preview the latest setup digest anytime.'));
    }
  }

  function applyServerMetrics(payload) {
    if (!payload || !payload.metrics || typeof payload.metrics !== 'object') return false;
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const raw = payload.metrics;
    const decided = Number(raw.decided) || 0;
    const open = raw.open != null && Number.isFinite(Number(raw.open))
      ? Number(raw.open)
      : rows.filter(r => r && r.status === 'OPEN').length;
    const expired = raw.expired != null && Number.isFinite(Number(raw.expired))
      ? Number(raw.expired)
      : rows.filter(r => r && r.status === 'EXPIRED').length;
    const total = raw.total != null && Number.isFinite(Number(raw.total))
      ? Number(raw.total)
      : Math.max(rows.length, decided + open + expired);
    serverMetrics = { ...raw, decided, open, expired, total };
    serverRowsCount = rows.length;
    return true;
  }

  function renderLedgerSummary(card) {
    if (!serverMetrics || typeof serverMetrics !== 'object') return;
    const total = Number(serverMetrics.total) || 0;
    const decided = Number(serverMetrics.decided) || 0;
    const open = Number(serverMetrics.open) || 0;
    if (!decided && !open && !total && !serverRowsCount) return;

    const box = el('div', 'bp-alert-ledger');
    const head = el('div', 'bp-alert-ledger-head');
    head.appendChild(el('b', null, 'Server ledger'));
    head.appendChild(el('small', 'bp-muted', `${decided} decided · ${open} open · ${total || serverRowsCount} recorded`));
    box.appendChild(head);

    const fmtR = v => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}R`);
    const winRate = serverMetrics.winRate != null && Number.isFinite(Number(serverMetrics.winRate)) ? `${Number(serverMetrics.winRate).toFixed(1)}%` : '—';
    const pf = serverMetrics.profitFactor == null ? '—' : (serverMetrics.profitFactor === Infinity ? '∞' : Number(serverMetrics.profitFactor).toFixed(2));
    const stats = el('div', 'bp-alert-ledger-stats');
    for (const [label, value] of [
      ['Win rate', winRate],
      ['Avg R', fmtR(serverMetrics.averageR)],
      ['Total R', fmtR(serverMetrics.totalR)],
      ['Profit factor', pf],
    ]) {
      const cell = el('div', 'bp-alert-ledger-stat');
      cell.appendChild(el('small', 'bp-muted', label));
      cell.appendChild(el('b', null, value));
      stats.appendChild(cell);
    }
    box.appendChild(stats);
    card.appendChild(box);
  }

  function renderSetup(card) {
    const details = el('details', 'bp-alert-setup');
    const summary = el('summary', null, 'Where to paste the keys');
    details.appendChild(summary);
    const list = el('ol', 'bp-alert-steps');
    const steps = [
      ['Telegram', 'Message @BotFather → /newbot → copy the token. Then message your new bot once and open https://api.telegram.org/bot<TOKEN>/getUpdates to copy the chat id.'],
      ['Discord', 'Server settings → Integrations → Webhooks → New webhook → Copy webhook URL.'],
      ['Supabase secrets', 'Run: npx supabase secrets set BLUEPEAK_TELEGRAM_TOKEN=… BLUEPEAK_TELEGRAM_CHAT_ID=… BLUEPEAK_DISCORD_WEBHOOK=… BLUEPEAK_CRON_SECRET=<random-string>'],
      ['Schedule', 'Run the SQL in supabase/migrations/20261210180500_schedule_server_scan.sql, which calls the function every 15 minutes with the cron secret.'],
    ];
    for (const [title, body] of steps) {
      const li = el('li');
      li.appendChild(el('b', null, title));
      li.appendChild(document.createTextNode(` ${body}`));
      list.appendChild(li);
    }
    details.appendChild(list);
    details.appendChild(el('p', 'bp-muted bp-alert-disclaimer',
      'Nothing is ever bought or sold. Alerts are research notifications only, not financial advice.'));
    card.appendChild(details);
  }

  async function run(host, action, body) {
    busy = true;
    render(host);
    const out = host.querySelector('#bp-alert-output');
    try {
      if (!status) status = await call('status');
      const data = await call(action, body);
      if (action === 'test-notify') {
        const ok = Object.entries(data.delivery || {}).filter(([, v]) => v?.ok).map(([k]) => k);
        out.appendChild(el('p', ok.length ? 'bp-alert-ok' : 'bp-alert-err',
          ok.length ? `Test delivered to ${ok.join(' and ')}.` : 'No channel accepted the test; check the secrets.'));
      } else if (data.report && data.report.preview) {
        const pre = el('pre', 'bp-alert-preview');
        pre.textContent = data.report.preview;
        out.appendChild(el('p', 'bp-alert-ok', 'Preview only — nothing was sent.'));
        out.appendChild(pre);
      } else if (data.report) {
        const r = data.report;
        const parts = [];
        if (r.scanned) parts.push(`${r.scanned} symbol${r.scanned === 1 ? '' : 's'} scanned`);
        if (r.signals) parts.push(`${r.signals} setup${r.signals === 1 ? '' : 's'} found`);
        if (r.alerted) parts.push(`${r.alerted} message${r.alerted === 1 ? '' : 's'} sent`);
        if (r.settled) parts.push(`${r.settled} settled`);
        if (r.skipped) parts.push(r.skipped);
        out.appendChild(el('p', 'bp-alert-ok', parts.join(' · ') || 'Scan finished.'));
      } else {
        out.appendChild(el('p', 'bp-alert-ok', 'Done.'));
      }
      const [fresh, metricsRes] = await Promise.all([
        call('status'),
        (action === 'scan' || action === 'scan-only') ? call('metrics').catch(() => null) : Promise.resolve(null),
      ]);
      status = fresh;
      applyServerMetrics(metricsRes);
    } catch (error) {
      out.appendChild(el('p', 'bp-alert-err', String(error && error.message || error)));
    } finally {
      busy = false;
      /* Re-render the controls but keep the output node the caller is looking at. */
      renderPreservingOutput(host);
    }
  }

  function renderPreservingOutput(host) {
    const out = host.querySelector('#bp-alert-output');
    const previous = out ? out.innerHTML : '';
    render(host);
    if (previous) {
      const next = host.querySelector('#bp-alert-output');
      if (next) next.innerHTML = previous;
    }
  }

  function mount(hostSelector = '#bp-alert-host') {
    const host = document.querySelector(hostSelector);
    if (!host) return;
    if (host.dataset.bpAlertsMounted === '1' && host.querySelector('.bp-alert-card')) return;
    host.dataset.bpAlertsMounted = '1';
    if (!host.dataset.bpProfileBound) {
      host.dataset.bpProfileBound = '1';
      window.addEventListener('bp:access-profile', () => {
        if (!busy && host.isConnected) renderPreservingOutput(host);
      });
    }
    render(host);
    Promise.all([
      call('status').then(s => { status = s; }).catch(() => null),
      call('metrics').then(m => {
        applyServerMetrics(m);
      }).catch(() => null),
      loadAccessProfile(),
    ]).then(() => {
      if (!busy && host.isConnected) renderPreservingOutput(host);
    });
  }

  root.BPServerAlerts = { mount, call, get status() { return status; }, get metrics() { return serverMetrics; } };

  /* Only mount when the workspace view is on screen; the board is the natural home for
   * the "keeps running when you close the tab" controls. */
  function boot() {
    const view = document.getElementById('view-workspace');
    if (!view) return;
    const start = () => { if (view.classList.contains('is-active')) mount(); };
    new MutationObserver(start).observe(view, { attributes: true, attributeFilter: ['class'] });
    start();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
