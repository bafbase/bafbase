const API = '/api/v1';

const state = {
  ready: false,
  hasAdmin: true,
  admin: null,
  setupToken: '',
  token: localStorage.getItem('bb_admin_token') || '',
  collections: [],
  view: 'collection', // collection | realtime | logs | sessions | apikeys | webhooks | backups | settings
  selectedCol: '',
  records: { items: [], page: 1, per_page: 30, total_items: 0, total_pages: 0 },
  filter: '',
  sort: '-created_at',
  logs: [],
  sessions: [],
  apiKeys: [],
  webhooks: [],
  backups: [],
  settings: null,
  relationOptions: {}, // targetCol -> [{id, label}]
  ws: null,
  wsStatus: 'disconnected',
  wsEvents: [],
  modal: null,
};

function toast(msg, kind = 'ok') {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(path, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(API + path, Object.assign({}, opts, { headers, credentials: 'same-origin' }));
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data?.error?.message || ('HTTP ' + res.status);
    const err = new Error(msg);
    err.status = res.status;
    err.fields = data?.error?.fields;
    throw err;
  }
  return data;
}

async function boot() {
  const qs = new URLSearchParams(location.search);
  const urlToken = qs.get('setup_token');
  if (urlToken) {
    state.setupToken = urlToken.trim();
    qs.delete('setup_token');
    const nextUrl = location.pathname + (qs.toString() ? '?' + qs.toString() : '') + location.hash;
    history.replaceState({}, '', nextUrl);
  }
  try {
    const st = await api('/admin/status');
    state.hasAdmin = !!st.has_admin;
    if (state.hasAdmin) {
      try {
        const me = await api('/auth/me');
        if (me && me.is_admin) {
          state.admin = me.admin;
          await loadCollections();
        }
      } catch {
        state.token = '';
        localStorage.removeItem('bb_admin_token');
      }
    }
  } catch (e) {
    toast('Failed to reach BafBase API: ' + e.message, 'err');
  }
  state.ready = true;
  render();
}

async function loadCollections() {
  state.collections = (await api('/admin/collections')) || [];
  if (!state.selectedCol && state.collections.length > 0) {
    state.selectedCol = state.collections[0].name;
  }
  if (state.selectedCol && !state.collections.find(c => c.name === state.selectedCol)) {
    state.selectedCol = state.collections[0]?.name || '';
  }
  if (state.view === 'collection' && state.selectedCol) {
    await loadRecords();
  }
}

async function loadRecords(page = 1) {
  if (!state.selectedCol) return;
  const qs = new URLSearchParams({ page: String(page), per_page: '30' });
  if (state.filter.trim()) qs.set('filter', state.filter.trim());
  if (state.sort.trim()) qs.set('sort', state.sort.trim());
  state.records = await api('/c/' + encodeURIComponent(state.selectedCol) + '?' + qs.toString());
}

async function preloadRelationOptions(col) {
  const targets = new Set();
  for (const f of (col.fields || [])) {
    if (f.type === 'relation' && f.target) targets.add(f.target);
  }
  for (const target of targets) {
    try {
      const res = await api('/c/' + encodeURIComponent(target) + '?per_page=200');
      state.relationOptions[target] = (res.items || []).map(r => {
        const label = r.name || r.title || r.email || r.label || r.display_name || r.slug || '';
        return { id: r.id, label: label ? `${label} (${r.id.slice(0, 8)})` : r.id };
      });
    } catch {
      state.relationOptions[target] = [];
    }
  }
}

async function loadLogs() { state.logs = (await api('/admin/logs?limit=100')) || []; }
async function loadSessions() { state.sessions = (await api('/admin/sessions')) || []; }
async function loadApiKeys() { state.apiKeys = (await api('/admin/api-keys')) || []; }
async function loadWebhooks() { state.webhooks = (await api('/admin/webhooks')) || []; }
async function loadBackups() { state.backups = (await api('/admin/backups')) || []; }
async function loadSettings() { state.settings = await api('/admin/settings'); }

function currentCol() {
  return state.collections.find(c => c.name === state.selectedCol) || null;
}

function connectWs(collection = '*') {
  if (state.ws) { try { state.ws.close(); } catch {} }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(proto + '//' + location.host + API + '/ws');
  state.ws = ws;
  state.wsStatus = 'connecting';
  render();

  ws.onopen = () => {
    state.wsStatus = 'connected';
    if (state.token) ws.send(JSON.stringify({ type: 'auth', id: 'auth', token: state.token }));
    ws.send(JSON.stringify({ type: 'subscribe', id: 'live', collection }));
    render();
  };
  ws.onmessage = (ev) => {
    state.wsEvents.unshift({ ts: new Date().toLocaleTimeString(), raw: ev.data });
    if (state.wsEvents.length > 200) state.wsEvents.pop();
    if (state.view === 'realtime') render();
  };
  ws.onclose = () => {
    state.wsStatus = 'disconnected';
    if (state.view === 'realtime') render();
  };
}

function renderAuthScreen() {
  const isSetup = !state.hasAdmin;
  return `
    <div class="auth-wrap">
      <form class="auth-card" id="auth-form">
        <h1>BafBase</h1>
        <p>${isSetup ? 'Create your first administrator account.' : 'Sign in to the admin dashboard.'}</p>
        ${isSetup ? (
          state.setupToken
            ? `<div style="margin-bottom:14px;"><span class="badge ok">One-time setup token loaded from link</span></div>`
            : `<div class="form-row"><label>One-Time Setup Token (see server terminal)</label><input type="text" name="setup_token" required placeholder="Paste setup_token from startup logs" autofocus></div>`
        ) : ''}
        <div class="form-row">
          <label>Email</label>
          <input type="email" name="email" required placeholder="admin@example.com" ${!isSetup || state.setupToken ? 'autofocus' : ''}>
        </div>
        <div class="form-row">
          <label>Password (min 8 characters)</label>
          <input type="password" name="password" required minlength="8" placeholder="••••••••">
        </div>
        <button type="submit" class="btn primary" style="width:100%">
          ${isSetup ? 'Create Admin & Continue' : 'Sign In'}
        </button>
      </form>
    </div>
  `;
}

function renderSidebar() {
  const colItems = state.collections.map(c => `
    <button class="nav-item ${state.view === 'collection' && state.selectedCol === c.name ? 'active' : ''}" data-nav-col="${esc(c.name)}">
      <span>${esc(c.name)}</span>
      <span class="badge">${esc(c.kind)}</span>
    </button>
  `).join('');

  return `
    <aside class="sidebar">
      <div class="brand">
        <span>BafBase</span>
        <span class="badge ok">v1</span>
      </div>
      <div class="nav-section">
        <span>Collections</span>
        <div style="display:flex;gap:4px;">
          <button class="btn sm" id="btn-import-export" title="Export / Import Schema">JSON</button>
          <button class="btn sm primary" id="btn-new-col">+ New</button>
        </div>
      </div>
      <div class="nav-list">
        ${colItems || '<div style="padding:10px;color:var(--muted);font-size:12px;">No collections yet.</div>'}
        <div class="nav-section" style="margin-top:14px;"><span>System</span></div>
        <button class="nav-item ${state.view === 'realtime' ? 'active' : ''}" data-nav-view="realtime"><span>Realtime WS</span><span class="badge ${state.wsStatus === 'connected' ? 'ok' : ''}">${esc(state.wsStatus)}</span></button>
        <button class="nav-item ${state.view === 'logs' ? 'active' : ''}" data-nav-view="logs"><span>Request Logs</span></button>
        <button class="nav-item ${state.view === 'sessions' ? 'active' : ''}" data-nav-view="sessions"><span>Sessions</span></button>
        <button class="nav-item ${state.view === 'apikeys' ? 'active' : ''}" data-nav-view="apikeys"><span>API Keys</span></button>
        <button class="nav-item ${state.view === 'webhooks' ? 'active' : ''}" data-nav-view="webhooks"><span>Webhooks</span></button>
        <button class="nav-item ${state.view === 'backups' ? 'active' : ''}" data-nav-view="backups"><span>Backups</span></button>
        <button class="nav-item ${state.view === 'settings' ? 'active' : ''}" data-nav-view="settings"><span>Settings</span></button>
      </div>
      <div class="sidebar-footer">
        <span style="overflow:hidden;text-overflow:ellipsis;">${esc(state.admin?.email || '')}</span>
        <button class="btn sm" id="btn-logout">Logout</button>
      </div>
    </aside>
  `;
}

function formatCell(col, f, val, rec) {
  if (val === null || val === undefined) return '<span style="color:var(--muted)">null</span>';
  if (f && f.type === 'file') {
    const files = Array.isArray(val) ? val : (val ? [val] : []);
    if (files.length === 0) return '<span style="color:var(--muted)">-</span>';
    return files.map(fn => {
      const src = `${API}/files/${encodeURIComponent(col.name)}/${encodeURIComponent(rec.id)}/${encodeURIComponent(fn)}`;
      const isImg = /\.(png|jpe?g|gif|webp)$/i.test(fn);
      return isImg
        ? `<a href="${src}" target="_blank"><img class="thumb" src="${src}?thumb=64x64" alt="">${esc(fn)}</a>`
        : `<a href="${src}" target="_blank">${esc(fn)}</a>`;
    }).join(' ');
  }
  if (typeof val === 'boolean') return `<span class="badge ${val ? 'ok' : ''}">${val}</span>`;
  if (typeof val === 'object') return `<span class="mono">${esc(JSON.stringify(val))}</span>`;
  return esc(val);
}

function renderCollectionView() {
  const col = currentCol();
  if (!col) {
    return `
      <div class="topbar"><h2>Collections</h2></div>
      <div class="content"><div class="empty">Create your first collection using <b>+ New</b> in the sidebar.</div></div>
    `;
  }

  const cols = ['id'];
  if (col.kind === 'auth') cols.push('email', 'verified');
  for (const f of (col.fields || [])) {
    if (f.type !== 'password') cols.push(f.name);
  }
  cols.push('created_at');

  const fieldMap = {};
  for (const f of (col.fields || [])) fieldMap[f.name] = f;

  const rows = (state.records.items || []).map(rec => `
    <tr>
      ${cols.map(k => `<td class="${k === 'id' ? 'mono' : ''}">${formatCell(col, fieldMap[k], rec[k], rec)}</td>`).join('')}
      <td style="text-align:right">
        <button class="btn sm" data-edit-rec="${esc(rec.id)}">Edit</button>
        <button class="btn sm danger" data-del-rec="${esc(rec.id)}">Del</button>
      </td>
    </tr>
  `).join('');

  return `
    <div class="topbar">
      <h2>${esc(col.name)} <span class="badge">${esc(col.kind)}</span> <span class="badge">${state.records.total_items || 0} records</span></h2>
      <div style="display:flex;gap:8px;">
        <button class="btn" id="btn-edit-col">Schema & Rules</button>
        <button class="btn primary" id="btn-new-rec">+ New Record</button>
      </div>
    </div>
    <div class="content">
      <form class="toolbar" id="filter-form">
        <input type="text" id="filter-input" placeholder="Filter e.g. published = true && title ~ 'baf'" value="${esc(state.filter)}">
        <input type="text" id="sort-input" style="max-width:190px" placeholder="Sort e.g. -created_at" value="${esc(state.sort)}">
        <button type="submit" class="btn">Apply</button>
        <button type="button" class="btn" id="btn-refresh-rec">Refresh</button>
      </form>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>${cols.map(k => `<th>${esc(k)}</th>`).join('')}<th style="text-align:right">Actions</th></tr>
          </thead>
          <tbody>
            ${rows || `<tr><td colspan="${cols.length + 1}" class="empty">No records match.</td></tr>`}
          </tbody>
        </table>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;color:var(--muted);font-size:12px;">
        <span>Page ${state.records.page || 1} of ${Math.max(1, state.records.total_pages || 1)}</span>
        <div style="display:flex;gap:8px;">
          <button class="btn sm" id="btn-prev-page" ${(state.records.page || 1) <= 1 ? 'disabled' : ''}>Prev</button>
          <button class="btn sm" id="btn-next-page" ${(state.records.page || 1) >= (state.records.total_pages || 1) ? 'disabled' : ''}>Next</button>
        </div>
      </div>
    </div>
  `;
}

function renderRealtimeView() {
  const lines = state.wsEvents.map(e => `<div class="ws-line"><span style="color:var(--muted)">[${esc(e.ts)}]</span> ${esc(e.raw)}</div>`).join('');
  return `
    <div class="topbar">
      <h2>Realtime WebSockets <span class="badge ${state.wsStatus === 'connected' ? 'ok' : ''}">${esc(state.wsStatus)}</span></h2>
      <div style="display:flex;gap:8px;">
        <button class="btn primary" id="btn-ws-connect">Connect & Subscribe (*)</button>
        <button class="btn" id="btn-ws-clear">Clear</button>
      </div>
    </div>
    <div class="content">
      <div class="ws-log">${lines || '<span style="color:var(--muted)">Click Connect to stream live record create/update/delete events over /api/v1/ws.</span>'}</div>
    </div>
  `;
}

function renderLogsView() {
  const rows = state.logs.map(l => `
    <tr>
      <td class="mono">${esc(l.created_at)}</td>
      <td><span class="badge">${esc(l.method)}</span></td>
      <td class="mono">${esc(l.path)}</td>
      <td><span class="badge ${l.status >= 400 ? 'err' : 'ok'}">${l.status}</span></td>
      <td class="mono">${l.duration_ms} ms</td>
      <td class="mono">${esc(l.ip)}</td>
    </tr>
  `).join('');
  return `
    <div class="topbar">
      <h2>Request Logs (logs.emsql)</h2>
      <button class="btn" id="btn-refresh-logs">Refresh</button>
    </div>
    <div class="content">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>IP</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">No logs recorded yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderSessionsView() {
  const rows = state.sessions.map(s => `
    <tr>
      <td class="mono">${esc(s.collection)}</td>
      <td class="mono">${esc(s.record_id)}</td>
      <td class="mono">${esc(s.ip)}</td>
      <td>${esc(s.user_agent || '-')}</td>
      <td class="mono">${esc(s.expires_at)}</td>
      <td style="text-align:right"><button class="btn sm danger" data-del-session="${esc(s.id)}">Revoke</button></td>
    </tr>
  `).join('');
  return `
    <div class="topbar">
      <h2>Active Refresh Sessions</h2>
      <button class="btn" id="btn-refresh-sessions">Refresh</button>
    </div>
    <div class="content">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Collection</th><th>Record ID</th><th>IP</th><th>User Agent</th><th>Expires</th><th style="text-align:right">Actions</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">No active sessions.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderApiKeysView() {
  const rows = state.apiKeys.map(k => `
    <tr>
      <td>${esc(k.name)}</td>
      <td class="mono">${esc(k.prefix)}_...</td>
      <td class="mono">${esc(JSON.stringify(k.scopes))}</td>
      <td class="mono">${esc(k.created_at)}</td>
      <td style="text-align:right"><button class="btn sm danger" data-del-key="${esc(k.id)}">Revoke</button></td>
    </tr>
  `).join('');
  return `
    <div class="topbar">
      <h2>Scoped API Keys</h2>
      <button class="btn primary" id="btn-new-key">+ New API Key</button>
    </div>
    <div class="content">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Prefix</th><th>Scopes</th><th>Created</th><th style="text-align:right">Actions</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5" class="empty">No API keys created yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderWebhooksView() {
  const rows = state.webhooks.map(w => `
    <tr>
      <td>${esc(w.name)}</td>
      <td class="mono">${esc(w.collection)}</td>
      <td class="mono">${esc((w.events || []).join(', '))}</td>
      <td class="mono">${esc(w.url)}</td>
      <td><span class="badge ${w.enabled ? 'ok' : ''}">${w.enabled ? 'enabled' : 'disabled'}</span></td>
      <td style="text-align:right"><button class="btn sm danger" data-del-wh="${esc(w.id)}">Delete</button></td>
    </tr>
  `).join('');
  return `
    <div class="topbar">
      <h2>Outbound Webhooks</h2>
      <button class="btn primary" id="btn-new-wh">+ New Webhook</button>
    </div>
    <div class="content">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Collection</th><th>Events</th><th>URL</th><th>Status</th><th style="text-align:right">Actions</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">No webhooks configured.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderBackupsView() {
  const rows = state.backups.map(b => `
    <tr>
      <td class="mono">${esc(b.name)}</td>
      <td class="mono">${(b.size / 1024).toFixed(1)} KiB</td>
      <td class="mono">${esc(b.created_at)}</td>
      <td style="text-align:right">
        <a class="btn sm" href="${API}/admin/backups/${encodeURIComponent(b.name)}">Download</a>
        <button class="btn sm" data-restore-backup="${esc(b.name)}">Restore</button>
        <button class="btn sm danger" data-del-backup="${esc(b.name)}">Delete</button>
      </td>
    </tr>
  `).join('');
  return `
    <div class="topbar">
      <h2>Online Backups</h2>
      <button class="btn primary" id="btn-create-backup">+ Create Backup</button>
    </div>
    <div class="content">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Archive</th><th>Size</th><th>Created</th><th style="text-align:right">Actions</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="4" class="empty">No backups yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderSettingsView() {
  const s = state.settings || { app_name: 'BafBase', app_url: '', cors_origins: ['*'], log_retention_days: 7, mailer: { mode: 'none' }, oauth_providers: {} };
  const m = s.mailer || { mode: 'none' };
  const providers = ['github', 'google', 'discord', 'oidc'];

  const oauthCards = providers.map(p => {
    const cfg = (s.oauth_providers && s.oauth_providers[p]) || { name: p, display_name: p.toUpperCase(), enabled: false, client_id: '', client_secret: '' };
    const isOidc = p === 'oidc';
    return `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0">${esc(p.toUpperCase())}</h3>
          <label style="margin:0;display:flex;align-items:center;gap:6px;"><input type="checkbox" name="oauth_${p}_enabled" ${cfg.enabled ? 'checked' : ''}> Enabled</label>
        </div>
        <div class="grid-2 form-row">
          <div><label>Client ID</label><input type="text" name="oauth_${p}_client_id" value="${esc(cfg.client_id || '')}"></div>
          <div><label>Client Secret</label><input type="password" name="oauth_${p}_client_secret" value="${esc(cfg.client_secret || '')}"></div>
        </div>
        ${isOidc ? `
        <div class="grid-3 form-row">
          <div><label>Auth URL</label><input type="text" name="oauth_oidc_auth_url" value="${esc(cfg.auth_url || '')}" placeholder="https://idp/authorize"></div>
          <div><label>Token URL</label><input type="text" name="oauth_oidc_token_url" value="${esc(cfg.token_url || '')}" placeholder="https://idp/token"></div>
          <div><label>Userinfo URL</label><input type="text" name="oauth_oidc_userinfo_url" value="${esc(cfg.userinfo_url || '')}" placeholder="https://idp/userinfo"></div>
        </div>` : ''}
      </div>
    `;
  }).join('');

  return `
    <div class="topbar">
      <h2>Application Settings</h2>
      <button class="btn primary" form="settings-form" type="submit">Save Settings</button>
    </div>
    <div class="content">
      <form id="settings-form">
        <div class="card">
          <h3>General & CORS</h3>
          <div class="grid-2 form-row">
            <div><label>App Name</label><input type="text" name="app_name" value="${esc(s.app_name || '')}"></div>
            <div><label>App URL (used in verification & OAuth callbacks)</label><input type="text" name="app_url" value="${esc(s.app_url || '')}"></div>
          </div>
          <div class="grid-2 form-row">
            <div><label>CORS Allowed Origins (comma-separated, * for all)</label><input type="text" name="cors_origins" value="${esc((s.cors_origins || []).join(', '))}"></div>
            <div><label>Log Retention (days)</label><input type="number" name="log_retention_days" value="${s.log_retention_days || 7}"></div>
          </div>
        </div>

        <div class="card">
          <h3>Mailer (SMTP / HTTP)</h3>
          <div class="grid-2 form-row">
            <div><label>Mode</label>
              <select name="mailer_mode">
                <option value="none" ${m.mode === 'none' ? 'selected' : ''}>Disabled</option>
                <option value="smtp" ${m.mode === 'smtp' ? 'selected' : ''}>SMTP (std/net/smtp)</option>
                <option value="http" ${m.mode === 'http' ? 'selected' : ''}>HTTP API (Resend / Postmark / Webhook)</option>
              </select>
            </div>
            <div><label>Default From Email</label><input type="email" name="mailer_from" value="${esc(m.from || '')}" placeholder="no-reply@example.com"></div>
          </div>
          <div class="grid-2 form-row">
            <div><label>SMTP Address (host:port)</label><input type="text" name="smtp_address" value="${esc(m.smtp_address || '')}" placeholder="smtp.example.com:587"></div>
            <div><label>SMTP Security</label>
              <select name="smtp_security">
                <option value="starttls" ${m.smtp_security === 'starttls' ? 'selected' : ''}>STARTTLS (587)</option>
                <option value="implicit_tls" ${m.smtp_security === 'implicit_tls' ? 'selected' : ''}>Implicit TLS (465)</option>
                <option value="plaintext" ${m.smtp_security === 'plaintext' ? 'selected' : ''}>Plaintext (local dev)</option>
              </select>
            </div>
          </div>
          <div class="grid-2 form-row">
            <div><label>SMTP Username</label><input type="text" name="smtp_username" value="${esc(m.smtp_username || '')}"></div>
            <div><label>SMTP Password</label><input type="password" name="smtp_password" value="${esc(m.smtp_password || '')}"></div>
          </div>
          <div class="grid-2 form-row">
            <div><label>HTTP Endpoint</label><input type="text" name="http_endpoint" value="${esc(m.http_endpoint || '')}" placeholder="https://api.resend.com/emails"></div>
            <div><label>HTTP API Key</label><input type="password" name="http_api_key" value="${esc(m.http_api_key || '')}"></div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px;">
            <input type="email" id="test-email-to" placeholder="recipient@example.com" style="max-width:260px">
            <button type="button" class="btn" id="btn-test-email">Send Test Email</button>
          </div>
        </div>

        <h3 style="margin:18px 0 10px;">OAuth2 / OIDC Providers</h3>
        ${oauthCards}
      </form>
    </div>
  `;
}

function renderModal() {
  const m = state.modal;
  if (!m) return '';
  if (m.type === 'collection') {
    const col = m.col;
    const isEdit = !!m.isEdit;
    const types = ['text','email','url','int','float','bool','datetime','json','select','relation','file','password'];
    const fieldRows = (col.fields || []).map((f, idx) => `
      <div class="field-row">
        <div class="field-row-main">
          <input type="text" data-f-idx="${idx}" data-f-k="name" placeholder="field_name" value="${esc(f.name)}">
          <select data-f-idx="${idx}" data-f-k="type">
            ${types.map(t => `<option value="${t}" ${f.type === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
          <input type="text" data-f-idx="${idx}" data-f-k="extra" placeholder="${f.type === 'relation' ? 'target collection' : f.type === 'select' ? 'opt1,opt2' : f.type === 'file' ? 'image/*,application/pdf' : 'regex pattern'}" value="${esc(f.type === 'relation' ? (f.target || '') : f.type === 'select' ? (f.values || []).join(',') : f.type === 'file' ? (f.mime_types || []).join(',') : (f.pattern || ''))}">
          <label style="margin:0;display:flex;align-items:center;gap:4px;"><input type="checkbox" data-f-idx="${idx}" data-f-k="required" ${f.required ? 'checked' : ''}> req</label>
          <label style="margin:0;display:flex;align-items:center;gap:4px;"><input type="checkbox" data-f-idx="${idx}" data-f-k="unique" ${f.unique ? 'checked' : ''}> uniq</label>
          <label style="margin:0;display:flex;align-items:center;gap:4px;"><input type="checkbox" data-f-idx="${idx}" data-f-k="hidden" ${f.hidden ? 'checked' : ''}> hide</label>
          <button type="button" class="btn sm danger" data-f-remove="${idx}">×</button>
        </div>
        <div class="field-row-sub">
          ${(f.type === 'select' || f.type === 'relation' || f.type === 'file') ? `<div><label>max_select (>1 multi)</label><input type="number" data-f-idx="${idx}" data-f-k="max_select" value="${f.max_select || ''}" placeholder="1"></div>` : `<div><label>min</label><input type="number" step="any" data-f-idx="${idx}" data-f-k="min" value="${f.min ?? ''}"></div>`}
          ${f.type === 'relation' ? `<div><label>on_delete</label><select data-f-idx="${idx}" data-f-k="on_delete"><option value="restrict" ${(f.on_delete||'restrict')==='restrict'?'selected':''}>restrict</option><option value="cascade" ${f.on_delete==='cascade'?'selected':''}>cascade</option><option value="set_null" ${f.on_delete==='set_null'?'selected':''}>set_null</option></select></div>` : f.type === 'file' ? `<div><label>max_size (bytes)</label><input type="number" data-f-idx="${idx}" data-f-k="max_size" value="${f.max_size || ''}" placeholder="16777216"></div>` : `<div><label>max</label><input type="number" step="any" data-f-idx="${idx}" data-f-k="max" value="${f.max ?? ''}"></div>`}
        </div>
      </div>
    `).join('');

    const idxRows = (col.indexes || []).map((ix, i) => `
      <div class="grid-3" style="margin-bottom:6px;align-items:center;">
        <input type="text" data-ix-idx="${i}" data-ix-k="name" placeholder="idx_name" value="${esc(ix.name)}">
        <input type="text" data-ix-idx="${i}" data-ix-k="columns" placeholder="col1, col2" value="${esc((ix.columns || []).join(', '))}">
        <div style="display:flex;gap:8px;align-items:center;">
          <label style="margin:0;display:flex;align-items:center;gap:4px;"><input type="checkbox" data-ix-idx="${i}" data-ix-k="unique" ${ix.unique ? 'checked' : ''}> unique</label>
          <button type="button" class="btn sm danger" data-ix-remove="${i}">×</button>
        </div>
      </div>
    `).join('');

    const ruleInput = (key, label) => {
      const v = col.rules?.[key];
      return `<div><label>${label} (blank = public, "admin" = admin-only)</label><input type="text" data-rule="${key}" value="${v === null || v === undefined ? 'admin' : esc(v)}"></div>`;
    };

    return `
      <div class="modal-backdrop">
        <div class="modal" style="max-width:780px">
          <div class="modal-head">
            <h3>${isEdit ? 'Edit Collection: ' + esc(col.name) : 'New Collection'}</h3>
            <button class="btn sm" id="btn-close-modal">Close</button>
          </div>
          <div class="modal-body">
            <div class="grid-2 form-row">
              <div><label>Name</label><input type="text" id="col-name" value="${esc(col.name)}" ${isEdit ? 'disabled' : ''} placeholder="posts"></div>
              <div><label>Kind</label>
                <select id="col-kind" ${isEdit ? 'disabled' : ''}>
                  <option value="base" ${col.kind === 'base' ? 'selected' : ''}>base</option>
                  <option value="auth" ${col.kind === 'auth' ? 'selected' : ''}>auth</option>
                </select>
              </div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 8px;">
              <label style="margin:0">Fields</label>
              <button type="button" class="btn sm" id="btn-add-field">+ Add Field</button>
            </div>
            ${fieldRows || '<div style="color:var(--muted);font-size:12px;margin-bottom:12px;">No custom fields yet.</div>'}
            <div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 8px;">
              <label style="margin:0">Indexes</label>
              <button type="button" class="btn sm" id="btn-add-idx">+ Add Index</button>
            </div>
            ${idxRows || '<div style="color:var(--muted);font-size:12px;margin-bottom:12px;">No custom indexes.</div>'}
            <div style="margin-top:16px;">
              <label style="margin-bottom:8px;">Access Rules</label>
              <div class="grid-2" style="gap:10px;">
                ${ruleInput('list', 'List Rule')}
                ${ruleInput('view', 'View Rule')}
                ${ruleInput('create', 'Create Rule')}
                ${ruleInput('update', 'Update Rule')}
                ${ruleInput('delete', 'Delete Rule')}
              </div>
            </div>
          </div>
          <div class="modal-foot">
            ${isEdit ? '<button class="btn danger" id="btn-delete-col" style="margin-right:auto">Delete Collection</button>' : ''}
            <button class="btn" id="btn-close-modal-2">Cancel</button>
            <button class="btn primary" id="btn-save-col">Save Collection</button>
          </div>
        </div>
      </div>
    `;
  }

  if (m.type === 'import_export') {
    return `
      <div class="modal-backdrop">
        <div class="modal">
          <div class="modal-head"><h3>Export / Import Collections JSON</h3><button class="btn sm" id="btn-close-modal">Close</button></div>
          <div class="modal-body">
            <div class="form-row">
              <label>Collections Schema JSON (edit or paste JSON array to import new collections)</label>
              <textarea id="schema-json-text" style="min-height:280px">${esc(JSON.stringify(state.collections, null, 2))}</textarea>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-copy-schema">Copy JSON</button>
            <button class="btn" id="btn-close-modal-2">Close</button>
            <button class="btn primary" id="btn-import-schema">Import Collections</button>
          </div>
        </div>
      </div>
    `;
  }

  if (m.type === 'record') {
    const col = m.col;
    const rec = m.record || {};
    const isEdit = !!m.isEdit;
    const inputs = [];
    if (col.kind === 'auth') {
      inputs.push(`<div class="form-row"><label>email *</label><input type="email" name="email" value="${esc(rec.email || '')}"></div>`);
      inputs.push(`<div class="form-row"><label>password ${isEdit ? '(leave blank to keep)' : '*'}</label><input type="password" name="password" value=""></div>`);
      inputs.push(`<div class="form-row"><label><input type="checkbox" name="verified" ${rec.verified ? 'checked' : ''}> verified</label></div>`);
    }
    for (const f of (col.fields || [])) {
      const val = rec[f.name];
      const isMulti = (f.type === 'select' || f.type === 'relation' || f.type === 'file') && f.max_select > 1;
      if (f.type === 'bool') {
        inputs.push(`<div class="form-row"><label><input type="checkbox" name="${esc(f.name)}" ${val ? 'checked' : ''}> ${esc(f.name)}</label></div>`);
      } else if (f.type === 'file') {
        inputs.push(`<div class="form-row"><label>${esc(f.name)} (file${isMulti ? ', multi' : ''})</label><input type="file" name="${esc(f.name)}" ${isMulti ? 'multiple' : ''}></div>`);
      } else if (f.type === 'relation') {
        const opts = state.relationOptions[f.target] || [];
        if (isMulti) {
          const curSet = new Set(Array.isArray(val) ? val : []);
          const pills = opts.map(o => `<label class="check-pill"><input type="checkbox" data-multi-rel="${esc(f.name)}" value="${esc(o.id)}" ${curSet.has(o.id) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('');
          inputs.push(`<div class="form-row"><label>${esc(f.name)} → ${esc(f.target)} (multi)</label><div class="check-grid">${pills || '<span style="color:var(--muted)">No target records yet</span>'}</div></div>`);
        } else {
          const optHtml = opts.map(o => `<option value="${esc(o.id)}" ${val === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('');
          inputs.push(`<div class="form-row"><label>${esc(f.name)} → ${esc(f.target)}${f.required ? ' *' : ''}</label><select name="${esc(f.name)}"><option value="">-- none --</option>${optHtml}</select></div>`);
        }
      } else if (f.type === 'select' && isMulti) {
        const curSet = new Set(Array.isArray(val) ? val : []);
        const pills = (f.values || []).map(v => `<label class="check-pill"><input type="checkbox" data-multi-sel="${esc(f.name)}" value="${esc(v)}" ${curSet.has(v) ? 'checked' : ''}> ${esc(v)}</label>`).join('');
        inputs.push(`<div class="form-row"><label>${esc(f.name)} (multi-select)</label><div class="check-grid">${pills}</div></div>`);
      } else if (f.type === 'select') {
        inputs.push(`<div class="form-row"><label>${esc(f.name)}</label><select name="${esc(f.name)}"><option value="">--</option>${(f.values || []).map(v => `<option value="${esc(v)}" ${val === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>`);
      } else if (f.type === 'json') {
        inputs.push(`<div class="form-row"><label>${esc(f.name)} (json)</label><textarea name="${esc(f.name)}">${esc(val !== undefined ? JSON.stringify(val) : '')}</textarea></div>`);
      } else {
        const itype = f.type === 'int' || f.type === 'float' ? 'number' : f.type === 'password' ? 'password' : 'text';
        inputs.push(`<div class="form-row"><label>${esc(f.name)} (${esc(f.type)})${f.required ? ' *' : ''}</label><input type="${itype}" step="any" name="${esc(f.name)}" value="${esc(val ?? '')}"></div>`);
      }
    }
    return `
      <div class="modal-backdrop">
        <form class="modal" id="record-form">
          <div class="modal-head">
            <h3>${isEdit ? 'Edit Record ' + esc(rec.id) : 'New Record in ' + esc(col.name)}</h3>
            <button type="button" class="btn sm" id="btn-close-modal">Close</button>
          </div>
          <div class="modal-body">${inputs.join('') || '<div class="empty">No fields on this collection.</div>'}</div>
          <div class="modal-foot">
            <button type="button" class="btn" id="btn-close-modal-2">Cancel</button>
            <button type="submit" class="btn primary">Save</button>
          </div>
        </form>
      </div>
    `;
  }

  if (m.type === 'apikey') {
    return `
      <div class="modal-backdrop">
        <form class="modal" id="apikey-form">
          <div class="modal-head"><h3>Create Scoped API Key</h3><button type="button" class="btn sm" id="btn-close-modal">Close</button></div>
          <div class="modal-body">
            <div class="form-row"><label>Key Name</label><input type="text" name="name" required placeholder="ci-reader"></div>
            <div class="grid-2 form-row">
              <div><label>Collection (* for all)</label><input type="text" name="collection" value="*" required></div>
              <div><label>Actions (comma-separated)</label><input type="text" name="actions" value="list,view" required></div>
            </div>
            ${m.createdKey ? `<div class="card"><label>Copy your secret key now (shown once):</label><div class="mono" style="word-break:break-all;color:var(--success)">${esc(m.createdKey)}</div></div>` : ''}
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" id="btn-close-modal-2">Close</button>
            ${m.createdKey ? '' : '<button type="submit" class="btn primary">Generate Key</button>'}
          </div>
        </form>
      </div>
    `;
  }

  if (m.type === 'webhook') {
    return `
      <div class="modal-backdrop">
        <form class="modal" id="webhook-form">
          <div class="modal-head"><h3>New Outbound Webhook</h3><button type="button" class="btn sm" id="btn-close-modal">Close</button></div>
          <div class="modal-body">
            <div class="form-row"><label>Name</label><input type="text" name="name" required placeholder="notify-orders"></div>
            <div class="grid-2 form-row">
              <div><label>Collection (* for all)</label><input type="text" name="collection" value="*" required></div>
              <div><label>Events</label><input type="text" name="events" value="create,update,delete" required></div>
            </div>
            <div class="form-row"><label>Target URL</label><input type="text" name="url" required placeholder="https://example.com/webhook"></div>
            <div class="form-row"><label>Signing Secret (optional; auto-generated if empty)</label><input type="text" name="secret"></div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" id="btn-close-modal-2">Cancel</button>
            <button type="submit" class="btn primary">Create Webhook</button>
          </div>
        </form>
      </div>
    `;
  }
  return '';
}

function render() {
  const root = document.getElementById('app');
  if (!state.ready) {
    root.innerHTML = '<div class="auth-wrap"><span style="color:var(--muted)">Loading BafBase...</span></div>';
    return;
  }
  if (!state.admin) {
    root.innerHTML = renderAuthScreen();
    document.getElementById('auth-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = { email: fd.get('email'), password: fd.get('password') };
      if (!state.hasAdmin) {
        payload.setup_token = state.setupToken || String(fd.get('setup_token') || '').trim();
      }
      const body = JSON.stringify(payload);
      try {
        const endpoint = state.hasAdmin ? '/admin/login' : '/admin/setup';
        const res = await api(endpoint, { method: 'POST', body });
        state.token = res.access_token;
        state.setupToken = '';
        localStorage.setItem('bb_admin_token', state.token);
        state.admin = res.admin;
        state.hasAdmin = true;
        await loadCollections();
        toast('Signed in');
        render();
      } catch (err) {
        toast(err.message, 'err');
      }
    };
    return;
  }

  let mainHtml = '';
  if (state.view === 'collection') mainHtml = renderCollectionView();
  else if (state.view === 'realtime') mainHtml = renderRealtimeView();
  else if (state.view === 'logs') mainHtml = renderLogsView();
  else if (state.view === 'sessions') mainHtml = renderSessionsView();
  else if (state.view === 'apikeys') mainHtml = renderApiKeysView();
  else if (state.view === 'webhooks') mainHtml = renderWebhooksView();
  else if (state.view === 'backups') mainHtml = renderBackupsView();
  else if (state.view === 'settings') mainHtml = renderSettingsView();

  root.innerHTML = `<div class="shell">${renderSidebar()}<main class="main">${mainHtml}</main></div>${renderModal()}`;
  wireEvents();
}

function wireEvents() {
  document.querySelectorAll('[data-nav-col]').forEach(btn => {
    btn.onclick = async () => {
      state.view = 'collection';
      state.selectedCol = btn.dataset.navCol;
      state.filter = '';
      await loadRecords(1);
      render();
    };
  });

  document.querySelectorAll('[data-nav-view]').forEach(btn => {
    btn.onclick = async () => {
      state.view = btn.dataset.navView;
      if (state.view === 'logs') await loadLogs();
      if (state.view === 'sessions') await loadSessions();
      if (state.view === 'apikeys') await loadApiKeys();
      if (state.view === 'webhooks') await loadWebhooks();
      if (state.view === 'backups') await loadBackups();
      if (state.view === 'settings') await loadSettings();
      render();
    };
  });

  const logout = document.getElementById('btn-logout');
  if (logout) logout.onclick = async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch {}
    state.token = '';
    state.admin = null;
    localStorage.removeItem('bb_admin_token');
    render();
  };

  const ieBtn = document.getElementById('btn-import-export');
  if (ieBtn) ieBtn.onclick = () => { state.modal = { type: 'import_export' }; render(); };

  const newCol = document.getElementById('btn-new-col');
  if (newCol) newCol.onclick = () => {
    state.modal = {
      type: 'collection',
      isEdit: false,
      col: { name: '', kind: 'base', fields: [], indexes: [], rules: { list: '', view: '', create: '', update: '', delete: '' } },
    };
    render();
  };

  const editCol = document.getElementById('btn-edit-col');
  if (editCol) editCol.onclick = () => {
    const c = currentCol();
    if (!c) return;
    const copy = JSON.parse(JSON.stringify(c));
    copy.indexes = copy.indexes || [];
    state.modal = { type: 'collection', isEdit: true, col: copy };
    render();
  };

  const newRec = document.getElementById('btn-new-rec');
  if (newRec) newRec.onclick = async () => {
    const col = currentCol();
    await preloadRelationOptions(col);
    state.modal = { type: 'record', isEdit: false, col, record: {} };
    render();
  };

  document.querySelectorAll('[data-edit-rec]').forEach(btn => {
    btn.onclick = async () => {
      const col = currentCol();
      await preloadRelationOptions(col);
      const rec = state.records.items.find(r => r.id === btn.dataset.editRec);
      state.modal = { type: 'record', isEdit: true, col, record: rec };
      render();
    };
  });

  document.querySelectorAll('[data-del-rec]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Delete record ' + btn.dataset.delRec + '?')) return;
      try {
        await api('/c/' + encodeURIComponent(state.selectedCol) + '/' + encodeURIComponent(btn.dataset.delRec), { method: 'DELETE' });
        toast('Record deleted');
        await loadRecords(state.records.page || 1);
        render();
      } catch (e) { toast(e.message, 'err'); }
    };
  });

  const ff = document.getElementById('filter-form');
  if (ff) ff.onsubmit = async (e) => {
    e.preventDefault();
    state.filter = document.getElementById('filter-input').value;
    state.sort = document.getElementById('sort-input').value;
    try { await loadRecords(1); render(); } catch (err) { toast(err.message, 'err'); }
  };

  const refRec = document.getElementById('btn-refresh-rec');
  if (refRec) refRec.onclick = async () => { await loadRecords(state.records.page || 1); render(); };
  const prevP = document.getElementById('btn-prev-page');
  if (prevP) prevP.onclick = async () => { await loadRecords((state.records.page || 2) - 1); render(); };
  const nextP = document.getElementById('btn-next-page');
  if (nextP) nextP.onclick = async () => { await loadRecords((state.records.page || 1) + 1); render(); };

  const wsBtn = document.getElementById('btn-ws-connect');
  if (wsBtn) wsBtn.onclick = () => connectWs('*');
  const wsClr = document.getElementById('btn-ws-clear');
  if (wsClr) wsClr.onclick = () => { state.wsEvents = []; render(); };

  const refLogs = document.getElementById('btn-refresh-logs');
  if (refLogs) refLogs.onclick = async () => { await loadLogs(); render(); };

  const refSess = document.getElementById('btn-refresh-sessions');
  if (refSess) refSess.onclick = async () => { await loadSessions(); render(); };
  document.querySelectorAll('[data-del-session]').forEach(btn => {
    btn.onclick = async () => {
      await api('/admin/sessions/' + encodeURIComponent(btn.dataset.delSession), { method: 'DELETE' });
      toast('Session revoked');
      await loadSessions();
      render();
    };
  });

  const newKey = document.getElementById('btn-new-key');
  if (newKey) newKey.onclick = () => { state.modal = { type: 'apikey', createdKey: '' }; render(); };
  document.querySelectorAll('[data-del-key]').forEach(btn => {
    btn.onclick = async () => {
      await api('/admin/api-keys/' + encodeURIComponent(btn.dataset.delKey), { method: 'DELETE' });
      toast('API key revoked');
      await loadApiKeys();
      render();
    };
  });

  const newWh = document.getElementById('btn-new-wh');
  if (newWh) newWh.onclick = () => { state.modal = { type: 'webhook' }; render(); };
  document.querySelectorAll('[data-del-wh]').forEach(btn => {
    btn.onclick = async () => {
      await api('/admin/webhooks/' + encodeURIComponent(btn.dataset.delWh), { method: 'DELETE' });
      toast('Webhook deleted');
      await loadWebhooks();
      render();
    };
  });

  const mkBk = document.getElementById('btn-create-backup');
  if (mkBk) mkBk.onclick = async () => {
    try {
      await api('/admin/backups', { method: 'POST', body: '{}' });
      toast('Backup created');
      await loadBackups();
      render();
    } catch (e) { toast(e.message, 'err'); }
  };
  document.querySelectorAll('[data-restore-backup]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Restore backup "' + btn.dataset.restoreBackup + '"? Current database state will be replaced.')) return;
      try {
        await api('/admin/backups/' + encodeURIComponent(btn.dataset.restoreBackup) + '/restore', { method: 'POST' });
        toast('Backup restored');
        await loadCollections();
        render();
      } catch (e) { toast(e.message, 'err'); }
    };
  });
  document.querySelectorAll('[data-del-backup]').forEach(btn => {
    btn.onclick = async () => {
      await api('/admin/backups/' + encodeURIComponent(btn.dataset.delBackup), { method: 'DELETE' });
      toast('Backup deleted');
      await loadBackups();
      render();
    };
  });

  const setForm = document.getElementById('settings-form');
  if (setForm) setForm.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(setForm);
    const providers = {};
    for (const p of ['github', 'google', 'discord', 'oidc']) {
      const enabled = !!setForm.elements['oauth_' + p + '_enabled']?.checked;
      const cid = String(fd.get('oauth_' + p + '_client_id') || '').trim();
      const csec = String(fd.get('oauth_' + p + '_client_secret') || '').trim();
      if (enabled || cid || csec) {
        const cfg = { name: p, display_name: p.toUpperCase(), enabled, client_id: cid, client_secret: csec };
        if (p === 'oidc') {
          cfg.auth_url = String(fd.get('oauth_oidc_auth_url') || '').trim();
          cfg.token_url = String(fd.get('oauth_oidc_token_url') || '').trim();
          cfg.userinfo_url = String(fd.get('oauth_oidc_userinfo_url') || '').trim();
        }
        providers[p] = cfg;
      }
    }
    const payload = {
      app_name: String(fd.get('app_name') || 'BafBase'),
      app_url: String(fd.get('app_url') || ''),
      cors_origins: String(fd.get('cors_origins') || '').split(',').map(s => s.trim()).filter(Boolean),
      log_retention_days: Number(fd.get('log_retention_days') || 7),
      mailer: {
        mode: String(fd.get('mailer_mode') || 'none'),
        from: String(fd.get('mailer_from') || ''),
        smtp_address: String(fd.get('smtp_address') || ''),
        smtp_security: String(fd.get('smtp_security') || 'starttls'),
        smtp_username: String(fd.get('smtp_username') || ''),
        smtp_password: String(fd.get('smtp_password') || ''),
        http_endpoint: String(fd.get('http_endpoint') || ''),
        http_api_key: String(fd.get('http_api_key') || ''),
      },
      oauth_providers: providers,
    };
    try {
      state.settings = await api('/admin/settings', { method: 'PATCH', body: JSON.stringify(payload) });
      toast('Settings saved');
      render();
    } catch (err) { toast(err.message, 'err'); }
  };

  const testMailBtn = document.getElementById('btn-test-email');
  if (testMailBtn) testMailBtn.onclick = async () => {
    const to = document.getElementById('test-email-to')?.value?.trim();
    if (!to) { toast('Enter a recipient email', 'err'); return; }
    try {
      await api('/admin/settings/test-email', { method: 'POST', body: JSON.stringify({ to }) });
      toast('Test email sent to ' + to);
    } catch (err) { toast(err.message, 'err'); }
  };

  // Modal controls
  const closeModal = () => { state.modal = null; render(); };
  const cm1 = document.getElementById('btn-close-modal');
  const cm2 = document.getElementById('btn-close-modal-2');
  if (cm1) cm1.onclick = closeModal;
  if (cm2) cm2.onclick = closeModal;

  if (state.modal?.type === 'import_export') {
    const copyBtn = document.getElementById('btn-copy-schema');
    if (copyBtn) copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(document.getElementById('schema-json-text').value);
      toast('Copied schema JSON');
    };
    const impBtn = document.getElementById('btn-import-schema');
    if (impBtn) impBtn.onclick = async () => {
      try {
        const list = JSON.parse(document.getElementById('schema-json-text').value);
        if (!Array.isArray(list)) throw new Error('Expected a JSON array of collections');
        let created = 0, updated = 0;
        const existing = new Set(state.collections.map(c => c.name));
        for (const c of list) {
          if (existing.has(c.name)) {
            await api('/admin/collections/' + encodeURIComponent(c.name), { method: 'PATCH', body: JSON.stringify(c) });
            updated++;
          } else {
            await api('/admin/collections', { method: 'POST', body: JSON.stringify(c) });
            created++;
          }
        }
        state.modal = null;
        toast(`Imported: ${created} created, ${updated} updated`);
        await loadCollections();
        render();
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  if (state.modal?.type === 'collection') {
    const col = state.modal.col;
    const syncColInputs = () => {
      const ne = document.getElementById('col-name');
      const ke = document.getElementById('col-kind');
      if (ne) col.name = ne.value.trim();
      if (ke) col.kind = ke.value;
      document.querySelectorAll('[data-f-idx]').forEach(el => {
        const idx = Number(el.dataset.fIdx);
        const k = el.dataset.fK;
        const f = col.fields[idx];
        if (!f) return;
        if (k === 'required' || k === 'unique' || k === 'hidden') f[k] = el.checked;
        else if (k === 'max_select' || k === 'max_size') f[k] = el.value ? Number(el.value) : 0;
        else if (k === 'min' || k === 'max') f[k] = el.value !== '' ? Number(el.value) : null;
        else if (k === 'extra') {
          if (f.type === 'relation') f.target = el.value.trim();
          else if (f.type === 'select') f.values = el.value.split(',').map(s => s.trim()).filter(Boolean);
          else if (f.type === 'file') f.mime_types = el.value.split(',').map(s => s.trim()).filter(Boolean);
          else f.pattern = el.value.trim();
        } else f[k] = el.value;
      });
      document.querySelectorAll('[data-ix-idx]').forEach(el => {
        const idx = Number(el.dataset.ixIdx);
        const k = el.dataset.ixK;
        const ix = col.indexes[idx];
        if (!ix) return;
        if (k === 'unique') ix.unique = el.checked;
        else if (k === 'columns') ix.columns = el.value.split(',').map(s => s.trim()).filter(Boolean);
        else ix[k] = el.value.trim();
      });
      col.rules = col.rules || {};
      document.querySelectorAll('[data-rule]').forEach(el => {
        const val = el.value.trim();
        col.rules[el.dataset.rule] = val === 'admin' ? null : val;
      });
    };

    const addF = document.getElementById('btn-add-field');
    if (addF) addF.onclick = () => { syncColInputs(); col.fields.push({ name: '', type: 'text', required: false, unique: false }); render(); };
    document.querySelectorAll('[data-f-remove]').forEach(btn => {
      btn.onclick = () => { syncColInputs(); col.fields.splice(Number(btn.dataset.fRemove), 1); render(); };
    });
    document.querySelectorAll('select[data-f-k="type"]').forEach(sel => {
      sel.onchange = () => { syncColInputs(); render(); };
    });

    const addIx = document.getElementById('btn-add-idx');
    if (addIx) addIx.onclick = () => { syncColInputs(); col.indexes = col.indexes || []; col.indexes.push({ name: '', columns: [], unique: false }); render(); };
    document.querySelectorAll('[data-ix-remove]').forEach(btn => {
      btn.onclick = () => { syncColInputs(); col.indexes.splice(Number(btn.dataset.ixRemove), 1); render(); };
    });

    const delCol = document.getElementById('btn-delete-col');
    if (delCol) delCol.onclick = async () => {
      if (!confirm('Delete collection "' + col.name + '" and ALL its records?')) return;
      try {
        await api('/admin/collections/' + encodeURIComponent(col.name), { method: 'DELETE' });
        state.modal = null;
        toast('Collection deleted');
        await loadCollections();
        render();
      } catch (e) { toast(e.message, 'err'); }
    };

    const saveCol = document.getElementById('btn-save-col');
    if (saveCol) saveCol.onclick = async () => {
      syncColInputs();
      try {
        if (state.modal.isEdit) {
          await api('/admin/collections/' + encodeURIComponent(col.name), { method: 'PATCH', body: JSON.stringify(col) });
        } else {
          await api('/admin/collections', { method: 'POST', body: JSON.stringify(col) });
          state.selectedCol = col.name;
        }
        state.modal = null;
        toast('Collection saved');
        await loadCollections();
        render();
      } catch (e) { toast(e.message, 'err'); }
    };
  }

  const recForm = document.getElementById('record-form');
  if (recForm) recForm.onsubmit = async (e) => {
    e.preventDefault();
    const { col, record, isEdit } = state.modal;
    const hasFileUpload = (col.fields || []).some(f => f.type === 'file' && recForm.elements[f.name]?.files?.length > 0);
    const path = isEdit ? `/c/${encodeURIComponent(col.name)}/${encodeURIComponent(record.id)}` : `/c/${encodeURIComponent(col.name)}`;
    const method = isEdit ? 'PATCH' : 'POST';

    const payload = {};
    if (col.kind === 'auth') {
      payload.email = recForm.elements['email'].value;
      payload.verified = !!recForm.elements['verified']?.checked;
      const pw = recForm.elements['password'].value;
      if (pw) payload.password = pw;
    }
    for (const f of (col.fields || [])) {
      const isMulti = (f.type === 'select' || f.type === 'relation' || f.type === 'file') && f.max_select > 1;
      if (f.type === 'file') continue;
      if (f.type === 'relation' && isMulti) {
        payload[f.name] = Array.from(recForm.querySelectorAll(`[data-multi-rel="${CSS.escape(f.name)}"]:checked`)).map(el => el.value);
        continue;
      }
      if (f.type === 'select' && isMulti) {
        payload[f.name] = Array.from(recForm.querySelectorAll(`[data-multi-sel="${CSS.escape(f.name)}"]:checked`)).map(el => el.value);
        continue;
      }
      const el = recForm.elements[f.name];
      if (!el) continue;
      if (f.type === 'bool') payload[f.name] = el.checked;
      else if (f.type === 'int' || f.type === 'float') {
        if (el.value !== '') payload[f.name] = Number(el.value);
      } else if (f.type === 'json') {
        if (el.value.trim()) payload[f.name] = JSON.parse(el.value);
      } else if (el.value !== '' || !isEdit) {
        if (el.value !== '') payload[f.name] = el.value;
      }
    }

    try {
      if (hasFileUpload) {
        const fd = new FormData();
        fd.append('_json', JSON.stringify(payload));
        for (const f of (col.fields || [])) {
          if (f.type === 'file') {
            const files = recForm.elements[f.name]?.files || [];
            for (const file of files) fd.append(f.name, file);
          }
        }
        await api(path, { method, body: fd });
      } else {
        await api(path, { method, body: JSON.stringify(payload) });
      }
      state.modal = null;
      toast('Record saved');
      await loadRecords(state.records.page || 1);
      render();
    } catch (err) { toast(err.message, 'err'); }
  };

  const keyForm = document.getElementById('apikey-form');
  if (keyForm) keyForm.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(keyForm);
    const body = {
      name: fd.get('name'),
      scopes: [{ collection: fd.get('collection'), actions: String(fd.get('actions')).split(',').map(s => s.trim()).filter(Boolean) }],
    };
    try {
      const res = await api('/admin/api-keys', { method: 'POST', body: JSON.stringify(body) });
      state.modal.createdKey = res.key;
      await loadApiKeys();
      render();
    } catch (err) { toast(err.message, 'err'); }
  };

  const whForm = document.getElementById('webhook-form');
  if (whForm) whForm.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(whForm);
    const body = {
      name: fd.get('name'),
      collection: fd.get('collection'),
      events: String(fd.get('events')).split(',').map(s => s.trim()).filter(Boolean),
      url: fd.get('url'),
      secret: fd.get('secret'),
      enabled: true,
    };
    try {
      await api('/admin/webhooks', { method: 'POST', body: JSON.stringify(body) });
      state.modal = null;
      toast('Webhook created');
      await loadWebhooks();
      render();
    } catch (err) { toast(err.message, 'err'); }
  };
}

boot();
