const API = '/api/v1';

const CATEGORIES = [
  { id: 'breakfast', label: 'Breakfast' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'dinner', label: 'Dinner' },
  { id: 'appetizer', label: 'Appetizers' },
  { id: 'soup_salad', label: 'Soups & Salads' },
  { id: 'baking', label: 'Baking' },
  { id: 'dessert', label: 'Desserts' },
];
const CUISINES = ['American', 'Italian', 'Mexican', 'Asian', 'Mediterranean', 'Indian', 'French', 'Other'];
const DIFFICULTIES = ['easy', 'medium', 'hard'];
const TAGS = ['quick', 'vegetarian', 'vegan', 'gluten_free', 'dairy_free', 'spicy', 'comfort', 'healthy', 'one_pot', 'kid_friendly'];
const FOLDERS = ['Favorites', 'Want to Try', 'Weeknight', 'Holiday'];

const state = {
  route: 'home', // home | recipe | saved | submit | edit
  recipeId: '',
  user: null,
  token: localStorage.getItem('br_token') || '',
  refreshToken: localStorage.getItem('br_refresh') || '',
  wsLive: false,
  ws: null,

  search: '',
  category: '',
  cuisine: '',
  difficulty: '',
  tag: '',
  sort: 'top_rated',

  recipes: [],
  reviews: [],
  saves: [],
  savedFolder: '',

  scale: 1,
  checkedIngs: {},
  checkedSteps: {},
  timers: {},
  cookMode: false,
  wakeLock: null,
  photoLightbox: '',
  reviewRating: 5,
  showReviewForm: false,

  draft: null,
  authModal: null,
};

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, kind = 'ok') {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function fileUrl(col, recId, fname, thumb = '') {
  if (!fname) return '';
  const base = `${API}/files/${encodeURIComponent(col)}/${encodeURIComponent(recId)}/${encodeURIComponent(fname)}`;
  return thumb ? `${base}?thumb=${encodeURIComponent(thumb)}` : base;
}

function initials(name) {
  return (name || '?').split(' ').map(s => s[0]).join('').slice(0, 2).toUpperCase();
}

function formatAmount(amt) {
  if (amt === null || amt === undefined || amt === '') return '';
  const n = Number(amt);
  if (Number.isNaN(n)) return String(amt);
  const rounded = Math.round(n * 100) / 100;
  const fracs = { 0.25: '¼', 0.33: '⅓', 0.5: '½', 0.67: '⅔', 0.75: '¾' };
  const whole = Math.floor(rounded);
  const rem = Math.round((rounded - whole) * 100) / 100;
  if (fracs[rem]) return whole > 0 ? `${whole} ${fracs[rem]}` : fracs[rem];
  return String(rounded);
}

function renderStars(avg) {
  const full = Math.round(avg || 0);
  let s = '';
  for (let i = 1; i <= 5; i++) s += i <= full ? '★' : '☆';
  return s;
}

function ratingStatsFor(recipeId) {
  const list = state.reviews.filter(r => r.recipe === recipeId);
  if (!list.length) return { avg: 0, count: 0 };
  const sum = list.reduce((a, b) => a + (b.rating || 0), 0);
  return { avg: sum / list.length, count: list.length };
}

function saveFor(recipeId) {
  return state.saves.find(s => s.recipe === recipeId) || null;
}

// --- API & Auth ---

async function api(path, opts = {}, retryAuth = true) {
  const headers = Object.assign({}, opts.headers || {});
  if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(API + path, Object.assign({}, opts, { headers, credentials: 'same-origin' }));
  if (res.status === 401 && retryAuth && state.refreshToken) {
    if (await tryRefresh()) return api(path, opts, false);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(data?.error?.message || ('HTTP ' + res.status));
  return data;
}

async function tryRefresh() {
  try {
    const res = await fetch(API + '/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: state.refreshToken }),
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('refresh failed');
    setSession(await res.json());
    return true;
  } catch {
    clearSession();
    return false;
  }
}

function setSession(res) {
  state.token = res.access_token || '';
  state.refreshToken = res.refresh_token || '';
  state.user = res.record || null;
  if (state.token) localStorage.setItem('br_token', state.token);
  if (state.refreshToken) localStorage.setItem('br_refresh', state.refreshToken);
  if (state.ws && state.ws.readyState === WebSocket.OPEN && state.token) {
    state.ws.send(JSON.stringify({ type: 'auth', id: 'auth', token: state.token }));
  }
}

function clearSession() {
  state.token = '';
  state.refreshToken = '';
  state.user = null;
  state.saves = [];
  localStorage.removeItem('br_token');
  localStorage.removeItem('br_refresh');
}

// --- Data Loaders ---

async function loadRecipes() {
  const qs = new URLSearchParams({ per_page: '200', expand: 'author' });
  const parts = [];
  if (state.search.trim()) parts.push(`title ~ '${state.search.trim().replace(/'/g, "\\'")}'`);
  if (state.category) parts.push(`category = '${state.category}'`);
  if (state.cuisine) parts.push(`cuisine = '${state.cuisine}'`);
  if (state.difficulty) parts.push(`difficulty = '${state.difficulty}'`);
  if (state.tag) parts.push(`tags = '${state.tag}'`);
  if (parts.length) qs.set('filter', parts.join(' && '));
  if (state.sort === 'quickest') qs.set('sort', 'prep_mins,cook_mins');
  else if (state.sort === 'alpha') qs.set('sort', 'title');
  else qs.set('sort', '-created_at');

  const res = await api('/c/recipes?' + qs.toString());
  state.recipes = res.items || [];
}

async function loadReviews() {
  const res = await api('/c/reviews?per_page=500&sort=-created_at&expand=author');
  state.reviews = res.items || [];
}

async function loadSaves() {
  if (!state.user) { state.saves = []; return; }
  const res = await api('/c/saves?per_page=200&expand=recipe');
  state.saves = res.items || [];
}

function connectWs() {
  if (state.ws) { try { state.ws.close(); } catch {} }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(proto + '//' + location.host + API + '/ws');
  state.ws = ws;
  ws.onopen = () => {
    state.wsLive = true;
    if (state.token) ws.send(JSON.stringify({ type: 'auth', id: 'auth', token: state.token }));
    ws.send(JSON.stringify({ type: 'subscribe', id: 'recipes', collection: 'recipes' }));
    ws.send(JSON.stringify({ type: 'subscribe', id: 'reviews', collection: 'reviews' }));
    render();
  };
  ws.onmessage = async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type !== 'event') return;
    if (msg.collection === 'recipes') { await loadRecipes(); render(); }
    if (msg.collection === 'reviews') { await loadReviews(); render(); }
  };
  ws.onclose = () => {
    state.wsLive = false;
    render();
    setTimeout(connectWs, 3000);
  };
}

// --- Cook Mode & Timers ---

async function setCookMode(on) {
  state.cookMode = on;
  if (on && navigator.wakeLock) {
    try { state.wakeLock = await navigator.wakeLock.request('screen'); } catch {}
  } else if (!on && state.wakeLock) {
    try { await state.wakeLock.release(); } catch {}
    state.wakeLock = null;
  }
  render();
}

function clearAllTimers() {
  for (const k of Object.keys(state.timers)) clearInterval(state.timers[k].intervalId);
  state.timers = {};
}

function toggleTimer(stepIdx, mins) {
  if (state.timers[stepIdx]) {
    clearInterval(state.timers[stepIdx].intervalId);
    delete state.timers[stepIdx];
    render();
    return;
  }
  const entry = { remainingSec: mins * 60, intervalId: null };
  entry.intervalId = setInterval(() => {
    entry.remainingSec--;
    if (entry.remainingSec <= 0) {
      clearInterval(entry.intervalId);
      delete state.timers[stepIdx];
      toast(`Step ${stepIdx + 1} timer finished!`, 'ok');
    }
    const badge = document.getElementById('timer-' + stepIdx);
    if (badge) badge.textContent = formatSec(entry.remainingSec);
    else render();
  }, 1000);
  state.timers[stepIdx] = entry;
  render();
}

function formatSec(sec) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

// --- Routing ---

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  if (h.startsWith('recipe/')) {
    const id = h.slice(7);
    if (state.recipeId !== id) {
      clearAllTimers();
      state.recipeId = id;
      state.scale = 1;
      state.checkedIngs = {};
      state.checkedSteps = {};
      state.reviewRating = 5;
      state.showReviewForm = false;
      state.cookMode = false;
    }
    state.route = 'recipe';
  } else if (h === 'saved') {
    state.route = 'saved';
  } else if (h === 'submit') {
    state.route = 'submit';
    if (!state.draft) state.draft = emptyDraft();
  } else if (h.startsWith('edit/')) {
    const id = h.slice(5);
    const rec = state.recipes.find(r => r.id === id);
    if (rec) {
      state.route = 'edit';
      state.recipeId = id;
      state.draft = JSON.parse(JSON.stringify(rec));
      state.draft.ingredients = state.draft.ingredients || [];
      state.draft.steps = state.draft.steps || [];
    } else {
      state.route = 'home';
    }
  } else {
    state.route = 'home';
  }
}

function go(hash) { location.hash = hash; }

function emptyDraft() {
  return {
    title: '', summary: '', cuisine: 'American', category: 'dinner', difficulty: 'easy',
    prep_mins: 10, cook_mins: 20, servings: 4, calories: 400, tags: [],
    ingredients: [{ amount: 1, unit: 'cup', item: '', note: '' }],
    steps: [{ text: '', timer_mins: 0 }],
  };
}

// --- Views ---

function renderHeader() {
  const userHtml = state.user
    ? `
      <div class="user-menu">
        ${state.user.avatar
          ? `<img class="avatar" src="${fileUrl('users', state.user.id, state.user.avatar, '64x64')}" alt="">`
          : `<span class="avatar">${esc(initials(state.user.name))}</span>`}
        <span style="font-weight:600;font-size:13px;">${esc(state.user.name)}</span>
        <button class="btn sm" id="btn-logout">Sign Out</button>
      </div>
    `
    : `<button class="btn primary sm" id="btn-signin">Sign In</button>`;

  return `
    <header class="header">
      <div class="header-inner">
        <div class="logo" id="logo-home">
          <span class="live-dot ${state.wsLive ? 'on' : ''}" title="${state.wsLive ? 'Live sync' : 'Connecting...'}"></span>
          BafRecipes
        </div>
        <nav class="nav">
          <button class="nav-btn ${state.route === 'home' ? 'active' : ''}" data-go="#/">Recipes</button>
          <button class="nav-btn ${state.route === 'saved' ? 'active' : ''}" data-go="#/saved">
            Saved ${state.saves.length ? `<span class="count-pill">${state.saves.length}</span>` : ''}
          </button>
          <button class="nav-btn ${state.route === 'submit' ? 'active' : ''}" id="btn-nav-submit">+ Add</button>
        </nav>
        ${userHtml}
      </div>
    </header>
  `;
}

function renderRecipeCard(r) {
  const st = ratingStatsFor(r.id);
  const totalMins = (r.prep_mins || 0) + (r.cook_mins || 0);
  const isSaved = !!saveFor(r.id);
  return `
    <article class="card" data-open-recipe="${esc(r.id)}">
      <div class="card-img-wrap">
        ${r.photo
          ? `<img src="${fileUrl('recipes', r.id, r.photo, '520x320')}" alt="${esc(r.title)}">`
          : `<span class="card-placeholder">🍲</span>`}
        ${r.cuisine ? `<span class="badge-tl">${esc(r.cuisine)}</span>` : ''}
        <button class="save-fab ${isSaved ? 'saved' : ''}" data-toggle-save="${esc(r.id)}" title="${isSaved ? 'Saved' : 'Save'}">${isSaved ? '♥' : '♡'}</button>
      </div>
      <div class="card-body">
        <div class="stars">
          <span>${renderStars(st.avg)}</span>
          <span class="dim">${st.count ? `${st.avg.toFixed(1)} (${st.count})` : 'New'}</span>
        </div>
        <h3 class="card-title">${esc(r.title)}</h3>
        <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;">
          ${(r.tags || []).slice(0, 3).map(t => `<span class="mini-tag">#${esc(t.replace('_', ' '))}</span>`).join('')}
        </div>
        <div class="card-foot">
          <span>⏱ ${totalMins}m · ${esc(r.difficulty || 'easy')}</span>
          <span>${esc(r.expand?.author?.name || '')}</span>
        </div>
      </div>
    </article>
  `;
}

function renderHome() {
  let list = [...state.recipes];
  if (state.sort === 'top_rated') {
    list.sort((a, b) => {
      const ra = ratingStatsFor(a.id), rb = ratingStatsFor(b.id);
      if (rb.avg !== ra.avg) return rb.avg - ra.avg;
      return rb.count - ra.count;
    });
  }

  return `
    <form class="filter-strip" id="search-form">
      <input type="text" id="f-search" placeholder="Search recipes..." value="${esc(state.search)}">
      <select id="f-cuisine">
        <option value="">All Cuisines</option>
        ${CUISINES.map(c => `<option value="${c}" ${state.cuisine === c ? 'selected' : ''}>${c}</option>`).join('')}
      </select>
      <select id="f-diff">
        <option value="">Difficulty</option>
        ${DIFFICULTIES.map(d => `<option value="${d}" ${state.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}
      </select>
      <select id="f-sort">
        <option value="top_rated" ${state.sort === 'top_rated' ? 'selected' : ''}>Top Rated</option>
        <option value="newest" ${state.sort === 'newest' ? 'selected' : ''}>Newest</option>
        <option value="quickest" ${state.sort === 'quickest' ? 'selected' : ''}>Quickest</option>
        <option value="alpha" ${state.sort === 'alpha' ? 'selected' : ''}>A → Z</option>
      </select>
      <button type="submit" class="btn primary">Go</button>
    </form>

    <div class="chip-bar">
      <button class="chip ${state.category === '' ? 'active' : ''}" data-cat="">All</button>
      ${CATEGORIES.map(c => `<button class="chip ${state.category === c.id ? 'active' : ''}" data-cat="${c.id}">${c.label}</button>`).join('')}
      <span style="width:1px;background:var(--border);margin:2px 4px;"></span>
      ${TAGS.map(t => `<button class="chip tag ${state.tag === t ? 'active' : ''}" data-tag="${state.tag === t ? '' : t}">#${t.replace('_', ' ')}</button>`).join('')}
    </div>

    ${list.length
      ? `<div class="grid">${list.map(renderRecipeCard).join('')}</div>`
      : `<div class="empty">No recipes match. Clear filters or run <code>./example/setup.sh</code>.</div>`}
  `;
}

function renderIngredientsList(r) {
  const ings = Array.isArray(r.ingredients) ? r.ingredients : [];
  return ings.map((ing, idx) => {
    const scaled = ing.amount !== '' && ing.amount !== undefined && ing.amount !== null
      ? formatAmount(Number(ing.amount) * state.scale)
      : '';
    const done = !!state.checkedIngs[idx];
    return `
      <div class="ing-item ${done ? 'done' : ''}" data-check-ing="${idx}">
        <input type="checkbox" ${done ? 'checked' : ''} style="width:auto;margin:0;">
        <span><b>${esc(scaled)} ${esc(ing.unit || '')}</b> ${esc(ing.item || '')}${ing.note ? `, <span style="opacity:0.7">${esc(ing.note)}</span>` : ''}</span>
      </div>
    `;
  }).join('') || '<div style="opacity:0.6">No ingredients listed.</div>';
}

function renderStepsList(r) {
  const steps = Array.isArray(r.steps) ? r.steps : [];
  return steps.map((step, idx) => {
    const text = typeof step === 'string' ? step : (step.text || '');
    const mins = typeof step === 'object' ? (step.timer_mins || 0) : 0;
    const done = !!state.checkedSteps[idx];
    const activeTimer = state.timers[idx];
    return `
      <div class="step-row ${done ? 'done' : ''}">
        <span class="step-num" data-check-step="${idx}" title="Mark step done">${done ? '✓' : idx + 1}</span>
        <div style="flex:1">${esc(text)}</div>
        ${mins > 0 ? `<button type="button" class="btn sm no-print ${activeTimer ? 'sage' : ''}" data-timer="${idx}" data-mins="${mins}">⏱ <span id="timer-${idx}">${activeTimer ? formatSec(activeTimer.remainingSec) : mins + 'm'}</span></button>` : ''}
      </div>
    `;
  }).join('') || '<div style="opacity:0.6">No steps listed.</div>';
}

function renderRecipeDetail() {
  const r = state.recipes.find(x => x.id === state.recipeId);
  if (!r) return `<div class="empty">Recipe not found. <a href="#/">Back</a></div>`;

  if (state.cookMode) {
    const scaledServings = Math.max(1, Math.round((r.servings || 2) * state.scale));
    return `
      <div class="cook-mode">
        <div class="cook-bar">
          <h2>${esc(r.title)} <span style="font-size:14px;opacity:0.7;font-family:var(--sans);font-weight:500;">· ${scaledServings} servings</span></h2>
          <div style="display:flex;gap:8px;align-items:center;">
            <div class="scaler">
              ${[0.5, 1, 2, 3].map(s => `<button type="button" class="${state.scale === s ? 'active' : ''}" data-scale="${s}">${s === 0.5 ? '½×' : s + '×'}</button>`).join('')}
            </div>
            <button class="btn sm primary" id="btn-exit-cook">Exit Cook Mode</button>
          </div>
        </div>
        <div class="cook-body">
          <div class="cook-panel"><h3 style="margin:0 0 10px;">Ingredients</h3>${renderIngredientsList(r)}</div>
          <div class="cook-panel"><h3 style="margin:0 0 10px;">Directions</h3>${renderStepsList(r)}</div>
        </div>
      </div>
    `;
  }

  const st = ratingStatsFor(r.id);
  const revs = state.reviews.filter(x => x.recipe === r.id);
  const madeItPhotos = revs.filter(x => x.made_it_photo);
  const myRev = state.user ? revs.find(x => x.author === state.user.id) : null;
  const saved = saveFor(r.id);
  const isOwner = state.user && r.author === state.user.id;
  const totalMins = (r.prep_mins || 0) + (r.cook_mins || 0);
  const scaledServings = Math.max(1, Math.round((r.servings || 2) * state.scale));

  return `
    <!-- Compact Header Card: Title, Thumbnail, Key Stats, and Actions in ~100px -->
    <div class="recipe-top">
      <div class="recipe-top-left">
        ${r.photo ? `<img class="recipe-thumb" id="btn-zoom-photo" src="${fileUrl('recipes', r.id, r.photo, '240x240')}" alt="${esc(r.title)}" title="Click for full photo">` : ''}
        <div>
          <h1>${esc(r.title)}</h1>
          <div class="meta-inline">
            <span class="stars">${renderStars(st.avg)} <span class="dim">${st.count ? `${st.avg.toFixed(1)} (${st.count})` : 'Unrated'}</span></span>
            <span>⏱ <b>${totalMins}m</b> (${r.prep_mins || 0}p / ${r.cook_mins || 0}c)</span>
            <span>🍽 <b>${scaledServings}</b></span>
            ${r.calories ? `<span>🔥 <b>${r.calories}</b> cal</span>` : ''}
            <span>${esc(r.cuisine || '')} · ${esc(r.difficulty || 'easy')}</span>
            <span>by <b>${esc(r.expand?.author?.name || 'Cook')}</b></span>
          </div>
        </div>
      </div>
      <div class="recipe-actions no-print">
        <button class="btn sm sage" id="btn-cook-mode">🍳 Cook Mode</button>
        ${saved
          ? `<select id="save-folder-select" style="width:auto;padding:4px 8px;">${FOLDERS.map(f => `<option value="${f}" ${saved.folder === f ? 'selected' : ''}>♥ ${f}</option>`).join('')}</select>
             <button class="btn sm danger" id="btn-unsave-detail">×</button>`
          : `<button class="btn sm primary" id="btn-save-detail">♡ Save</button>`}
        <button class="btn sm" onclick="window.print()">Print</button>
        ${isOwner ? `<button class="btn sm" data-go="#/edit/${esc(r.id)}">Edit</button><button class="btn sm danger" id="btn-delete-recipe">Del</button>` : ''}
      </div>
    </div>

    <!-- Immediate Above-the-Fold Split: Ingredients | Directions -->
    <div class="recipe-split">
      <section class="panel">
        <div class="panel-head">
          <h2>Ingredients</h2>
          <div class="scaler no-print" title="Scale yield">
            ${[0.5, 1, 2, 3].map(s => `<button type="button" class="${state.scale === s ? 'active' : ''}" data-scale="${s}">${s === 0.5 ? '½×' : s + '×'}</button>`).join('')}
          </div>
        </div>
        ${renderIngredientsList(r)}
      </section>

      <section class="panel">
        <div class="panel-head">
          <h2>Directions</h2>
          <span style="font-size:12px;color:var(--muted);">Tap step number to check off</span>
        </div>
        ${renderStepsList(r)}
      </section>
    </div>

    <!-- Compact Reviews & Community Photos Beneath -->
    <section class="panel reviews-panel no-print">
      <div class="panel-head">
        <h2>Reviews (${revs.length})</h2>
        <button class="btn sm primary" id="btn-toggle-review-form">${state.showReviewForm ? 'Hide Form' : (myRev ? 'Edit Your Review' : '+ Rate / Review')}</button>
      </div>

      ${madeItPhotos.length ? `
        <div class="photo-strip">
          ${madeItPhotos.map(x => `<a href="${fileUrl('reviews', x.id, x.made_it_photo)}" target="_blank"><img class="made-it-thumb" src="${fileUrl('reviews', x.id, x.made_it_photo, '200x200')}" alt="Made it"></a>`).join('')}
        </div>
      ` : ''}

      ${state.showReviewForm ? `
        <form id="review-form" style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:12px;margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <div class="star-picker" id="star-picker">
              ${[1, 2, 3, 4, 5].map(n => `<span data-star="${n}" class="${n <= (myRev && !state._pickedStar ? myRev.rating : state.reviewRating) ? 'on' : ''}">★</span>`).join('')}
            </div>
            <label style="display:inline-flex;align-items:center;gap:5px;margin:0;cursor:pointer;">
              <input type="checkbox" name="would_make_again" ${(myRev ? myRev.would_make_again : true) ? 'checked' : ''} style="width:auto;"> Would make again
            </label>
          </div>
          <div class="form-row"><textarea name="comment" rows="2" placeholder="Short review or tweak...">${esc(myRev?.comment || '')}</textarea></div>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <input type="file" name="made_it_photo" accept="image/*" style="flex:1;">
            <button type="submit" class="btn sm primary">${myRev ? 'Update' : 'Post'}</button>
          </div>
        </form>
      ` : ''}

      ${revs.map(rev => `
        <div class="review-item">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <div style="display:flex;align-items:center;gap:7px;">
              <b>${esc(rev.expand?.author?.name || 'Cook')}</b>
              <span class="stars">${renderStars(rev.rating)}</span>
              ${rev.would_make_again ? '<span class="mini-tag">Would make again</span>' : ''}
            </div>
            ${state.user && rev.author === state.user.id ? `<button class="btn sm danger" data-del-review="${esc(rev.id)}">Del</button>` : ''}
          </div>
          ${rev.comment ? `<div style="margin-top:4px;">${esc(rev.comment)}</div>` : ''}
          ${rev.made_it_photo ? `<a href="${fileUrl('reviews', rev.id, rev.made_it_photo)}" target="_blank"><img class="made-it-thumb" style="margin-top:6px;" src="${fileUrl('reviews', rev.id, rev.made_it_photo, '200x200')}" alt=""></a>` : ''}
        </div>
      `).join('') || '<div style="color:var(--muted);">No reviews yet.</div>'}
    </section>

    ${state.photoLightbox ? `
      <div class="modal-backdrop" id="lightbox-close">
        <img src="${esc(state.photoLightbox)}" style="max-width:92vw;max-height:88vh;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
      </div>
    ` : ''}
  `;
}

function renderSavedBox() {
  if (!state.user) {
    return `<div class="empty"><h2>Saved Recipe Box</h2><p>Sign in to save recipes into folders.</p><button class="btn primary" id="btn-signin-box">Sign In</button></div>`;
  }
  const filtered = state.savedFolder ? state.saves.filter(s => s.folder === state.savedFolder) : state.saves;
  const savedRecipes = filtered.map(s => s.expand?.recipe).filter(Boolean);
  const myAuthored = state.recipes.filter(r => r.author === state.user.id);

  return `
    <div class="chip-bar">
      <button class="chip ${state.savedFolder === '' ? 'active' : ''}" data-folder="">All Saved (${state.saves.length})</button>
      ${FOLDERS.map(f => `<button class="chip ${state.savedFolder === f ? 'active' : ''}" data-folder="${f}">${f} (${state.saves.filter(s => s.folder === f).length})</button>`).join('')}
    </div>
    ${savedRecipes.length
      ? `<div class="grid">${savedRecipes.map(renderRecipeCard).join('')}</div>`
      : `<div class="empty">No saved recipes here yet.</div>`}
    ${myAuthored.length ? `<h2 style="margin:28px 0 10px;font-family:var(--serif);font-size:20px;">Published by Me (${myAuthored.length})</h2><div class="grid">${myAuthored.map(renderRecipeCard).join('')}</div>` : ''}
  `;
}

function renderSubmitForm() {
  if (!state.user) {
    return `<div class="empty"><h2>Add a Recipe</h2><p>Sign in to publish recipes.</p><button class="btn primary" id="btn-signin-box">Sign In</button></div>`;
  }
  const d = state.draft || emptyDraft();
  const isEdit = state.route === 'edit';
  const tagSet = new Set(d.tags || []);

  return `
    <form class="panel" id="recipe-submit-form" style="max-width:860px;margin:0 auto;">
      <div class="panel-head">
        <h2>${isEdit ? 'Edit Recipe' : 'Add Recipe'}</h2>
        <button type="button" class="btn sm" data-go="${isEdit ? '#/recipe/' + esc(d.id) : '#/'}">Cancel</button>
      </div>
      <div class="grid-2 form-row">
        <div><label>Title *</label><input type="text" name="title" required value="${esc(d.title)}" placeholder="e.g. Weeknight Carbonara"></div>
        <div><label>Photo (optional)</label><input type="file" name="photo" accept="image/*"></div>
      </div>
      <div class="grid-4 form-row">
        <div><label>Cuisine</label><select name="cuisine">${CUISINES.map(c => `<option value="${c}" ${d.cuisine === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
        <div><label>Category</label><select name="category">${CATEGORIES.map(c => `<option value="${c.id}" ${d.category === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}</select></div>
        <div><label>Difficulty</label><select name="difficulty">${DIFFICULTIES.map(x => `<option value="${x}" ${d.difficulty === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div><label>Servings</label><input type="number" name="servings" min="1" value="${d.servings ?? 4}"></div>
      </div>
      <div class="grid-3 form-row">
        <div><label>Prep (min)</label><input type="number" name="prep_mins" min="0" value="${d.prep_mins ?? 10}"></div>
        <div><label>Cook (min)</label><input type="number" name="cook_mins" min="0" value="${d.cook_mins ?? 20}"></div>
        <div><label>Calories</label><input type="number" name="calories" min="0" value="${d.calories ?? 0}"></div>
      </div>
      <div class="form-row">
        <label>Tags</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${TAGS.map(t => `<label style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border:1px solid var(--border);border-radius:999px;background:var(--bg);cursor:pointer;margin:0;"><input type="checkbox" name="tag_cb" value="${t}" ${tagSet.has(t) ? 'checked' : ''} style="width:auto;margin:0;"> #${t.replace('_', ' ')}</label>`).join('')}
        </div>
      </div>

      <div class="form-row">
        <div class="panel-head" style="margin-bottom:6px;"><label style="margin:0;color:var(--text);">Ingredients</label><button type="button" class="btn sm" id="btn-add-ing">+ Row</button></div>
        ${(d.ingredients || []).map((ing, i) => `
          <div class="ing-edit-row">
            <input type="number" step="any" data-ing="${i}" data-k="amount" placeholder="Amt" value="${esc(ing.amount ?? '')}">
            <input type="text" data-ing="${i}" data-k="unit" placeholder="Unit" value="${esc(ing.unit || '')}">
            <input type="text" data-ing="${i}" data-k="item" placeholder="Ingredient *" value="${esc(ing.item || '')}">
            <input type="text" data-ing="${i}" data-k="note" placeholder="Prep note" value="${esc(ing.note || '')}">
            <button type="button" class="btn sm danger" data-del-ing="${i}">×</button>
          </div>
        `).join('')}
      </div>

      <div class="form-row">
        <div class="panel-head" style="margin-bottom:6px;"><label style="margin:0;color:var(--text);">Directions</label><button type="button" class="btn sm" id="btn-add-step">+ Step</button></div>
        ${(d.steps || []).map((st, i) => `
          <div class="step-edit-row">
            <textarea rows="2" data-step="${i}" data-k="text" placeholder="Step ${i + 1}...">${esc(typeof st === 'string' ? st : (st.text || ''))}</textarea>
            <input type="number" min="0" data-step="${i}" data-k="timer_mins" placeholder="Timer (m)" value="${esc(typeof st === 'object' ? (st.timer_mins || '') : '')}">
            <button type="button" class="btn sm danger" data-del-step="${i}">×</button>
          </div>
        `).join('')}
      </div>

      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="submit" class="btn primary">${isEdit ? 'Save Changes' : 'Publish'}</button>
      </div>
    </form>
  `;
}

function renderAuthModal() {
  if (!state.authModal) return '';
  const isReg = state.authModal === 'register';
  return `
    <div class="modal-backdrop">
      <form class="modal" id="auth-form">
        <div class="modal-head">
          <h2>${isReg ? 'Create Account' : 'Sign In'}</h2>
          <button type="button" class="btn sm" id="btn-close-auth">Close</button>
        </div>
        <div class="modal-body">
          ${isReg ? `<div class="form-row"><label>Name *</label><input type="text" name="name" required placeholder="Chef Alex"></div>` : ''}
          <div class="form-row"><label>Email</label><input type="email" name="email" required value="${isReg ? '' : 'chef@recipes.local'}"></div>
          <div class="form-row"><label>Password</label><input type="password" name="password" required minlength="8" value="${isReg ? '' : 'chefpassword123'}"></div>
          ${isReg ? `<div class="form-row"><label>Avatar (optional)</label><input type="file" name="avatar" accept="image/*"></div>` : ''}
          <div style="font-size:12.5px;color:var(--muted);">
            ${isReg ? 'Have an account? <a href="#" id="switch-auth">Sign in</a>' : 'New here? <a href="#" id="switch-auth">Register</a>'}
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" id="btn-close-auth-2">Cancel</button>
          <button type="submit" class="btn primary">${isReg ? 'Join' : 'Sign In'}</button>
        </div>
      </form>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  let page = '';
  if (state.route === 'recipe') page = renderRecipeDetail();
  else if (state.route === 'saved') page = renderSavedBox();
  else if (state.route === 'submit' || state.route === 'edit') page = renderSubmitForm();
  else page = renderHome();

  root.innerHTML = `${state.cookMode ? '' : renderHeader()}<main class="container">${page}</main>${renderAuthModal()}`;
  wireEvents();
}

function requireAuth() {
  if (state.user) return true;
  state.authModal = 'login';
  render();
  return false;
}

async function toggleSave(recipeId, folder = 'Favorites') {
  if (!requireAuth()) return;
  const existing = saveFor(recipeId);
  try {
    if (existing) {
      await api('/c/saves/' + encodeURIComponent(existing.id), { method: 'DELETE' });
      toast('Removed from Saved');
    } else {
      await api('/c/saves', { method: 'POST', body: JSON.stringify({ recipe: recipeId, user: state.user.id, folder }) });
      toast('Saved ♥');
    }
    await loadSaves();
    render();
  } catch (err) { toast(err.message, 'err'); }
}

function wireEvents() {
  document.getElementById('logo-home')?.addEventListener('click', () => go('#/'));
  document.querySelectorAll('[data-go]').forEach(el => el.onclick = () => go(el.dataset.go));
  document.getElementById('btn-nav-submit')?.addEventListener('click', () => { state.draft = emptyDraft(); go('#/submit'); });
  document.getElementById('btn-signin')?.addEventListener('click', () => { state.authModal = 'login'; render(); });
  document.getElementById('btn-signin-box')?.addEventListener('click', () => { state.authModal = 'login'; render(); });
  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try { await api('/auth/logout', { method: 'POST', body: JSON.stringify({ refresh_token: state.refreshToken }) }); } catch {}
    clearSession();
    toast('Signed out');
    render();
  });

  document.getElementById('search-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    state.search = document.getElementById('f-search').value;
    state.cuisine = document.getElementById('f-cuisine').value;
    state.difficulty = document.getElementById('f-diff').value;
    state.sort = document.getElementById('f-sort').value;
    await loadRecipes();
    render();
  });
  document.querySelectorAll('[data-cat]').forEach(b => b.onclick = async () => {
    state.category = b.dataset.cat; await loadRecipes(); render();
  });
  document.querySelectorAll('[data-tag]').forEach(b => b.onclick = async () => {
    state.tag = b.dataset.tag; await loadRecipes(); render();
  });
  document.querySelectorAll('[data-folder]').forEach(b => b.onclick = () => {
    state.savedFolder = b.dataset.folder; render();
  });

  document.querySelectorAll('[data-open-recipe]').forEach(el => {
    el.onclick = (e) => {
      if (e.target.closest('[data-toggle-save]')) return;
      go('#/recipe/' + el.dataset.openRecipe);
    };
  });
  document.querySelectorAll('[data-toggle-save]').forEach(btn => {
    btn.onclick = (e) => { e.stopPropagation(); toggleSave(btn.dataset.toggleSave); };
  });

  // Detail page
  document.getElementById('btn-cook-mode')?.addEventListener('click', () => setCookMode(true));
  document.getElementById('btn-exit-cook')?.addEventListener('click', () => setCookMode(false));
  document.getElementById('btn-zoom-photo')?.addEventListener('click', () => {
    const r = state.recipes.find(x => x.id === state.recipeId);
    if (r?.photo) { state.photoLightbox = fileUrl('recipes', r.id, r.photo); render(); }
  });
  document.getElementById('lightbox-close')?.addEventListener('click', () => { state.photoLightbox = ''; render(); });
  document.getElementById('btn-save-detail')?.addEventListener('click', () => toggleSave(state.recipeId, 'Favorites'));
  document.getElementById('btn-unsave-detail')?.addEventListener('click', () => toggleSave(state.recipeId));
  document.getElementById('save-folder-select')?.addEventListener('change', async (e) => {
    const saved = saveFor(state.recipeId);
    if (!saved) return;
    await api('/c/saves/' + encodeURIComponent(saved.id), { method: 'PATCH', body: JSON.stringify({ folder: e.target.value }) });
    toast('Moved to ' + e.target.value);
    await loadSaves();
    render();
  });
  document.getElementById('btn-delete-recipe')?.addEventListener('click', async () => {
    if (!confirm('Delete this recipe?')) return;
    await api('/c/recipes/' + encodeURIComponent(state.recipeId), { method: 'DELETE' });
    toast('Deleted');
    await loadRecipes();
    go('#/');
  });
  document.querySelectorAll('[data-scale]').forEach(b => b.onclick = () => { state.scale = Number(b.dataset.scale); render(); });
  document.querySelectorAll('[data-check-ing]').forEach(row => row.onclick = () => {
    const k = row.dataset.checkIng; state.checkedIngs[k] = !state.checkedIngs[k]; render();
  });
  document.querySelectorAll('[data-check-step]').forEach(el => el.onclick = () => {
    const k = el.dataset.checkStep; state.checkedSteps[k] = !state.checkedSteps[k]; render();
  });
  document.querySelectorAll('[data-timer]').forEach(btn => btn.onclick = () => {
    toggleTimer(Number(btn.dataset.timer), Number(btn.dataset.mins));
  });

  // Reviews
  document.getElementById('btn-toggle-review-form')?.addEventListener('click', () => {
    if (!state.showReviewForm && !requireAuth()) return;
    state.showReviewForm = !state.showReviewForm;
    render();
  });
  document.querySelectorAll('#star-picker [data-star]').forEach(sp => sp.onclick = () => {
    state.reviewRating = Number(sp.dataset.star); state._pickedStar = true; render();
  });
  document.getElementById('review-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!requireAuth()) return;
    const form = e.target;
    const existing = state.reviews.find(x => x.recipe === state.recipeId && x.author === state.user.id);
    const rating = state._pickedStar ? state.reviewRating : (existing ? existing.rating : state.reviewRating);
    const payload = {
      recipe: state.recipeId,
      author: state.user.id,
      rating,
      comment: form.elements['comment'].value.trim(),
      would_make_again: form.elements['would_make_again'].checked,
    };
    const photo = form.elements['made_it_photo']?.files?.[0];
    const path = existing ? '/c/reviews/' + encodeURIComponent(existing.id) : '/c/reviews';
    const method = existing ? 'PATCH' : 'POST';
    try {
      if (photo) {
        const fd = new FormData();
        fd.append('_json', JSON.stringify(payload));
        fd.append('made_it_photo', photo);
        await api(path, { method, body: fd });
      } else {
        await api(path, { method, body: JSON.stringify(payload) });
      }
      state._pickedStar = false;
      state.showReviewForm = false;
      toast(existing ? 'Review updated' : 'Review posted');
      await loadReviews();
      render();
    } catch (err) { toast(err.message, 'err'); }
  });
  document.querySelectorAll('[data-del-review]').forEach(btn => btn.onclick = async () => {
    await api('/c/reviews/' + encodeURIComponent(btn.dataset.delReview), { method: 'DELETE' });
    toast('Review deleted');
    await loadReviews();
    render();
  });

  // Submit/Edit form
  const subForm = document.getElementById('recipe-submit-form');
  if (subForm) {
    const syncDraft = () => {
      const d = state.draft;
      d.title = subForm.elements['title'].value;
      d.cuisine = subForm.elements['cuisine'].value;
      d.category = subForm.elements['category'].value;
      d.difficulty = subForm.elements['difficulty'].value;
      d.prep_mins = Number(subForm.elements['prep_mins'].value || 0);
      d.cook_mins = Number(subForm.elements['cook_mins'].value || 0);
      d.servings = Number(subForm.elements['servings'].value || 1);
      d.calories = Number(subForm.elements['calories'].value || 0);
      d.tags = Array.from(subForm.querySelectorAll('input[name="tag_cb"]:checked')).map(c => c.value);
      subForm.querySelectorAll('[data-ing]').forEach(el => {
        const i = Number(el.dataset.ing);
        if (!d.ingredients[i]) return;
        d.ingredients[i][el.dataset.k] = el.dataset.k === 'amount' && el.value !== '' ? Number(el.value) : el.value;
      });
      subForm.querySelectorAll('[data-step]').forEach(el => {
        const i = Number(el.dataset.step);
        if (typeof d.steps[i] === 'string') d.steps[i] = { text: d.steps[i], timer_mins: 0 };
        if (!d.steps[i]) return;
        d.steps[i][el.dataset.k] = el.dataset.k === 'timer_mins' ? Number(el.value || 0) : el.value;
      });
    };
    document.getElementById('btn-add-ing')?.addEventListener('click', () => {
      syncDraft(); state.draft.ingredients.push({ amount: '', unit: '', item: '', note: '' }); render();
    });
    document.querySelectorAll('[data-del-ing]').forEach(b => b.onclick = () => {
      syncDraft(); state.draft.ingredients.splice(Number(b.dataset.delIng), 1); render();
    });
    document.getElementById('btn-add-step')?.addEventListener('click', () => {
      syncDraft(); state.draft.steps.push({ text: '', timer_mins: 0 }); render();
    });
    document.querySelectorAll('[data-del-step]').forEach(b => b.onclick = () => {
      syncDraft(); state.draft.steps.splice(Number(b.dataset.delStep), 1); render();
    });

    subForm.onsubmit = async (e) => {
      e.preventDefault();
      syncDraft();
      const d = state.draft;
      const payload = {
        title: d.title.trim(),
        summary: '',
        cuisine: d.cuisine,
        category: d.category,
        difficulty: d.difficulty,
        prep_mins: d.prep_mins,
        cook_mins: d.cook_mins,
        servings: d.servings,
        calories: d.calories,
        tags: d.tags,
        ingredients: d.ingredients.filter(x => x.item && x.item.trim()),
        steps: d.steps.filter(x => (typeof x === 'string' ? x : x.text || '').trim()),
        author: state.user.id,
      };
      const photo = subForm.elements['photo']?.files?.[0];
      const isEdit = state.route === 'edit';
      const path = isEdit ? '/c/recipes/' + encodeURIComponent(d.id) : '/c/recipes';
      const method = isEdit ? 'PATCH' : 'POST';
      try {
        let savedRec;
        if (photo) {
          const fd = new FormData();
          fd.append('_json', JSON.stringify(payload));
          fd.append('photo', photo);
          savedRec = await api(path, { method, body: fd });
        } else {
          savedRec = await api(path, { method, body: JSON.stringify(payload) });
        }
        state.draft = null;
        toast(isEdit ? 'Recipe updated' : 'Recipe published');
        await loadRecipes();
        go('#/recipe/' + savedRec.id);
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  const closeAuth = () => { state.authModal = null; render(); };
  document.getElementById('btn-close-auth')?.addEventListener('click', closeAuth);
  document.getElementById('btn-close-auth-2')?.addEventListener('click', closeAuth);
  document.getElementById('switch-auth')?.addEventListener('click', (e) => {
    e.preventDefault();
    state.authModal = state.authModal === 'login' ? 'register' : 'login';
    render();
  });
  document.getElementById('auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    try {
      if (state.authModal === 'register') {
        const av = form.elements['avatar']?.files?.[0];
        if (av) {
          const mfd = new FormData();
          mfd.append('_json', JSON.stringify({ name: fd.get('name'), email: fd.get('email'), password: fd.get('password') }));
          mfd.append('avatar', av);
          await api('/auth/users/register', { method: 'POST', body: mfd });
        } else {
          await api('/auth/users/register', { method: 'POST', body: JSON.stringify({ name: fd.get('name'), email: fd.get('email'), password: fd.get('password') }) });
        }
      }
      const res = await api('/auth/users/login', { method: 'POST', body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }) });
      setSession(res);
      state.authModal = null;
      await loadSaves();
      toast('Welcome, ' + (res.record?.name || res.record?.email) + '!');
      render();
    } catch (err) { toast(err.message, 'err'); }
  });
}

window.addEventListener('hashchange', () => { parseHash(); render(); });

async function boot() {
  if (state.token) {
    try {
      const me = await api('/auth/me');
      if (me && !me.is_admin && me.record) state.user = me.record;
    } catch { clearSession(); }
  }
  try {
    await Promise.all([loadRecipes(), loadReviews(), loadSaves()]);
  } catch (err) {
    toast('Run ./example/setup.sh first: ' + err.message, 'err');
  }
  parseHash();
  connectWs();
  render();
}

boot();
