const API = '/api/v1';

const state = {
  ready: false,
  hasAdmin: true,
  admin: null,
  setupToken: '',
  token: localStorage.getItem('bb_admin_token') || '',
  collections: [],
  view: 'collection', // collection | realtime | logs | audit | sessions | apikeys | webhooks | backups | settings
  selectedCol: '',
  records: { items: [], page: 1, per_page: 30, total_items: 0, total_pages: 0 },
  filter: '',
  search: '',
  sort: '-created_at',
  logs: [],
  audit: [],
  auditAction: '',
  deliveries: [],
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

// Splits what someone typed at the commas.
function listOf(v) {
  return String(v || '').split(',').map(s => s.trim()).filter(Boolean);
}

// Turns a server error into one line, with the fields it is about.
function errorText(err) {
  const fields = Object.entries(err.fields || {}).map(([k, v]) => `${k}: ${v}`);
  return fields.length ? `${err.message} (${fields.join(', ')})` : err.message;
}

// Fields of other types take their default value as JSON.
const TEXT_TYPES = ['text', 'email', 'url', 'datetime', 'select', 'relation'];

function defaultText(f) {
  if (f.default === undefined || f.default === null) return '';
  return typeof f.default === 'string' && TEXT_TYPES.includes(f.type) ? f.default : JSON.stringify(f.default);
}

function parseDefault(f, text) {
  if (text === '') return undefined;
  if (TEXT_TYPES.includes(f.type) && !(f.max_select > 1)) return text;
  try { return JSON.parse(text); } catch { throw new Error(`The default of ${f.name} is not valid JSON`); }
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

// Views only have the columns of their query.
function defaultSort(col) {
  return col && col.kind === 'view' ? '' : '-created_at';
}

async function loadCollections() {
  state.collections = (await api('/admin/collections')) || [];
  if (!state.selectedCol && state.collections.length > 0) {
    state.selectedCol = state.collections[0].name;
  }
  if (state.selectedCol && !state.collections.find(c => c.name === state.selectedCol)) {
    state.selectedCol = state.collections[0]?.name || '';
  }
  if (currentCol()?.kind === 'view' && state.sort === '-created_at') state.sort = '';
  if (state.view === 'collection' && state.selectedCol) {
    await loadRecords();
  }
}

async function loadRecords(page = 1) {
  if (!state.selectedCol) return;
  const qs = new URLSearchParams({ page: String(page), per_page: '30' });
  if (state.filter.trim()) qs.set('filter', state.filter.trim());
  if (state.sort.trim()) qs.set('sort', state.sort.trim());
  if (state.search.trim()) qs.set('search', state.search.trim());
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
async function loadAudit(more = false) {
  const qs = new URLSearchParams({ limit: '100' });
  if (state.auditAction.trim()) qs.set('action', state.auditAction.trim());
  if (more && state.audit.length) qs.set('before', state.audit[state.audit.length - 1].id);
  const page = (await api('/admin/audit-logs?' + qs)) || [];
  state.audit = more ? state.audit.concat(page) : page;
  if (!more) await loadSettings();
}
async function loadSessions() { state.sessions = (await api('/admin/sessions')) || []; }
async function loadApiKeys() { state.apiKeys = (await api('/admin/api-keys')) || []; }
async function loadWebhooks() {
  state.webhooks = (await api('/admin/webhooks')) || [];
  state.deliveries = (await api('/admin/webhook-deliveries?limit=50')) || [];
}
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
        <button class="nav-item ${state.view === 'audit' ? 'active' : ''}" data-nav-view="audit"><span>Audit Log</span></button>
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
    if (f.type !== 'password' && !cols.includes(f.name)) cols.push(f.name);
  }
  const isView = col.kind === 'view';
  if (!isView) cols.push('created_at');
  const isSearchable = !isView && (col.fields || []).some(f => f.searchable);

  const fieldMap = {};
  for (const f of (col.fields || [])) fieldMap[f.name] = f;

  const rows = (state.records.items || []).map(rec => `
    <tr>
      ${cols.map(k => `<td class="${k === 'id' ? 'mono' : ''}">${formatCell(col, fieldMap[k], rec[k], rec)}</td>`).join('')}
      ${isView ? '' : `<td style="text-align:right">
        ${col.kind === 'auth' ? `<button class="btn sm" data-impersonate="${esc(rec.id)}" title="Get an access token of this user">Token</button>` : ''}
        <button class="btn sm" data-edit-rec="${esc(rec.id)}">Edit</button>
        <button class="btn sm danger" data-del-rec="${esc(rec.id)}">Del</button>
      </td>`}
    </tr>
  `).join('');

  return `
    <div class="topbar">
      <h2>${esc(col.name)} <span class="badge">${esc(col.kind)}</span> <span class="badge">${state.records.total_items || 0} records</span></h2>
      <div style="display:flex;gap:8px;">
        <button class="btn" data-export="csv">Export CSV</button>
        <button class="btn" data-export="json">Export JSON</button>
        ${isView ? '' : '<button class="btn" id="btn-import-rec">Import</button>'}
        <button class="btn" id="btn-edit-col">Schema & Rules</button>
        ${isView ? '' : '<button class="btn primary" id="btn-new-rec">+ New Record</button>'}
      </div>
    </div>
    <div class="content">
      <form class="toolbar" id="filter-form">
        ${isSearchable ? `<input type="text" id="search-input" style="max-width:220px" placeholder="Search words" value="${esc(state.search)}">` : ''}
        <input type="text" id="filter-input" placeholder="Filter e.g. published = true && title ~ 'baf'" value="${esc(state.filter)}">
        <input type="text" id="sort-input" style="max-width:190px" placeholder="Sort e.g. -created_at" value="${esc(state.sort)}">
        <button type="submit" class="btn">Apply</button>
        <button type="button" class="btn" id="btn-refresh-rec">Refresh</button>
      </form>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>${cols.map(k => `<th>${esc(k)}</th>`).join('')}${isView ? '' : '<th style="text-align:right">Actions</th>'}</tr>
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

function renderAuditView() {
  const isOn = !!state.settings?.audit?.enabled;
  const empty = isOn ? 'Nothing here. What is logged is up to the settings.' : 'The audit log is off. Turn it on in the settings.';
  const rows = state.audit.map(e => `
    <tr>
      <td class="mono">${esc(e.created_at)}</td>
      <td><span class="badge ${e.error_code ? 'err' : ''}">${esc(e.action)}</span></td>
      <td>${esc(e.actor_type)} <span class="mono">${esc([e.actor_collection, e.actor_id].filter(Boolean).join('/'))}</span></td>
      <td class="mono">${esc([e.collection, e.target].filter(Boolean).join('/'))}</td>
      <td class="mono">${esc((e.fields || []).join(', ') || e.error_code || '')}</td>
      <td class="mono">${esc(e.ip)}</td>
    </tr>
  `).join('');
  return `
    <div class="topbar">
      <h2>Audit Log</h2>
      <button class="btn" id="btn-refresh-audit">Refresh</button>
    </div>
    <div class="content">
      ${state.audit.length && !isOn ? '<p>The audit log is off, so these are only older entries.</p>' : ''}
      <form class="toolbar" id="audit-form">
        <input type="text" id="audit-action" placeholder="Action e.g. record, record.delete, collections or auth.login_failed" value="${esc(state.auditAction)}">
        <button type="submit" class="btn">Apply</button>
      </form>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Time</th><th>Action</th><th>Who</th><th>Target</th><th>Fields / Error</th><th>IP</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">' + empty + '</td></tr>'}</tbody>
        </table>
      </div>
      ${state.audit.length && state.audit.length % 100 === 0 ? '<div style="text-align:center;margin-top:12px;"><button class="btn sm" id="btn-more-audit">Load older</button></div>' : ''}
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
  const names = Object.fromEntries(state.webhooks.map(w => [w.id, w.name]));
  const kinds = { ok: 'ok', failed: 'err', pending: 'warn' };
  const deliveries = state.deliveries.map(d => `
    <tr>
      <td class="mono">${esc(d.created_at)}</td>
      <td>${esc(names[d.webhook_id] || '(deleted)')}</td>
      <td class="mono">${esc(d.event)}</td>
      <td><span class="badge ${kinds[d.status] || ''}">${esc(d.status)}</span></td>
      <td class="mono">${d.attempts}</td>
      <td title="${esc(d.error || '')}">${esc(d.error || d.response_status || '')}</td>
      <td style="text-align:right">${names[d.webhook_id] && d.status !== 'pending' ? `<button class="btn sm" data-redeliver="${esc(d.id)}">Send again</button>` : ''}</td>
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
      <div style="display:flex;justify-content:space-between;align-items:center;margin:20px 0 10px;">
        <h3 style="margin:0;font-size:14px;">Deliveries</h3>
        <button class="btn sm" id="btn-refresh-deliveries">Refresh</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Time</th><th>Webhook</th><th>Event</th><th>Status</th><th>Attempts</th><th>Answer</th><th style="text-align:right">Actions</th></tr></thead>
          <tbody>${deliveries || '<tr><td colspan="7" class="empty">No deliveries yet.</td></tr>'}</tbody>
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
  const audit = s.audit || {};
  const backups = s.backups || {};
  const proxy = s.trusted_proxy || {};
  const option = (value, label, current) => `<option value="${value}" ${value === current ? 'selected' : ''}>${label}</option>`;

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
            <div><label>App URL (used in emails, OAuth callbacks and passkeys)</label><input type="text" name="app_url" value="${esc(s.app_url || '')}"></div>
          </div>
          <div class="grid-2 form-row">
            <div><label>CORS Allowed Origins (comma-separated, * for all)</label><input type="text" name="cors_origins" value="${esc((s.cors_origins || []).join(', '))}"></div>
            <div><label>Log Retention (days)</label><input type="number" name="log_retention_days" value="${s.log_retention_days || 7}"></div>
          </div>
          <div class="grid-2 form-row">
            <div><label>Client IP Headers of Your Proxy (only behind a proxy)</label><input type="text" name="proxy_headers" value="${esc((proxy.headers || []).join(', '))}" placeholder="X-Forwarded-For"></div>
            <div><label>&nbsp;</label><label style="margin:0;padding-top:8px;"><input type="checkbox" name="proxy_leftmost" ${proxy.use_leftmost_ip ? 'checked' : ''}> Use the first address in the header, not the last</label></div>
          </div>
        </div>

        <div class="card">
          <h3>Audit Log</h3>
          <div class="grid-2 form-row">
            <label style="margin:0"><input type="checkbox" name="audit_enabled" ${audit.enabled ? 'checked' : ''}> Keep an audit log of admin changes</label>
            <label style="margin:0"><input type="checkbox" name="audit_auth_events" ${audit.auth_events ? 'checked' : ''}> Include sign-ins and account changes</label>
          </div>
          <div class="grid-3 form-row">
            <div><label>Record Changes</label><select name="audit_record_events">
              ${option('none', 'None', audit.record_events)}${option('admin', 'By admins, API keys and the server', audit.record_events)}${option('all', 'By everyone', audit.record_events)}
            </select></div>
            <div><label>Except in Collections</label><input type="text" name="audit_exclude" value="${esc((audit.exclude_collections || []).join(', '))}" placeholder="events, drafts"></div>
            <div><label>Retention (days)</label><input type="number" min="1" name="audit_retention" value="${audit.retention_days || 90}"></div>
          </div>
        </div>

        <div class="card">
          <h3>Scheduled Backups</h3>
          <div class="grid-2 form-row">
            <div><label>Schedule (cron in UTC; empty = off)</label><input type="text" name="backup_cron" value="${esc(backups.cron || '')}" placeholder="0 3 * * *"></div>
            <div><label>Scheduled Backups to Keep (0 = all)</label><input type="number" min="0" name="backup_keep" value="${backups.max_keep ?? 7}"></div>
          </div>
        </div>

        <div class="card">
          <h3>Realtime Channels</h3>
          <label>Rules as JSON. The first matching pattern counts. A rule of null is for admins only, and "" is for everyone.</label>
          <textarea name="channels" placeholder='[{"pattern": "room/*", "join": "@auth.id != &apos;&apos;", "publish": null}]'>${s.channels?.length ? esc(JSON.stringify(s.channels, null, 2)) : ''}</textarea>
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
          ${f.type === 'file' || f.type === 'password' ? '' : `<div><label>default${f.type === 'datetime' ? ' (@now works)' : ''}</label><input type="text" data-f-idx="${idx}" data-f-k="default" value="${esc(f.defaultText ?? defaultText(f))}"></div>`}
          ${['text', 'email', 'url'].includes(f.type) || (f.type === 'select' && !(f.max_select > 1)) ? `<div><label>&nbsp;</label><label style="margin:0;padding-top:8px;"><input type="checkbox" data-f-idx="${idx}" data-f-k="searchable" ${f.searchable ? 'checked' : ''}> searchable</label></div>` : ''}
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

    const isView = col.kind === 'view';
    const auth = col.auth_options || {};
    const authCheck = (key, label) => `<label style="margin:0"><input type="checkbox" data-auth-opt="${key}" ${auth[key]?.enabled ? 'checked' : ''}> ${label}</label>`;
    const ruleInput = (key, label) => {
      const v = col.rules?.[key];
      return `<div><label>${label} (blank = public, "admin" = admin-only)</label><input type="text" data-rule="${key}" value="${v === null || v === undefined ? 'admin' : esc(v)}"></div>`;
    };

    return `
      <div class="modal-backdrop">
        <div class="modal" style="max-width:780px">
          <div class="modal-head">
            <h3>${isEdit ? 'Edit Collection: ' + esc(m.name) : 'New Collection'}</h3>
            <button class="btn sm" id="btn-close-modal">Close</button>
          </div>
          <div class="modal-body">
            <div class="grid-2 form-row">
              <div><label>Name</label><input type="text" id="col-name" value="${esc(col.name)}" placeholder="posts"></div>
              <div><label>Kind</label>
                <select id="col-kind" ${isEdit ? 'disabled' : ''}>
                  <option value="base" ${col.kind === 'base' ? 'selected' : ''}>base</option>
                  <option value="auth" ${col.kind === 'auth' ? 'selected' : ''}>auth</option>
                  <option value="view" ${isView ? 'selected' : ''}>view (saved query)</option>
                </select>
              </div>
            </div>
            ${isView ? `
            <div class="form-row">
              <label>SELECT statement. It needs an id column, and the fields come from the other columns.</label>
              <textarea id="col-query" placeholder="SELECT author AS id, COUNT(*) AS posts FROM posts GROUP BY author">${esc(col.view_query || '')}</textarea>
            </div>` : `
            <div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 8px;">
              <label style="margin:0">Fields</label>
              <button type="button" class="btn sm" id="btn-add-field">+ Add Field</button>
            </div>
            ${fieldRows || '<div style="color:var(--muted);font-size:12px;margin-bottom:12px;">No custom fields yet.</div>'}
            <div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 8px;">
              <label style="margin:0">Indexes</label>
              <button type="button" class="btn sm" id="btn-add-idx">+ Add Index</button>
            </div>
            ${idxRows || '<div style="color:var(--muted);font-size:12px;margin-bottom:12px;">No custom indexes.</div>'}`}
            ${col.kind === 'auth' ? `
            <div style="margin-top:16px;">
              <label style="margin-bottom:8px;">Sign-in Methods (besides password and OAuth)</label>
              <div class="grid-3 form-row">
                ${authCheck('otp', 'One-time codes and links')}
                ${authCheck('passkey', 'Passkeys')}
                ${authCheck('mfa', 'Require a second method (MFA)')}
              </div>
              <label>MFA only for records that match (blank = all)</label>
              <input type="text" id="mfa-rule" value="${esc(auth.mfa?.rule || '')}" placeholder="is_staff = true">
            </div>` : ''}
            <div style="margin-top:16px;">
              <label style="margin-bottom:8px;">Access Rules</label>
              <div class="grid-2" style="gap:10px;">
                ${ruleInput('list', 'List Rule')}
                ${ruleInput('view', 'View Rule')}
                ${isView ? '' : ruleInput('create', 'Create Rule') + ruleInput('update', 'Update Rule') + ruleInput('delete', 'Delete Rule')}
                ${col.kind === 'auth' ? ruleInput('manage', 'Manage Rule: may set email and password directly') : ''}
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
              <div><label>Collection (* for all, _metrics for /api/v1/metrics)</label><input type="text" name="collection" value="*" required></div>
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

  if (m.type === 'token') {
    return `
      <div class="modal-backdrop">
        <div class="modal">
          <div class="modal-head"><h3>Access Token</h3><button type="button" class="btn sm" id="btn-close-modal">Close</button></div>
          <div class="modal-body">
            <p style="margin-top:0">Requests with this token are made as ${esc(m.who)}, until ${esc(m.expires_at)}. Revoke it under Sessions.</p>
            <div class="mono" style="word-break:break-all">${esc(m.token)}</div>
          </div>
          <div class="modal-foot"><button type="button" class="btn" id="btn-close-modal-2">Close</button></div>
        </div>
      </div>
    `;
  }

  if (m.type === 'import_records') {
    return `
      <div class="modal-backdrop">
        <form class="modal" id="import-form">
          <div class="modal-head"><h3>Import Records into ${esc(state.selectedCol)}</h3><button type="button" class="btn sm" id="btn-close-modal">Close</button></div>
          <div class="modal-body">
            <div class="form-row"><label>CSV file with a header row, or JSON file with an array of records</label><input type="file" name="file" accept=".csv,.json,text/csv,application/json" required></div>
            <label><input type="checkbox" name="upsert"> Update the records whose id exists already</label>
            <p style="color:var(--muted);font-size:12px;margin-bottom:0;">If one record is not valid, none are imported.</p>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" id="btn-close-modal-2">Cancel</button>
            <button type="submit" class="btn primary">Import</button>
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
        toast(errorText(err), 'err');
      }
    };
    return;
  }

  let mainHtml = '';
  if (state.view === 'collection') mainHtml = renderCollectionView();
  else if (state.view === 'realtime') mainHtml = renderRealtimeView();
  else if (state.view === 'logs') mainHtml = renderLogsView();
  else if (state.view === 'audit') mainHtml = renderAuditView();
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
      state.search = '';
      state.sort = defaultSort(currentCol());
      await loadRecords(1);
      render();
    };
  });

  document.querySelectorAll('[data-nav-view]').forEach(btn => {
    btn.onclick = async () => {
      state.view = btn.dataset.navView;
      if (state.view === 'logs') await loadLogs();
      if (state.view === 'audit') await loadAudit();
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
      col: { name: '', kind: 'base', fields: [], indexes: [], rules: { list: '', view: '', create: '', update: '', delete: '', manage: null } },
    };
    render();
  };

  const editCol = document.getElementById('btn-edit-col');
  if (editCol) editCol.onclick = () => {
    const c = currentCol();
    if (!c) return;
    const copy = JSON.parse(JSON.stringify(c));
    copy.indexes = copy.indexes || [];
    state.modal = { type: 'collection', isEdit: true, name: c.name, col: copy };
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

  document.querySelectorAll('[data-impersonate]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.impersonate;
      const who = state.records.items.find(r => r.id === id)?.email || id;
      if (!confirm('Create an access token that acts as ' + who + '?')) return;
      try {
        const res = await api(`/auth/${encodeURIComponent(state.selectedCol)}/impersonate/${encodeURIComponent(id)}`, { method: 'POST', body: '{}' });
        state.modal = { type: 'token', who, token: res.access_token, expires_at: res.expires_at };
        render();
      } catch (e) { toast(errorText(e), 'err'); }
    };
  });

  document.querySelectorAll('[data-export]').forEach(btn => {
    btn.onclick = async () => {
      const format = btn.dataset.export;
      try {
        const res = await fetch(`${API}/admin/collections/${encodeURIComponent(state.selectedCol)}/export?format=${format}`, {
          headers: { Authorization: 'Bearer ' + state.token },
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = `${state.selectedCol}.${format}`;
        a.click();
        URL.revokeObjectURL(a.href);
      } catch (e) { toast('Export failed: ' + e.message, 'err'); }
    };
  });

  const impRec = document.getElementById('btn-import-rec');
  if (impRec) impRec.onclick = () => { state.modal = { type: 'import_records' }; render(); };
  const impForm = document.getElementById('import-form');
  if (impForm) impForm.onsubmit = async (e) => {
    e.preventDefault();
    const file = impForm.elements.file.files[0];
    const qs = new URLSearchParams({ format: /\.csv$/i.test(file.name) ? 'csv' : 'json' });
    if (impForm.elements.upsert.checked) qs.set('mode', 'upsert');
    try {
      const res = await api(`/admin/collections/${encodeURIComponent(state.selectedCol)}/import?${qs}`, { method: 'POST', body: await file.text() });
      state.modal = null;
      toast(`Imported: ${res.created} created, ${res.updated} updated`);
      await loadRecords(1);
      render();
    } catch (err) { toast(errorText(err), 'err'); }
  };

  document.querySelectorAll('[data-del-rec]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Delete record ' + btn.dataset.delRec + '?')) return;
      try {
        await api('/c/' + encodeURIComponent(state.selectedCol) + '/' + encodeURIComponent(btn.dataset.delRec), { method: 'DELETE' });
        toast('Record deleted');
        await loadRecords(state.records.page || 1);
        render();
      } catch (e) { toast(errorText(e), 'err'); }
    };
  });

  const ff = document.getElementById('filter-form');
  if (ff) ff.onsubmit = async (e) => {
    e.preventDefault();
    state.filter = document.getElementById('filter-input').value;
    state.sort = document.getElementById('sort-input').value;
    state.search = document.getElementById('search-input')?.value || '';
    try { await loadRecords(1); render(); } catch (err) { toast(errorText(err), 'err'); }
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

  const refAudit = document.getElementById('btn-refresh-audit');
  if (refAudit) refAudit.onclick = async () => { await loadAudit(); render(); };
  const moreAudit = document.getElementById('btn-more-audit');
  if (moreAudit) moreAudit.onclick = async () => { await loadAudit(true); render(); };
  const auditForm = document.getElementById('audit-form');
  if (auditForm) auditForm.onsubmit = async (e) => {
    e.preventDefault();
    state.auditAction = document.getElementById('audit-action').value;
    await loadAudit();
    render();
  };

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

  const refDel = document.getElementById('btn-refresh-deliveries');
  if (refDel) refDel.onclick = async () => { await loadWebhooks(); render(); };
  document.querySelectorAll('[data-redeliver]').forEach(btn => {
    btn.onclick = async () => {
      try {
        await api('/admin/webhook-deliveries/' + encodeURIComponent(btn.dataset.redeliver) + '/redeliver', { method: 'POST' });
        toast('Queued again');
        await loadWebhooks();
        render();
      } catch (e) { toast(errorText(e), 'err'); }
    };
  });

  const mkBk = document.getElementById('btn-create-backup');
  if (mkBk) mkBk.onclick = async () => {
    try {
      await api('/admin/backups', { method: 'POST', body: '{}' });
      toast('Backup created');
      await loadBackups();
      render();
    } catch (e) { toast(errorText(e), 'err'); }
  };
  document.querySelectorAll('[data-restore-backup]').forEach(btn => {
    btn.onclick = async () => {
      if (!confirm('Restore backup "' + btn.dataset.restoreBackup + '"? Current database state will be replaced.')) return;
      try {
        await api('/admin/backups/' + encodeURIComponent(btn.dataset.restoreBackup) + '/restore', { method: 'POST' });
        toast('Backup restored');
        await loadCollections();
        render();
      } catch (e) { toast(errorText(e), 'err'); }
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
      trusted_proxy: { headers: listOf(fd.get('proxy_headers')), use_leftmost_ip: fd.has('proxy_leftmost') },
      audit: {
        enabled: fd.has('audit_enabled'),
        auth_events: fd.has('audit_auth_events'),
        record_events: String(fd.get('audit_record_events')),
        exclude_collections: listOf(fd.get('audit_exclude')),
        retention_days: Number(fd.get('audit_retention') || 90),
      },
      backups: { cron: String(fd.get('backup_cron') || '').trim(), max_keep: Number(fd.get('backup_keep') || 0) },
    };
    try {
      payload.channels = JSON.parse(String(fd.get('channels') || '').trim() || '[]');
      state.settings = await api('/admin/settings', { method: 'PATCH', body: JSON.stringify(payload) });
      toast('Settings saved');
      render();
    } catch (err) { toast(errorText(err), 'err'); }
  };

  const testMailBtn = document.getElementById('btn-test-email');
  if (testMailBtn) testMailBtn.onclick = async () => {
    const to = document.getElementById('test-email-to')?.value?.trim();
    if (!to) { toast('Enter a recipient email', 'err'); return; }
    try {
      await api('/admin/settings/test-email', { method: 'POST', body: JSON.stringify({ to }) });
      toast('Test email sent to ' + to);
    } catch (err) { toast(errorText(err), 'err'); }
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
      } catch (err) { toast(errorText(err), 'err'); }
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
        if (k === 'required' || k === 'unique' || k === 'hidden' || k === 'searchable') f[k] = el.checked;
        else if (k === 'default') f.defaultText = el.value.trim();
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
      const query = document.getElementById('col-query');
      if (query) col.view_query = query.value.trim();
      document.querySelectorAll('[data-auth-opt]').forEach(el => {
        col.auth_options = col.auth_options || {};
        const key = el.dataset.authOpt;
        col.auth_options[key] = { ...col.auth_options[key], enabled: el.checked };
        if (key === 'mfa') col.auth_options.mfa.rule = document.getElementById('mfa-rule').value.trim();
      });
      col.rules = col.rules || {};
      document.querySelectorAll('[data-rule]').forEach(el => {
        const val = el.value.trim();
        col.rules[el.dataset.rule] = val === 'admin' ? null : val;
      });
    };

    const kindSel = document.getElementById('col-kind');
    if (kindSel) kindSel.onchange = () => { syncColInputs(); render(); };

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
      if (!confirm('Delete collection "' + state.modal.name + '" and ALL its records?')) return;
      try {
        await api('/admin/collections/' + encodeURIComponent(state.modal.name), { method: 'DELETE' });
        state.modal = null;
        toast('Collection deleted');
        await loadCollections();
        render();
      } catch (e) { toast(errorText(e), 'err'); }
    };

    const saveCol = document.getElementById('btn-save-col');
    if (saveCol) saveCol.onclick = async () => {
      syncColInputs();
      try {
        const body = JSON.parse(JSON.stringify(col));
        for (const f of body.fields || []) {
          if (f.defaultText !== undefined) f.default = parseDefault(f, f.defaultText);
          delete f.defaultText;
        }
        if (body.kind === 'view') {
          delete body.fields;
          delete body.indexes;
          body.rules = { list: body.rules.list, view: body.rules.view };
        }
        if (body.kind !== 'auth') delete body.auth_options;
        if (state.modal.isEdit) {
          await api('/admin/collections/' + encodeURIComponent(state.modal.name), { method: 'PATCH', body: JSON.stringify(body) });
        } else {
          await api('/admin/collections', { method: 'POST', body: JSON.stringify(body) });
        }
        if (state.selectedCol !== col.name) {
          state.selectedCol = col.name;
          state.filter = '';
          state.search = '';
          state.sort = defaultSort(col);
        }
        state.modal = null;
        toast('Collection saved');
        await loadCollections();
        render();
      } catch (e) { toast(errorText(e), 'err'); }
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
    } catch (err) { toast(errorText(err), 'err'); }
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
    } catch (err) { toast(errorText(err), 'err'); }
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
    } catch (err) { toast(errorText(err), 'err'); }
  };
}

boot();
