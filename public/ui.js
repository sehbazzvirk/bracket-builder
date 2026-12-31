// Small shared helpers: escaping, saved links, API calls, dialogs and messages.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const $ = (sel, root = document) => root.querySelector(sel);

// ---- What this browser remembers. Losing it only loses convenience, never tournament data. ----
const PREFIX = 'bracket:';
export function recall(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem(PREFIX + key)) ?? fallback; } catch { return fallback; }
}
export function remember(key, value) {
  try {
    if (value === null) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* private browsing or full storage */ }
}
// Kept in memory too, so the page still works where storage is blocked.
const known = recall('tournaments', {});
export function rememberTournament(id, changes) {
  known[id] = { ...known[id], ...changes };
  remember('tournaments', { ...recall('tournaments', {}), [id]: known[id] });
}
export const tournamentMemory = (id) => known[id] || {};
export const allTournaments = () => known;
export function forgetTournament(id) {
  delete known[id];
  const all = recall('tournaments', {});
  delete all[id];
  remember('tournaments', all);
}

// ---- Server ----
export async function call(method, path, { id, data } = {}) {
  const mine = id ? tournamentMemory(id) : {};
  const headers = {};
  if (data) headers['content-type'] = 'application/json';
  if (mine.admin) headers['x-admin'] = mine.admin;
  if (mine.access) headers['x-access'] = mine.access;
  if (mine.player) headers['x-player'] = mine.player;
  let res;
  try {
    res = await fetch(`/api/${path}`, { method, headers, body: data ? JSON.stringify(data) : undefined });
  } catch {
    throw Object.assign(new Error('You seem to be offline. Nothing was saved. Try again once you are connected.'), { offline: true });
  }
  const out = await res.json().catch(() => ({ error: 'The server gave an unexpected answer. Try again in a minute.' }));
  if (!res.ok) throw Object.assign(new Error(out.error), out, { status: res.status });
  return out;
}

/** Stretch the password here, so the server only ever receives a derived value. */
export async function passwordProof(id, password) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(`bracket|${id}`), iterations: 210_000 }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function newId() {
  const abc = '23456789abcdefghjkmnpqrstuvwxyz';
  let out = '';
  while (out.length < 10) for (const b of crypto.getRandomValues(new Uint8Array(10))) if (b < 248 && out.length < 10) out += abc[b % 31];
  return out;
}

// ---- Messages and dialogs ----
let toastTimer;
export function toast(message, action) {
  let box = $('#toast');
  if (!box) { box = document.createElement('div'); box.id = 'toast'; box.setAttribute('role', 'status'); document.body.append(box); }
  box.innerHTML = `<span>${esc(message)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) $('button', box).onclick = () => { box.classList.remove('show'); action.run(); };
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), action ? 7000 : 4500);
}

/** Opens a dialog. `setup(dialog, close)` wires it up. Resolves with whatever is passed to close. */
export function openDialog(html, setup) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.innerHTML = html;
    document.body.append(d);
    let answer = null;
    const close = (value) => { answer = value; d.close(); };
    d.addEventListener('close', () => { d.remove(); resolve(answer); });
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) close(null); });
    setup?.(d, close);
    d.showModal();
  });
}

export const confirmDialog = (title, message, yes, danger = false) => openDialog(
  `<h2>${esc(title)}</h2><p>${esc(message)}</p><div class="row end"><button type="button" class="btn" data-close>Cancel</button>
   <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-yes>${esc(yes)}</button></div>`,
  (d, close) => { $('[data-yes]', d).onclick = () => close(true); },
);

export async function copy(value, label) {
  try { await navigator.clipboard.writeText(value); toast(`${label} copied.`); } catch {
    openDialog(`<h2>${esc(label)}</h2><p>Copy this link:</p><input readonly value="${esc(value)}"><div class="row end"><button type="button" class="btn" data-close>Close</button></div>`, (d) => { $('input', d).onfocus = (e) => e.target.select(); });
  }
}

export const when = (ms) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const thumb = (item) => (item?.image ? `<img class="thumb" src="${esc(item.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '');
