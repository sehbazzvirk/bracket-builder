import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compute, pairings, autoPlayoff, checkSetup, checkResult, cleanPicks, scoreForecast, impossiblePlaces } from '../public/engine.js';
import { start } from '../scripts/local.js';

const ids = (n, from = 0) => Array.from({ length: n }, (_, i) => `i${i + from}`);
const make = (over = {}, groups = 4, size = 4) => {
  const g = Array.from({ length: groups }, (_, i) => ({ name: `Group ${'ABCDEFGH'[i]}`, items: ids(size, i * size) }));
  return { id: 't', items: ids(groups * size).map((id) => ({ id, name: id.toUpperCase() })),
    config: { groupMode: 'matchup', draws: true, points: { win: 3, draw: 1, loss: 0 }, tiebreakers: ['h2h', 'wins', 'sb'], groups: g,
      playoff: { slots: autoPlayoff(g.map(() => size), 2), third: true }, ...over } };
};
// results from [a, b, winner] triples within group gi
const games = (gi, list, first = gi * 4) => Object.fromEntries(list.map(([a, b, w]) => [`g:${gi}:m:${Math.min(a, b)}-${Math.max(a, b)}`, w === 'd' ? 'draw' : `i${first + w}`]));

test('round robin covers every pair once', () => {
  for (let n = 2; n <= 12; n++) {
    const p = pairings(n).map(String);
    assert.equal(p.length, (n * (n - 1)) / 2);
    assert.equal(new Set(p).size, p.length);
  }
});

test('points, places and draws add up', () => {
  const g = compute(make(), games(0, [[0, 1, 0], [0, 2, 0], [0, 3, 'd'], [1, 2, 1], [1, 3, 1], [2, 3, 3]])).groups[0];
  assert.deepEqual(g.rows.map((r) => [r.id, r.pts, r.w, r.d, r.l]), [['i0', 7, 2, 1, 0], ['i1', 6, 2, 0, 1], ['i3', 4, 1, 1, 1], ['i2', 0, 0, 0, 3]]);
  assert.ok(g.complete);
});

test('head-to-head separates two level items and can be switched off', () => {
  // 0 and 1 both have 6 points; 1 beat 0. 2 and 3 have 3 each; 2 beat 3.
  const r = games(0, [[0, 1, 1], [0, 2, 0], [0, 3, 0], [1, 2, 1], [1, 3, 3], [2, 3, 2]]);
  assert.deepEqual(compute(make(), r).groups[0].order, ['i1', 'i0', 'i2', 'i3']);
  assert.deepEqual(compute(make({ tiebreakers: ['seed'] }), r).groups[0].order, ['i0', 'i1', 'i2', 'i3']);
  const none = compute(make({ tiebreakers: [] }), r).groups[0];
  assert.equal(none.complete, false);
  assert.deepEqual(none.ties, [['i0', 'i1'], ['i2', 'i3']]);
});

test('strength of wins and most wins', () => {
  // 5 items. i0 and i1 tie on 6; i0 beat stronger items.
  const t = make({ tiebreakers: ['wins'], points: { win: 2, draw: 1, loss: 0 }, playoff: { slots: [], third: false } }, 1, 4);
  // i0: W L L... = 2 points by one win, i1: two draws = 2 points
  const r = games(0, [[0, 1, 1], [0, 2, 0], [0, 3, 3], [1, 2, 2], [1, 3, 3], [2, 3, 3]]);
  const s = compute(t, r).groups[0];
  assert.equal(s.rows[0].id, 'i3');
  assert.deepEqual(s.ties, [['i0', 'i1', 'i2']]); // a rock-paper-scissors tie nobody can split
  t.config.tiebreakers = ['h2h', 'wins', 'sb'];
  assert.deepEqual(compute(t, r).groups[0].ties, [['i0', 'i1', 'i2']]);
  // a manual decision settles it, and stops counting once results change
  const fixed = { ...r, 'g:0:tie': [['i2', 'i0', 'i1']] };
  assert.deepEqual(compute(t, fixed).groups[0].order, ['i3', 'i2', 'i0', 'i1']);
  assert.deepEqual(compute(t, { ...fixed, 'g:0:m:0-1': 'i0' }).stale, ['g:0:tie']);
  t.config.tiebreakers = ['sb'];
  const u = make({ tiebreakers: ['sb'] }, 1, 4);
  // i0 beats i1 only, i3 beats i2 only, others: i1 beats i2,i3; i2 beats i0; i3 beats... i0 draws none
  const q = compute(u, games(0, [[0, 1, 0], [0, 2, 2], [0, 3, 3], [1, 2, 1], [1, 3, 1], [2, 3, 3]])).groups[0];
  // i1 and i3 both 6. i1 beat i2(3)+i3(6)=9, i3 beat i0(3)+i2(3)=6. i0 beat i1(6), i2 beat i0(3).
  assert.deepEqual(q.order, ['i1', 'i3', 'i0', 'i2']);
});

test('coin flip is stable and always settles', () => {
  const r = games(0, [[0, 1, 'd'], [0, 2, 'd'], [0, 3, 'd'], [1, 2, 'd'], [1, 3, 'd'], [2, 3, 'd']]);
  const a = compute(make({ tiebreakers: ['coin'] }), r).groups[0].order;
  assert.ok(a);
  assert.deepEqual(a, compute(make({ tiebreakers: ['coin'] }), r).groups[0].order);
});

test('suggested playoffs never pair a group with itself, for any mix of sizes', () => {
  for (let n = 2; n <= 16; n++) for (let adv = 1; adv <= 4; adv++) {
    const s = autoPlayoff(Array(n).fill(4), adv);
    if (s.length > 64) continue;
    assert.equal(s.filter((x) => x.t === 'g').length, n * adv);
    assert.equal(new Set(s.filter((x) => x.t === 'g').map((x) => `${x.g}${x.p}`)).size, n * adv);
    for (let i = 0; i < s.length; i += 2) {
      assert.ok(s[i].t !== 'bye' || s[i + 1].t !== 'bye');
      if (s[i].t === 'g' && s[i + 1].t === 'g') assert.notEqual(s[i].g, s[i + 1].g, `${n} groups, top ${adv}`);
    }
  }
});

const rankings = (t) => Object.fromEntries(t.config.groups.map((g, i) => [`g:${i}:rank`, [...g.items]]));
test('ranking mode feeds the playoffs through to a winner and third place', () => {
  const t = make({ groupMode: 'ranking' });
  assert.deepEqual(checkSetup(t.items, t.config), []);
  const r = rankings(t);
  let s = compute(t, r);
  assert.deepEqual([s.rounds[0][0].a.id, s.rounds[0][0].b.id], ['i0', 'i5']);
  s.rounds[0].forEach((m) => { r[m.key] = m.a.id; });
  s = compute(t, r); s.rounds[1].forEach((m) => { r[m.key] = m.a.id; });
  s = compute(t, r); r[s.rounds[2][0].key] = s.rounds[2][0].b.id; r['p:third'] = s.third.a.id;
  s = compute(t, r);
  assert.ok(s.complete); assert.equal(s.champion, 'i4'); assert.equal(s.done, s.total); assert.equal(s.total, 12);
  // changing group A's ranking invalidates matches that had i0 in them
  const after = compute(t, { ...r, 'g:0:rank': ['i3', 'i2', 'i1', 'i0'] });
  assert.ok(after.stale.includes('p:0:0'));
});

test('byes go straight through, including in the third-place match', () => {
  const t = make({ groupMode: 'ranking', playoff: { slots: [{ t: 'g', g: 0, p: 1 }, { t: 'bye' }, { t: 'g', g: 1, p: 1 }, { t: 'g', g: 2, p: 1 }], third: true } });
  const s = compute(t, rankings(t));
  assert.equal(s.rounds[1][0].a.id, 'i0');
  assert.ok(s.third.bye);
  assert.equal(compute(t, { ...rankings(t), 'p:0:1': 'i4', 'p:1:0': 'i4' }).champion, 'i4');
});

test('setup problems are caught', () => {
  const t = make();
  const c = (f) => { const x = structuredClone(t); f(x.config, x); return checkSetup(x.items, x.config)[0] || ''; };
  assert.match(c((x) => { x.groups[0].items[0] = null; }), /empty spot/);
  assert.match(c((x) => { x.groups[0].items[0] = 'i5'; }), /more than once/);
  assert.match(c((x) => { x.playoff.slots.pop(); }), /2, 4, 8/);
  assert.match(c((x) => { x.playoff.slots[1] = x.playoff.slots[0]; }), /appears twice/);
  assert.match(c((x) => { x.points.win = 0; }), /worth more/);
  assert.match(c((x) => { x.tiebreakers = ['toString']; }), /tie-breakers/);
});

test('results are checked before saving', () => {
  const t = make({ draws: false });
  assert.equal(checkResult(t, {}, 'g:0:m:0-1', 'i0'), null);
  assert.match(checkResult(t, {}, 'g:0:m:0-1', 'draw'), /Draws/);
  assert.match(checkResult(t, {}, 'g:0:m:0-1', 'i9'), /one of the two/);
  assert.match(checkResult(t, {}, 'g:9:m:0-1', 'i0'), /does not exist/);
  assert.match(checkResult(t, {}, 'p:0:0', 'i0'), /known first/);
  assert.match(checkResult(t, {}, 'nonsense', 'i0'), /does not exist/);
});

test('forecasts fill gaps, never override results, and score only what was unknown', () => {
  const t = make({ groupMode: 'ranking' });
  const base = { 'g:0:rank': ['i0', 'i1', 'i2', 'i3'] };
  let picks = { ...rankings(t), 'g:0:rank': ['i3', 'i2', 'i1', 'i0'] };
  for (let round = 0; round < 3; round++) compute(t, base, picks).rounds[round].forEach((m) => { picks[m.key] = m.a.id; });
  picks['p:third'] = compute(t, base, picks).third.a.id;
  picks = cleanPicks(t, base, picks);
  assert.ok(!picks['g:0:rank']);
  const full = compute(t, base, picks);
  assert.ok(full.filled); assert.ok(!full.complete); assert.equal(full.champion, 'i0');
  const fresh = scoreForecast(t, base, { base, picks });
  assert.deepEqual([fresh.points, fresh.possible, fresh.max], [0, 0, 12 + 4 * 2 + 2 * 4 + 8 + 2]);
  const actual = { ...base, 'g:1:rank': ['i4', 'i5', 'i7', 'i6'], 'p:0:0': 'i5' };
  const s = scoreForecast(t, actual, { base, picks });
  assert.deepEqual([s.points, s.possible], [2, 6]);
});

test('spots a predicted order that points no longer allow', () => {
  const t = make();
  const g = compute(t, games(0, [[0, 1, 0], [0, 2, 0], [1, 2, 1], [1, 3, 3]])).groups[0];
  assert.deepEqual(impossiblePlaces(t, g, ['i0', 'i3', 'i1', 'i2']), []);
  assert.ok(impossiblePlaces(t, g, ['i2', 'i0', 'i3', 'i1']).some(([a, b]) => a === 'i2' && b === 'i0'));
});

test('the API end to end', async (ctx) => {
  const server = await start({ port: 0, database: ':memory:' });
  ctx.after(() => server.close());
  const call = async (method, path, data, headers = {}) => {
    const r = await fetch(`http://localhost:${server.port}/api/${path}`, { method, headers: { ...headers, ...(data ? { 'content-type': 'application/json' } : {}) }, body: data && JSON.stringify(data) });
    return { status: r.status, ...(await r.json()) };
  };
  const t = make({ groupMode: 'ranking' });
  const proof = 'a'.repeat(64);
  const made = await call('POST', 'tournaments', { name: 'Snacks <b>', resultsBy: 'everyone', forecastVisibility: 'private', passwordProof: proof, items: t.items, config: t.config });
  assert.equal(made.status, 201);
  const path = `t/${made.id}`;

  assert.deepEqual(await call('GET', path), { status: 401, error: 'This tournament is password protected.', locked: true });
  assert.equal((await call('POST', `${path}/unlock`, { passwordProof: 'b'.repeat(64) })).status, 403);
  const { accessToken } = await call('POST', `${path}/unlock`, { passwordProof: proof });
  const access = { 'x-access': accessToken };
  assert.equal((await call('GET', path, null, access)).name, 'Snacks <b>');
  assert.equal((await call('POST', `${path}/join`, { name: 'Eve' })).status, 401);

  const sam = { ...access, 'x-player': (await call('POST', `${path}/join`, { name: 'Sam' }, access)).token };
  const ana = { ...access, 'x-player': (await call('POST', `${path}/join`, { name: 'Ana' }, access)).token };
  assert.equal((await call('POST', `${path}/join`, { name: 'sam' }, access)).status, 409);

  const rank = (g, value, expect = null, who = sam) => call('PUT', `${path}/result`, { key: `g:${g}:rank`, value, expect }, who);
  const A = ['i0', 'i1', 'i2', 'i3'];
  assert.equal((await rank(0, A, null, access)).needName, true);
  assert.equal((await rank(0, A)).status, 200);
  assert.equal((await rank(0, ['i1', 'i0', 'i2', 'i3'], null, ana)).status, 409, 'stale edits are refused');
  assert.equal((await rank(0, ['i0'], A)).status, 400);
  // everyone saving at once: nothing is lost
  const burst = await Promise.all([1, 2, 3].map((g) => rank(g, t.config.groups[g].items, null, g % 2 ? sam : ana)));
  assert.deepEqual(burst.map((b) => b.status), [200, 200, 200]);

  let now = await call('GET', path, null, sam);
  assert.equal(Object.keys(now.results).length, 4);
  assert.equal(now.events.length, 4);
  assert.equal((await call('GET', `${path}?v=${now.version}`, null, sam)).unchanged, true);

  const picks = {};
  for (let r = 0; r < 3; r++) compute(now, now.results, picks).rounds[r].forEach((m) => { picks[m.key] = m.b.id; });
  assert.equal((await call('POST', `${path}/forecasts`, { picks }, sam)).status, 409, 'third place is missing');
  picks['p:third'] = compute(now, now.results, picks).third.b.id;
  const f = await call('POST', `${path}/forecasts`, { picks }, sam);
  assert.equal(f.status, 201);
  assert.deepEqual([(await call('GET', path, null, sam)).forecasts.length, (await call('GET', path, null, ana)).forecasts.length, (await call('GET', path, null, ana)).hiddenForecasts], [1, 0, 1]);
  assert.equal((await call('GET', path, null, { 'x-admin': made.adminKey })).forecasts.length, 0, 'private means private from the admin too');
  assert.equal((await call('DELETE', `${path}/forecasts/${f.id}`, null, ana)).status, 404);

  // a change upstream clears what depended on it
  assert.equal((await call('PUT', `${path}/result`, { key: 'p:0:0', value: 'i0', expect: null }, ana)).status, 200);
  assert.equal((await rank(0, ['i3', 'i2', 'i1', 'i0'], A)).cleared, 1);
  assert.equal((await call('GET', path, null, sam)).results['p:0:0'], undefined);

  const adminKey = { 'x-admin': made.adminKey };
  const settings = { name: 'Snacks', description: '', resultsBy: 'admin', forecastVisibility: 'public', locked: false };
  assert.equal((await call('PUT', `${path}/settings`, settings, sam)).status, 403);
  assert.equal((await call('PUT', `${path}/settings`, settings, adminKey)).status, 200);
  assert.equal((await rank(0, A, ['i3', 'i2', 'i1', 'i0'])).status, 403, 'only the admin now');
  assert.equal((await call('GET', path, null, ana)).forecasts.length, 1);
  assert.equal((await call('PUT', `${path}/settings`, { ...settings, passwordProof: 'c'.repeat(64) }, adminKey)).status, 200);
  assert.equal((await call('GET', path, null, sam)).status, 401, 'a new password signs everyone out');
  assert.equal((await call('PUT', `${path}/structure`, { items: t.items, config: t.config }, adminKey)).needsReset, true);
  assert.equal((await call('PUT', `${path}/structure`, { items: t.items, config: t.config, reset: true }, adminKey)).status, 200);
  assert.equal(Object.keys((await call('GET', path, null, adminKey)).results).length, 0);

  const html = await (await fetch(`http://localhost:${server.port}/t/${made.id}`)).text();
  assert.ok(html.includes('noindex') && !html.includes('Snacks'), 'a protected name does not leak into the page');
  assert.equal((await call('DELETE', path, null, adminKey)).status, 200);
  assert.equal((await call('GET', path)).status, 404);
  for (let i = 0; i < 12; i++) await call('POST', 't/none/unlock', {});
});
