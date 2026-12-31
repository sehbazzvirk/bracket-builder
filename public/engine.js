// Tournament rules. Pure functions with no I/O, shared by the server and the browser.
//
// A tournament has:
//   items:  [{ id, name, ... }]
//   config: {
//     groupMode: 'matchup' | 'ranking',
//     groups:  [{ name, items: [itemId, ...] }],
//     points:  { win, draw, loss }, draws: boolean,
//     tiebreakers: ['h2h', 'wins', 'sb', 'seed', 'coin'],   // in order of use
//     playoff: { slots: [{t:'g',g,p} | {t:'i',id} | {t:'bye'}], third: boolean }
//   }
//
// Results are a flat map of key -> value:
//   'g:0:rank'   [itemId, ...]            final order (ranking mode, and all forecasts)
//   'g:0:m:0-1'  itemId | 'draw'          one matchup, by position in the group
//   'g:0:tie'    [[itemId, ...], ...]     manual order for ties the rules could not split
//   'p:0:3'      itemId                   winner of playoff round 0, match 3
//   'p:third'    itemId                   winner of the third-place match

export const LIMITS = { groups: 16, groupSize: 12, slots: 64, items: 2000 };

export const TIEBREAKERS = {
  h2h: { name: 'Head-to-head', help: 'Points from the matchups between the tied items only.' },
  wins: { name: 'Most wins', help: 'Useful when draws are allowed.' },
  sb: { name: 'Strength of wins', help: 'Adds up the points of every item it beat, and half for draws.' },
  seed: { name: 'Starting order', help: 'The item listed higher in the group at setup goes through.' },
  coin: { name: 'Coin flip', help: 'Random, but fixed for this tournament so it never changes on reload.' },
};

export const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

export const isPowerOfTwo = (n) => n >= 2 && (n & (n - 1)) === 0;

/** Round-robin order by the circle method, so no item plays all its matchups in a row. */
export function pairings(n) {
  const ring = [...Array(n).keys()];
  if (n % 2) ring.push(-1);
  const out = [];
  for (let r = 0; r < ring.length - 1; r++) {
    for (let i = 0; i < ring.length / 2; i++) {
      const a = ring[i], b = ring[ring.length - 1 - i];
      if (a >= 0 && b >= 0) out.push(a < b ? [a, b] : [b, a]);
    }
    ring.splice(1, 0, ring.pop());
  }
  return out;
}

export function roundName(r, rounds) {
  const left = rounds - r;
  if (left === 1) return 'Final';
  if (left === 2) return 'Semifinals';
  if (left === 3) return 'Quarterfinals';
  return `Round of ${2 ** left}`;
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return h >>> 0;
}

const isPermutation = (value, ids) =>
  Array.isArray(value) && value.length === ids.length && new Set(value).size === ids.length &&
  value.every((id) => ids.includes(id));

/** Split tied items using each rule in turn. Returns clusters; a cluster of 2+ is still tied. */
function split(ids, methods, ctx) {
  if (ids.length < 2 || !methods.length) return [ids];
  const value = ctx.valuesFor(methods[0], ids);
  const parts = new Map();
  for (const id of ids) {
    const v = value(id);
    if (!parts.has(v)) parts.set(v, []);
    parts.get(v).push(id);
  }
  const ordered = [...parts.entries()].sort((a, b) => b[0] - a[0]).map((e) => e[1]);
  if (ordered.length === 1) return split(ids, methods.slice(1), ctx);
  // Head-to-head is re-applied to each smaller tie that remains.
  const next = methods[0] === 'h2h' ? methods : methods.slice(1);
  return ordered.flatMap((part) => split(part, next, ctx));
}

function computeGroup(t, gi, results, picks, used) {
  const { config } = t;
  const ids = config.groups[gi].items;
  const pts = config.points;
  const rows = new Map(ids.map((id, i) => [id, { id, seed: i, w: 0, d: 0, l: 0, pts: 0, played: 0 }]));
  const g = { index: gi, name: config.groups[gi].name, matches: [], played: 0, total: 0, complete: false, predicted: false, ties: [] };
  const rankKey = `g:${gi}:rank`;
  let clusters;

  if (config.groupMode === 'ranking') {
    g.total = 1;
    if (isPermutation(results[rankKey], ids)) {
      used.add(rankKey);
      g.played = 1;
      g.complete = true;
      clusters = results[rankKey].map((id) => [id]);
    } else clusters = [ids.slice()];
  } else {
    const games = [];
    for (const [a, b] of pairings(ids.length)) {
      const key = `g:${gi}:m:${a}-${b}`, A = ids[a], B = ids[b], v = results[key];
      const winner = v === A || v === B || (v === 'draw' && config.draws) ? v : null;
      g.matches.push({ key, a: A, b: B, winner });
      g.total++;
      if (!winner) continue;
      used.add(key);
      g.played++;
      games.push([A, B, winner]);
      const ra = rows.get(A), rb = rows.get(B);
      ra.played++; rb.played++;
      if (winner === 'draw') { ra.d++; rb.d++; } else {
        rows.get(winner).w++;
        rows.get(winner === A ? B : A).l++;
      }
    }
    for (const r of rows.values()) r.pts = r.w * pts.win + r.d * pts.draw + r.l * pts.loss;
    const share = (game, id) => (game[2] === 'draw' ? pts.draw : game[2] === id ? pts.win : pts.loss);
    const ctx = {
      valuesFor(method, tied) {
        if (method === 'points') return (id) => rows.get(id).pts;
        if (method === 'wins') return (id) => rows.get(id).w;
        if (method === 'seed') return (id) => -rows.get(id).seed;
        if (method === 'coin') return (id) => hash(`${t.id}|${gi}|${id}`);
        const mine = (id) => games.filter((x) => x[0] === id || x[1] === id);
        if (method === 'h2h') {
          return (id) => mine(id).filter((x) => tied.includes(x[0]) && tied.includes(x[1]))
            .reduce((s, x) => s + share(x, id), 0);
        }
        return (id) => mine(id).reduce((s, x) => {
          const other = rows.get(x[0] === id ? x[1] : x[0]).pts;
          return s + (x[2] === id ? other : x[2] === 'draw' ? other / 2 : 0);
        }, 0);
      },
    };
    const allPlayed = g.played === g.total;
    // Mid-group, only split ties that results can split; seed and coin wait for the end.
    const methods = config.tiebreakers.filter((m) => allPlayed || (m !== 'seed' && m !== 'coin'));
    clusters = split(ids.slice(), ['points', ...methods], ctx);
    if (allPlayed) {
      const tied = clusters.filter((c) => c.length > 1);
      const manual = results[`g:${gi}:tie`];
      const fits = tied.length && Array.isArray(manual) && manual.length === tied.length &&
        tied.every((c, i) => isPermutation(manual[i], c));
      if (fits) {
        used.add(`g:${gi}:tie`);
        g.tieSettled = true;
        g.settledTies = tied;
        let n = 0;
        clusters = clusters.flatMap((c) => (c.length > 1 ? manual[n++].map((id) => [id]) : [c]));
      } else g.ties = tied;
      g.complete = !g.ties.length;
    }
  }

  const pick = picks && picks[rankKey];
  if (!g.complete && isPermutation(pick, ids)) {
    g.predicted = true;
    clusters = pick.map((id) => [id]);
  }
  g.rows = [];
  for (const c of clusters) {
    const place = g.rows.length + 1;
    for (const id of c) g.rows.push({ ...rows.get(id), place, tied: c.length > 1 });
  }
  g.order = g.complete || g.predicted ? g.rows.map((r) => r.id) : null;
  return g;
}

/**
 * Work out the whole tournament from its results.
 * `picks` (optional) are forecast entries that fill in anything not yet decided.
 */
export function compute(t, results = {}, picks = null) {
  const used = new Set();
  const { config } = t;
  const groups = config.groups.map((_, i) => computeGroup(t, i, results, picks, used));
  const letter = (gi) => config.groups[gi].name;

  const fromSlot = (s) => {
    if (s.t === 'bye') return { bye: true, id: null, label: 'Bye' };
    if (s.t === 'i') return { id: s.id, label: '' };
    const g = groups[s.g];
    return { id: g.order ? g.order[s.p - 1] : null, label: `${ordinal(s.p)} ${letter(s.g)}`, predicted: g.predicted };
  };

  const play = (key, a, b, r) => {
    const m = { key, a, b, r, winner: null, loser: null, bye: false, predicted: false };
    if (a.bye || b.bye) {
      m.bye = true;
      const through = a.bye ? b : a;
      m.out = through.bye ? { bye: true, id: null, label: 'Bye' } : through;
      m.winner = through.id;
      return m;
    }
    if (a.id && b.id) {
      const real = results[key], guess = picks && picks[key];
      if (real === a.id || real === b.id) { m.winner = real; used.add(key); }
      else if (guess === a.id || guess === b.id) { m.winner = guess; m.predicted = true; }
      if (m.winner) m.loser = m.winner === a.id ? b.id : a.id;
    }
    m.out = { id: m.winner, label: '', predicted: m.predicted };
    return m;
  };

  const rounds = [];
  let third = null;
  const slots = config.playoff.slots;
  if (slots.length) {
    let feed = slots.map(fromSlot);
    for (let r = 0; feed.length > 1; r++) {
      const round = [];
      for (let i = 0; i < feed.length; i += 2) round.push(play(`p:${r}:${i / 2}`, feed[i], feed[i + 1], r));
      const names = round.map((m, i) => {
        if (!m.bye) m.name = `${shortRound(r, slots.length)}${round.length > 1 ? ' ' + (i + 1) : ''}`;
        return m;
      });
      rounds.push(names);
      feed = round.map((m) => (m.out.bye || m.out.id || m.bye ? m.out : { ...m.out, label: `Winner ${m.name}` }));
    }
    if (config.playoff.third && rounds.length > 1) {
      const semis = rounds[rounds.length - 2];
      const side = (m) => (m.bye ? { bye: true, id: null, label: 'Bye' }
        : { id: m.loser, label: `Loser ${m.name}`, predicted: m.predicted });
      third = play('p:third', side(semis[0]), side(semis[1]), rounds.length - 1);
      third.name = 'Third place';
    }
  }

  const matches = [...rounds.flat(), ...(third ? [third] : [])].filter((m) => !m.bye);
  const final = rounds.length ? rounds[rounds.length - 1][0] : null;
  const total = groups.reduce((s, g) => s + g.total, 0) + matches.length;
  const done = groups.reduce((s, g) => s + g.played, 0) + matches.filter((m) => m.winner && !m.predicted).length;
  const settled = groups.every((g) => g.complete) && matches.every((m) => m.winner && !m.predicted);
  const filled = groups.every((g) => g.order) && matches.every((m) => m.winner);
  return {
    groups, rounds, third, matches, total, done,
    champion: final ? final.winner : groups.length === 1 && groups[0].order ? groups[0].order[0] : null,
    complete: settled,
    filled,
    // Results that no longer apply, for example a semifinal whose players have changed.
    stale: Object.keys(results).filter((k) => !used.has(k)),
  };
}

const shortRound = (r, size) => {
  const n = roundName(r, Math.log2(size));
  return { Final: 'final', Semifinals: 'semifinal', Quarterfinals: 'quarterfinal' }[n] || `${n.toLowerCase()} match`;
};

/** Check one incoming result. Returns an error message, or null when it is fine. */
export function checkResult(t, results, key, value) {
  const state = compute(t, results);
  let m = /^g:(\d+):(rank|tie|m:\d+-\d+)$/.exec(key);
  if (m) {
    const g = state.groups[+m[1]];
    if (!g) return 'That group does not exist.';
    const ids = t.config.groups[+m[1]].items;
    if (m[2] === 'rank') {
      if (t.config.groupMode !== 'ranking') return 'This tournament ranks groups by matchup results.';
      return value === null || isPermutation(value, ids) ? null : 'Rank every item in the group once.';
    }
    if (m[2] === 'tie') {
      if (value === null) return null;
      const tied = g.ties.length ? g.ties : g.settledTies || [];
      return tied.length && Array.isArray(value) && value.length === tied.length && tied.every((c, i) => isPermutation(value[i], c))
        ? null : 'That tie no longer needs deciding.';
    }
    const match = g.matches.find((x) => x.key === key);
    if (!match) return 'That matchup does not exist.';
    if (value === null || value === match.a || value === match.b) return null;
    if (value === 'draw') return t.config.draws ? null : 'Draws are turned off for this tournament.';
    return 'The winner must be one of the two items.';
  }
  m = state.matches.find((x) => x.key === key);
  if (!m) return 'That match does not exist.';
  if (value === null) return null;
  if (!m.a.id || !m.b.id) return 'Both sides of this match have to be known first.';
  return value === m.a.id || value === m.b.id ? null : 'The winner must be one of the two items.';
}

/** Keep only forecast entries that count, given the results at the time. */
export function cleanPicks(t, results, picks) {
  const out = {};
  const s = compute(t, results, picks);
  for (const g of s.groups) if (g.predicted) out[`g:${g.index}:rank`] = g.order;
  for (const m of s.matches) if (m.predicted) out[m.key] = m.winner;
  return out;
}

export const pickProgress = (state) => {
  const g = state.groups.filter((x) => !x.complete);
  const m = state.matches.filter((x) => !x.winner || x.predicted);
  return { made: g.filter((x) => x.predicted).length + m.filter((x) => x.winner).length, total: g.length + m.length };
};

/** Points for the winner of round r: 2 in the first round, doubling every round after. */
export const roundPoints = (r) => 2 ** (r + 1);

/** Compare a forecast with what has happened since. Only things unknown at the time are scored. */
export function scoreForecast(t, results, forecast) {
  const base = compute(t, forecast.base);
  const guess = compute(t, forecast.base, forecast.picks);
  const real = compute(t, results);
  const marks = {};
  let points = 0, possible = 0, max = 0;
  const add = (key, value, decided, hit) => {
    max += value;
    if (!decided) return;
    possible += value;
    marks[key] = hit;
    if (hit) points += value;
  };
  base.groups.forEach((g, i) => {
    if (g.complete) return;
    guess.groups[i].order?.forEach((id, p) =>
      add(`g:${i}:${p}`, 1, real.groups[i].complete, real.groups[i].order?.[p] === id));
  });
  const byKey = (s) => Object.fromEntries(s.matches.map((m) => [m.key, m]));
  const B = byKey(base), G = byKey(guess), R = byKey(real);
  for (const key in G) {
    if (B[key].winner) continue;
    add(key, key === 'p:third' ? 2 : roundPoints(G[key].r), !!R[key].winner, R[key].winner === G[key].winner);
  }
  return { points, possible, max, marks };
}

/** Items placed above another item they can no longer catch on points. */
export function impossiblePlaces(t, group, order) {
  if (t.config.groupMode !== 'matchup' || !group.matches.length) return [];
  const { win, draw, loss } = t.config.points;
  const best = Math.max(win, loss, t.config.draws ? draw : -Infinity);
  const worst = Math.min(win, loss, t.config.draws ? draw : Infinity);
  const games = order.length - 1;
  const row = Object.fromEntries(group.rows.map((r) => [r.id, r]));
  const out = [];
  order.forEach((hi, i) => order.slice(i + 1).forEach((lo) => {
    const top = row[hi].pts + (games - row[hi].played) * best;
    const floor = row[lo].pts + (games - row[lo].played) * worst;
    if (top < floor) out.push([hi, lo]);
  }));
  return out;
}

/** Problems that stop a tournament from being saved. Empty means it is ready. */
export function checkSetup(items, config) {
  const errors = [];
  const bad = (m) => { if (!errors.includes(m)) errors.push(m); };
  if (!Array.isArray(items) || items.length < 2) return ['Add at least two items to the catalogue.'];
  if (items.length > LIMITS.items) bad(`A catalogue can hold up to ${LIMITS.items} items.`);
  const known = new Set(items.map((i) => i.id));
  if (known.size !== items.length) bad('Two catalogue items share the same id.');
  if (!config || !Array.isArray(config.groups) || !config.playoff || !Array.isArray(config.playoff.slots)) return ['The setup is incomplete.'];
  if (!['matchup', 'ranking'].includes(config.groupMode)) bad('Choose how groups are decided.');
  if (config.groups.length > LIMITS.groups) bad(`Use at most ${LIMITS.groups} groups.`);
  const p = config.points || {};
  if (![p.win, p.draw, p.loss].every((n) => Number.isFinite(n) && Math.abs(n) <= 100)) bad('Points for a win, draw and loss must be numbers.');
  else if (p.win <= p.loss) bad('A win must be worth more than a loss.');
  if (!Array.isArray(config.tiebreakers) || config.tiebreakers.some((k) => !Object.hasOwn(TIEBREAKERS, k)) ||
      new Set(config.tiebreakers).size !== config.tiebreakers.length) bad('Choose valid tie-breakers.');

  const placed = new Set();
  const place = (id, where) => {
    if (!known.has(id)) return bad(`${where} has an empty spot.`);
    if (placed.has(id)) return bad(`${items.find((i) => i.id === id).name} is used more than once.`);
    placed.add(id);
  };
  const names = new Set();
  config.groups.forEach((g, i) => {
    const name = typeof g.name === 'string' && g.name.trim();
    if (!name || name.length > 40) return bad(`Group ${i + 1} needs a name of up to 40 characters.`);
    if (names.has(name)) bad(`Two groups are called ${name}.`);
    names.add(name);
    if (!Array.isArray(g.items) || g.items.length < 2 || g.items.length > LIMITS.groupSize) return bad(`${name} needs 2 to ${LIMITS.groupSize} items.`);
    g.items.forEach((id) => place(id, name));
  });

  const slots = config.playoff.slots;
  if (!slots.length && !config.groups.length) bad('Add a group stage, a playoff, or both.');
  if (slots.length) {
    if (!isPowerOfTwo(slots.length) || slots.length > LIMITS.slots) bad('The playoff needs 2, 4, 8, 16, 32 or 64 places.');
    const taken = new Set();
    slots.forEach((s, i) => {
      const where = `Playoff match ${Math.floor(i / 2) + 1}`;
      if (s?.t === 'bye') return;
      if (s?.t === 'i') return place(s.id, where);
      const g = s?.t === 'g' && Number.isInteger(s.g) && config.groups[s.g];
      if (!g || !Number.isInteger(s.p) || s.p < 1 || s.p > (g.items?.length || 0)) return bad(`${where} has an empty spot.`);
      const k = `${s.g}:${s.p}`;
      if (taken.has(k)) bad(`${ordinal(s.p)} ${g.name} appears twice in the playoff.`);
      taken.add(k);
    });
    if (slots.filter((s) => s?.t !== 'bye').length < 2) bad('The playoff needs at least two competitors.');
  }
  return errors;
}

/** Standard seed order for a bracket: 1 v 8, 4 v 5, 2 v 7, 3 v 6. */
function seedOrder(size) {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2 + 1;
    order = order.flatMap((s) => [s, n - s]);
  }
  return order;
}

/** Suggested first round: group winners meet runners-up from other groups. */
export function autoPlayoff(groupSizes, advance) {
  const n = groupSizes.length;
  const seeds = [];
  for (let p = 1; p <= advance; p++) groupSizes.forEach((size, g) => { if (p <= size) seeds.push({ t: 'g', g, p }); });
  if (seeds.length < 2) return [];
  let size = 2;
  while (size < seeds.length) size *= 2;

  if (advance === 2 && isPowerOfTwo(n) && seeds.length === size) {
    // The classic wall-chart layout: 1A v 2B, 1C v 2D, then 1B v 2A, 1D v 2C in the other half.
    const top = [], bottom = [];
    for (let g = 0; g < n; g += 2) {
      top.push({ t: 'g', g, p: 1 }, { t: 'g', g: g + 1, p: 2 });
      bottom.push({ t: 'g', g: g + 1, p: 1 }, { t: 'g', g, p: 2 });
    }
    return [...top, ...bottom];
  }
  const slots = seedOrder(size).map((s) => seeds[s - 1] || { t: 'bye' });
  const clash = (i) => slots[i].t === 'g' && slots[i + 1].t === 'g' && slots[i].g === slots[i + 1].g;
  for (let i = 0; i < size; i += 2) {
    if (!clash(i)) continue;
    for (let j = 0; j < size; j += 2) {
      if (j === i || slots[j + 1].t === 'bye') continue;
      [slots[i + 1], slots[j + 1]] = [slots[j + 1], slots[i + 1]];
      if (!clash(i) && !clash(j)) break;
      [slots[i + 1], slots[j + 1]] = [slots[j + 1], slots[i + 1]];
    }
  }
  return slots;
}
