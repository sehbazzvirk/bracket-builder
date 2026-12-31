// Cloudflare Worker: JSON API, page shell for tournament links, robots.txt and sitemap.xml.
// Everything else in /public is served straight from Cloudflare's static hosting.
import { compute, checkResult, checkSetup, cleanPicks } from '../public/engine.js';
import { SCHEMA } from './schema.js';

const MAX_BODY = 1_000_000;
const VISIBILITY = ['public', 'after', 'private'];

class Fail extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
function randomId(length) {
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length))) {
      if (b < 248 && out.length < length) out += ALPHABET[b % 31]; // 248 = 31 * 8, avoids bias
    }
  }
  return out;
}

async function sha(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const text = (v, max, label, required = false) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new Fail(400, `${label} is required.`);
  if (s.length > max) throw new Fail(400, `${label} can be up to ${max} characters.`);
  return s;
};

async function body(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY) throw new Fail(413, 'That is too much data. Try a smaller catalogue.');
  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new Fail(413, 'That is too much data. Try a smaller catalogue.');
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* falls through */ }
  throw new Fail(400, 'The request could not be read.');
}

/** Counts attempts per visitor in a time window. The address is stored only as a hash. */
async function limit(db, request, kind, max, minutes) {
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const windowId = Math.floor(Date.now() / (minutes * 60_000));
  const key = await sha(`${kind}|${ip}|${windowId}`);
  const row = await db.prepare(
    `INSERT INTO rate_limits (key, hits, expires_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET hits = hits + 1 RETURNING hits`,
  ).bind(key, (windowId + 1) * minutes * 60_000).first();
  if (row.hits === 1) await db.prepare('DELETE FROM rate_limits WHERE expires_at < ?').bind(Date.now()).run();
  if (row.hits > max) throw new Fail(429, `Too many tries. Wait up to ${minutes} minutes and try again.`);
}

function cleanSetup(input) {
  const items = (Array.isArray(input.items) ? input.items : []).map((i) => {
    const item = { id: text(i?.id, 24, 'Item id', true), name: text(i?.name, 120, 'Item name', true) };
    if (!/^[\w-]+$/.test(item.id) || item.id === 'draw') throw new Fail(400, 'An item has an invalid id.');
    if (i.category) item.category = text(i.category, 80, 'Category');
    if (i.note) item.note = text(i.note, 300, 'Description');
    if (i.image && /^https:\/\//i.test(i.image)) item.image = text(i.image, 1000, 'Image link');
    return item;
  });
  const errors = checkSetup(items, input.config);
  if (errors.length) throw new Fail(400, errors[0], { errors });
  const c = input.config;
  const config = {
    groupMode: c.groupMode,
    draws: !!c.draws,
    points: { win: c.points.win, draw: c.points.draw, loss: c.points.loss },
    tiebreakers: [...c.tiebreakers],
    groups: c.groups.map((g) => ({ name: g.name.trim(), items: [...g.items] })),
    playoff: {
      third: !!c.playoff.third,
      slots: c.playoff.slots.map((s) => (s.t === 'g' ? { t: 'g', g: s.g, p: s.p } : s.t === 'i' ? { t: 'i', id: s.id } : { t: 'bye' })),
    },
  };
  return { items, config };
}

/** The browser stretches the password before sending it, so the server never sees the original. */
async function passwordColumns(proof) {
  if (!proof) return { hash: null, token: null };
  if (!/^[0-9a-f]{64}$/.test(proof)) throw new Fail(400, 'The password could not be read.');
  return { hash: await sha(`pw|${proof}`), token: randomId(32) };
}

function readSettings(input) {
  if (!VISIBILITY.includes(input.forecastVisibility)) throw new Fail(400, 'Choose who can see forecasts.');
  if (!['everyone', 'admin'].includes(input.resultsBy)) throw new Fail(400, 'Choose who can enter results.');
  return {
    name: text(input.name, 100, 'The tournament name', true),
    description: text(input.description, 500, 'The description'),
    resultsBy: input.resultsBy,
    forecastVisibility: input.forecastVisibility,
  };
}

async function createTournament(request, db) {
  await limit(db, request, 'create', 30, 60);
  const input = await body(request);
  const s = readSettings(input);
  const { items, config } = cleanSetup(input);
  const id = /^[2-9a-hjkmnp-z]{10}$/.test(input.id || '') ? input.id : randomId(10);
  const adminKey = randomId(32);
  const pw = await passwordColumns(input.passwordProof);
  const now = Date.now();
  const made = await db.prepare(
    `INSERT INTO tournaments (id, name, description, items, config, results_by, forecast_visibility, admin_hash,
       password_hash, access_token, locked, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?) ON CONFLICT(id) DO NOTHING`,
  ).bind(id, s.name, s.description, JSON.stringify(items), JSON.stringify(config), s.resultsBy, s.forecastVisibility,
    await sha(adminKey), pw.hash, pw.token, now, now).run();
  if (!made.meta.changes) throw new Fail(409, 'That link is taken. Try again.');
  return json({ id, adminKey, accessToken: pw.token }, 201);
}

async function load(db, id) {
  const row = await db.prepare('SELECT * FROM tournaments WHERE id = ?').bind(id).first();
  if (!row) throw new Fail(404, 'No tournament lives at this link. Check that you copied all of it.');
  return row;
}

async function identify(request, db, row) {
  const h = (n) => request.headers.get(n) || '';
  const isAdmin = !!h('x-admin') && same(await sha(h('x-admin')), row.admin_hash);
  if (row.password_hash && !isAdmin && !same(h('x-access'), row.access_token)) throw new Fail(401, 'This tournament is password protected.', { locked: true });
  const token = h('x-player');
  const player = token
    ? await db.prepare('SELECT id, name FROM players WHERE tournament_id = ? AND token_hash = ?').bind(row.id, await sha(token)).first()
    : null;
  return { isAdmin, player };
}

const toTournament = (row) => ({ id: row.id, items: JSON.parse(row.items), config: JSON.parse(row.config) });

async function loadResults(db, id) {
  const { results } = await db.prepare('SELECT key, value FROM results WHERE tournament_id = ?').bind(id).all();
  return Object.fromEntries(results.map((r) => [r.key, JSON.parse(r.value)]));
}

async function view(request, db, row, url) {
  const who = await identify(request, db, row);
  if (url.searchParams.get('v') === String(row.version)) return json({ unchanged: true });
  const t = toTournament(row);
  const [results, forecasts, events] = await Promise.all([
    loadResults(db, row.id),
    db.prepare(`SELECT f.id, f.player_id, p.name AS player, f.base, f.picks, f.created_at FROM forecasts f
      JOIN players p ON p.id = f.player_id WHERE f.tournament_id = ? ORDER BY f.created_at`).bind(row.id).all(),
    db.prepare('SELECT at, who, action, key, value FROM events WHERE tournament_id = ? ORDER BY id DESC LIMIT 100').bind(row.id).all(),
  ]);
  const open = row.forecast_visibility === 'public' || (row.forecast_visibility === 'after' && compute(t, results).complete);
  const all = forecasts.results;
  const visible = all.filter((f) => open || f.player_id === who.player?.id);
  return json({
    ...t,
    name: row.name, description: row.description, version: row.version, createdAt: row.created_at,
    resultsBy: row.results_by, forecastVisibility: row.forecast_visibility, locked: !!row.locked, hasPassword: !!row.password_hash,
    isAdmin: who.isAdmin, player: who.player, results,
    forecasts: visible.map((f) => ({
      id: f.id, player: f.player, mine: f.player_id === who.player?.id, createdAt: f.created_at,
      base: JSON.parse(f.base), picks: JSON.parse(f.picks),
    })),
    hiddenForecasts: all.length - visible.length,
    events: events.results.map((e) => ({ ...e, value: JSON.parse(e.value) })),
  });
}

async function unlock(request, db, row) {
  await limit(db, request, `unlock:${row.id}`, 15, 10);
  const { passwordProof } = await body(request);
  if (!row.password_hash) return json({ accessToken: '' });
  if (typeof passwordProof !== 'string' || !same(await sha(`pw|${passwordProof}`), row.password_hash)) throw new Fail(403, 'That password is not right. Check it with whoever shared the link.');
  return json({ accessToken: row.access_token });
}

async function join(request, db, row) {
  await identify(request, db, row);
  await limit(db, request, 'join', 60, 60);
  const name = text((await body(request)).name, 40, 'Your name', true);
  const id = randomId(12), token = randomId(32);
  const made = await db.prepare(
    'INSERT INTO players (id, tournament_id, name, name_key, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
  ).bind(id, row.id, name, name.toLowerCase(), await sha(token), Date.now()).run();
  if (!made.meta.changes) throw new Fail(409, `Someone is already playing as ${name}. Pick another name, or open your personal link if that is you.`);
  return json({ id, name, token }, 201);
}

async function saveResult(request, db, first) {
  const input = await body(request);
  const key = text(input.key, 40, 'Result', true);
  const value = input.value ?? null;
  let row = first;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) row = await load(db, first.id);
    const who = await identify(request, db, row);
    if (row.results_by === 'admin' && !who.isAdmin) throw new Fail(403, 'Only the admin enters results in this tournament.');
    if (!who.isAdmin && !who.player) throw new Fail(403, 'Add your name first.', { needName: true });
    if (row.locked) throw new Fail(403, 'The admin has locked the results.');
    const t = toTournament(row);
    const results = await loadResults(db, row.id);
    const before = results[key] ?? null;
    if (JSON.stringify(before) !== JSON.stringify(input.expect ?? null)) throw new Fail(409, 'Someone else just changed this result. You are now seeing the latest version.', { refresh: true });
    const problem = checkResult(t, results, key, value);
    if (problem) throw new Fail(400, problem);

    const next = { ...results, [key]: value };
    if (value === null) delete next[key];
    // Clearing one stale result can make a later one stale too, so repeat until settled.
    const removed = [];
    for (let stale; (stale = compute(t, next).stale).length;) for (const k of stale) { delete next[k]; removed.push(k); }

    // Every statement checks the version, so two people saving at once can never mix their changes.
    const guard = '(SELECT version FROM tournaments WHERE id = ?) = ?';
    const g = [row.id, row.version];
    const name = who.player?.name || 'Admin';
    const now = Date.now();
    const batch = [
      value === null
        ? db.prepare(`DELETE FROM results WHERE tournament_id = ? AND key = ? AND ${guard}`).bind(row.id, key, ...g)
        : db.prepare(`INSERT INTO results (tournament_id, key, value, updated_by, updated_at) SELECT ?, ?, ?, ?, ? WHERE ${guard}
            ON CONFLICT(tournament_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
          .bind(row.id, key, JSON.stringify(value), name, now, ...g),
      db.prepare(`INSERT INTO events (tournament_id, at, who, action, key, value) SELECT ?, ?, ?, ?, ?, ? WHERE ${guard}`)
        .bind(row.id, now, name, value === null ? 'clear' : before === null ? 'set' : 'change', key, JSON.stringify(value), ...g),
    ];
    if (removed.length) {
      batch.push(db.prepare(`DELETE FROM results WHERE tournament_id = ? AND key IN (SELECT value FROM json_each(?)) AND ${guard}`)
        .bind(row.id, JSON.stringify(removed), ...g));
    }
    batch.push(db.prepare('UPDATE tournaments SET version = version + 1, updated_at = ? WHERE id = ? AND version = ?').bind(now, ...g));
    const done = await db.batch(batch);
    if (done.at(-1).meta.changes) return json({ ok: true, cleared: removed.length });
  }
  throw new Fail(409, 'Lots of results are coming in at once. Try again.', { refresh: true });
}

const bump = (db, id) => db.prepare('UPDATE tournaments SET version = version + 1, updated_at = ? WHERE id = ?').bind(Date.now(), id);

async function saveForecast(request, db, row) {
  const who = await identify(request, db, row);
  if (!who.player) throw new Fail(403, 'Add your name first.', { needName: true });
  await limit(db, request, 'forecast', 60, 60);
  const input = await body(request);
  if (input.picks === null || typeof input.picks !== 'object') throw new Fail(400, 'The forecast could not be read.');
  const t = toTournament(row);
  const base = await loadResults(db, row.id);
  const now = compute(t, base);
  if (now.complete) throw new Fail(409, 'The tournament has finished, so there is nothing left to forecast.', { refresh: true });
  const picks = cleanPicks(t, base, input.picks);
  if (!compute(t, base, picks).filled) throw new Fail(409, 'A new result came in and changed your bracket. Fill in the gaps and save again.', { refresh: true });
  const count = await db.prepare('SELECT COUNT(*) AS n FROM forecasts WHERE player_id = ?').bind(who.player.id).first();
  if (count.n >= 20) throw new Fail(400, 'You can keep up to 20 forecasts. Delete one first.');
  const id = randomId(12);
  await db.batch([
    db.prepare('INSERT INTO forecasts (id, tournament_id, player_id, base, picks, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, row.id, who.player.id, JSON.stringify(base), JSON.stringify(picks), Date.now()),
    bump(db, row.id),
  ]);
  return json({ id }, 201);
}

async function deleteForecast(request, db, row, id) {
  const who = await identify(request, db, row);
  const done = await db.prepare('DELETE FROM forecasts WHERE id = ? AND tournament_id = ? AND player_id = ?')
    .bind(id, row.id, who.player?.id || '').run();
  if (!done.meta.changes) throw new Fail(404, 'That forecast is not yours or is already gone.');
  await bump(db, row.id).run();
  return json({ ok: true });
}

async function admin(request, db, row, action) {
  const who = await identify(request, db, row);
  if (!who.isAdmin) throw new Fail(403, 'Only the admin can do this. Open your admin link first.');
  if (action === 'delete') {
    await db.batch(['results', 'forecasts', 'events', 'players'].map((x) => db.prepare(`DELETE FROM ${x} WHERE tournament_id = ?`).bind(row.id))
      .concat(db.prepare('DELETE FROM tournaments WHERE id = ?').bind(row.id)));
    return json({ ok: true });
  }
  const input = await body(request);
  if (action === 'settings') {
    const s = readSettings(input);
    let { password_hash: hash, access_token: token } = row;
    if (input.passwordProof !== undefined) ({ hash, token } = await passwordColumns(input.passwordProof));
    await db.prepare(
      `UPDATE tournaments SET name = ?, description = ?, results_by = ?, forecast_visibility = ?, locked = ?, password_hash = ?,
       access_token = ?, version = version + 1, updated_at = ? WHERE id = ?`,
    ).bind(s.name, s.description, s.resultsBy, s.forecastVisibility, input.locked ? 1 : 0, hash, token, Date.now(), row.id).run();
    return json({ ok: true, accessToken: token });
  }
  // Changing the structure would make existing results and forecasts meaningless, so it clears them.
  const { items, config } = cleanSetup(input);
  const n = await db.prepare(
    'SELECT (SELECT COUNT(*) FROM results WHERE tournament_id = ?1) + (SELECT COUNT(*) FROM forecasts WHERE tournament_id = ?1) AS n',
  ).bind(row.id).first();
  if (n.n && !input.reset) throw new Fail(409, 'Results or forecasts already exist. Changing the setup clears them.', { needsReset: true });
  await db.batch([
    db.prepare('DELETE FROM results WHERE tournament_id = ?').bind(row.id),
    db.prepare('DELETE FROM forecasts WHERE tournament_id = ?').bind(row.id),
    db.prepare('DELETE FROM events WHERE tournament_id = ?').bind(row.id),
    db.prepare('UPDATE tournaments SET items = ?, config = ?, version = version + 1, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(items), JSON.stringify(config), Date.now(), row.id),
  ]);
  return json({ ok: true });
}

async function api(request, db, url) {
  const [, , root, id, action, extra] = url.pathname.split('/');
  const is = (method, name) => request.method === method && action === name;
  if (root === 'tournaments' && !id && request.method === 'POST') return createTournament(request, db);
  if (root !== 't' || !id) throw new Fail(404, 'Not found.');
  const row = await load(db, id);
  if (is('GET', undefined)) return view(request, db, row, url);
  if (is('DELETE', undefined)) return admin(request, db, row, 'delete');
  if (is('POST', 'unlock')) return unlock(request, db, row);
  if (is('POST', 'join')) return join(request, db, row);
  if (is('PUT', 'result')) return saveResult(request, db, row);
  if (is('POST', 'forecasts')) return saveForecast(request, db, row);
  if (is('DELETE', 'forecasts') && extra) return deleteForecast(request, db, row, extra);
  if (is('PUT', 'settings') || is('PUT', 'structure')) return admin(request, db, row, action);
  throw new Fail(404, 'Not found.');
}

/** Creates the tables on first use, so there is no separate migration step. */
async function withSchema(db, work) {
  try { return await work(); } catch (e) {
    if (!/no such table/i.test(String(e?.message))) throw e;
    await db.batch(SCHEMA.map((s) => db.prepare(s)));
    return work();
  }
}

const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function page(env, url) {
  const shell = await env.ASSETS.fetch(new Request(new URL('/app', url)));
  let html = await shell.text();
  let status = 200;
  let title = 'Create a tournament | Bracket Builder', description = 'Set up groups and playoffs, import your items from Excel and share one link.';
  const id = /^\/t\/([^/]+)/.exec(url.pathname)?.[1];
  if (id) {
    const row = await withSchema(env.DB, () => env.DB.prepare('SELECT name, description, password_hash FROM tournaments WHERE id = ?').bind(id).first());
    if (!row) status = 404;
    const open = row && !row.password_hash;
    title = open ? `${row.name} | Bracket Builder` : 'Tournament | Bracket Builder';
    description = (open && row.description) || 'See the bracket, enter results and make your forecast.';
  }
  html = html.replaceAll('{{title}}', () => esc(title)).replaceAll('{{description}}', () => esc(description)).replaceAll('{{origin}}', () => esc(url.origin))
    // Private brackets stay out of search engines.
    .replaceAll('{{robots}}', id ? 'noindex' : 'index,follow');
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        // Clone up front: the body may be needed twice if the tables have to be created first.
        const spare = request.clone();
        let tries = 0;
        return await withSchema(env.DB, () => api(tries++ ? spare : request, env.DB, url));
      }
      if (url.pathname === '/robots.txt') return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${url.origin}/sitemap.xml\n`);
      if (url.pathname === '/sitemap.xml') {
        return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/new'].map((p) => `<url><loc>${url.origin}${p}</loc></url>`).join('')}</urlset>\n`,
          { headers: { 'content-type': 'application/xml' } });
      }
      if (url.pathname === '/new' || /^\/t\/[^/]+\/?$/.test(url.pathname)) return await page(env, url);
      return new Response('Page not found. Go to the home page to start again.', { status: 404 });
    } catch (e) {
      if (e instanceof Fail) return json({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return json({ error: 'Something broke on our side. Try again in a minute.' }, 500);
    }
  },
};
