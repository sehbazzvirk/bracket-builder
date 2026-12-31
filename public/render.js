// Draws groups and playoffs as HTML. Used for the live bracket, the starting bracket and forecasts.
import { roundName, ordinal } from './engine.js';
import { esc, thumb } from './ui.js';

export const itemMap = (t) => new Map(t.items.map((i) => [i.id, i]));

/**
 * mode: 'view' (read only), 'play' (enter results), 'forecast' (make picks)
 * marks: which forecast entries turned out right or wrong
 * drafts: part-finished rankings, by key
 */
export function drawBracket(t, state, { mode = 'view', marks = null, drafts = {} } = {}) {
  const items = itemMap(t);
  const name = (id) => esc(items.get(id)?.name ?? '?');
  const parts = [];
  if (state.groups.length) {
    parts.push(`<section class="stage"><h2>Group stage</h2><div class="groups">${state.groups.map((g) => drawGroup(g)).join('')}</div></section>`);
  }
  if (state.rounds.length) parts.push(`<section class="stage"><h2>Playoffs</h2>${drawRounds()}</section>`);
  return parts.join('');

  function drawGroup(g) {
    const matchup = t.config.groupMode === 'matchup';
    const through = new Set(t.config.playoff.slots.filter((s) => s.t === 'g' && s.g === g.index).map((s) => s.p));
    const rankKey = `g:${g.index}:rank`, tieKey = `g:${g.index}:tie`;
    const ranked = !!g.order;
    const head = matchup
      ? `<tr><th scope="col"><span class="sr">Place</span></th><th scope="col">Item</th><th scope="col" title="Wins">W</th>${t.config.draws ? '<th scope="col" title="Draws">D</th>' : ''}<th scope="col" title="Losses">L</th><th scope="col">Pts</th></tr>` : '';
    const rows = g.rows.map((r, i) => {
      const mark = marks?.[`g:${g.index}:${i}`];
      const place = ranked || (matchup && g.played) ? r.place : '';
      return `<tr class="${ranked && through.has(i + 1) ? 'through' : ''} ${g.predicted ? 'pencil' : ''}">
        <td class="place">${place}</td><td class="who"><span class="label">${thumb(items.get(r.id))}<span>${name(r.id)}</span>${verdict(mark)}</span></td>
        ${matchup ? `<td>${r.w}</td>${t.config.draws ? `<td>${r.d}</td>` : ''}<td>${r.l}</td><td class="pts">${r.pts}</td>` : ''}</tr>`;
    }).join('');
    let foot = '';
    if (mode === 'forecast' && !g.complete) {
      foot = g.predicted && !drafts[rankKey]
        ? `<button type="button" class="btn small" data-act="rerank" data-key="${rankKey}">Change prediction</button>`
        : ranker(rankKey, g.rows.map((r) => r.id), 'Tap the items in the order you think they will finish.',
          `<button type="button" class="btn small" data-act="use-order" data-key="${rankKey}">Use this order</button>`);
    } else if (!matchup && mode === 'play') {
      foot = g.complete && !drafts[rankKey]
        ? `<button type="button" class="btn small" data-act="rerank" data-key="${rankKey}">Change ranking</button>`
        : ranker(rankKey, g.rows.map((r) => r.id), 'Tap the items in finishing order, best first.');
    } else if (mode === 'play' && g.ties.length) {
      foot = `<div class="notice"><strong>Still tied.</strong> The tie-breakers could not separate these. Decide the order yourselves.</div>${
        ranker(tieKey, g.ties.flat(), g.ties.length > 1 ? 'Tap each tied set in order, starting with the higher places.' : 'Tap the tied items in order, best first.')}`;
    }
    if (g.tieSettled && mode === 'play') foot = `<button type="button" class="btn small" data-act="clear" data-key="${tieKey}">Undo tie decision</button>`;
    let games = '';
    if (matchup && mode !== 'forecast') {
      games = `<details class="games" data-group="${g.index}" ${mode === 'play' && !g.complete ? 'open' : ''}><summary>${g.played} of ${g.total} matchups played</summary>
        ${g.matches.map((m) => `<div class="game" role="group" aria-label="${name(m.a)} against ${name(m.b)}">
          ${side(m, m.a)}${t.config.draws ? sideButton(m, 'draw', 'Draw', 'draw') : '<span class="v">v</span>'}${side(m, m.b)}</div>`).join('')}</details>`;
    }
    const status = g.predicted ? 'Predicted' : g.complete ? 'Complete' : matchup || mode !== 'view' ? '' : 'Not ranked yet';
    return `<article class="group" id="group-${g.index}"><h3>${esc(g.name)}${status ? `<small>${status}</small>` : ''}</h3>
      <table>${head ? `<thead>${head}</thead>` : ''}<tbody>${rows}</tbody></table>${games}${foot}</article>`;
  }

  function sideButton(m, value, label, extra = '') {
    const on = m.winner === value;
    const cls = `side ${extra} ${on ? 'win' : ''} ${m.winner && !on ? 'lost' : ''}`;
    const inner = `<span class="label">${label}</span>`;
    return mode === 'view' ? `<span class="${cls}">${inner}</span>`
      : `<button type="button" class="${cls}" data-act="result" data-key="${m.key}" data-value="${esc(value)}" aria-pressed="${on}">${inner}</button>`;
  }
  function side(m, id) { return sideButton(m, id, `${thumb(items.get(id))}<span>${name(id)}</span>`); }

  function ranker(key, ids, help, extra = '') {
    const chosen = (drafts[key] || []).filter((id) => ids.includes(id));
    const left = ids.filter((id) => !chosen.includes(id));
    return `<div class="ranker"><p>${help}</p>
      ${chosen.length ? `<ol>${chosen.map((id, i) => `<li><button type="button" data-act="unrank" data-key="${key}" data-value="${esc(id)}" aria-label="Remove ${name(id)} from ${ordinal(i + 1)}">${name(id)}</button></li>`).join('')}</ol>` : ''}
      <div class="chips">${left.map((id) => `<button type="button" class="chip" data-act="rank" data-key="${key}" data-value="${esc(id)}">${name(id)}</button>`).join('')}</div>
      <div class="row">${extra}${drafts[key] ? `<button type="button" class="btn small" data-act="cancel-rank" data-key="${key}">Cancel</button>` : ''}</div></div>`;
  }

  function drawRounds() {
    const n = state.rounds.length;
    const columns = state.rounds.map((round, r) => `<div class="round"><h3>${roundName(r, n)}</h3><div class="cells">${round.map((m) => cell(m)).join('')}</div></div>`);
    const third = state.third && !state.third.bye ? `<div class="third"><h3>Third place</h3>${match(state.third)}</div>` : '';
    return `<div class="rounds" tabindex="0" role="region" aria-label="Playoff bracket, scrolls sideways">${columns.join('')}</div>${third}`;
  }
  function cell(m) {
    if (m.bye) {
      const s = m.out;
      return `<div class="cell"><div class="match solo"><span class="side">${s.bye ? 'Bye' : s.id ? `<span class="label">${thumb(items.get(s.id))}<span>${name(s.id)}</span></span>` : esc(s.label)}</span>${s.bye ? '' : '<small>Bye, goes straight through</small>'}</div></div>`;
    }
    return `<div class="cell">${match(m)}</div>`;
  }
  function match(m) {
    const ready = m.a.id && m.b.id;
    const one = (s) => {
      if (!s.id) return `<span class="side waiting">${esc(s.label)}</span>`;
      const on = m.winner === s.id;
      const cls = `side ${on ? 'win' : ''} ${on && m.predicted ? 'pencil' : ''} ${m.winner && !on ? 'lost' : ''}`;
      const inner = `<span class="label">${thumb(items.get(s.id))}<span>${name(s.id)}</span></span>${on ? verdict(marks?.[m.key]) : ''}`;
      const fixed = mode === 'forecast' && m.winner && !m.predicted;
      return mode === 'view' || !ready || fixed ? `<span class="${cls}">${inner}</span>`
        : `<button type="button" class="${cls}" data-act="result" data-key="${m.key}" data-value="${esc(s.id)}" aria-pressed="${on}">${inner}</button>`;
    };
    return `<div class="match" role="group" aria-label="${esc(m.name)}">${one(m.a)}${one(m.b)}</div>`;
  }
}

const verdict = (hit) => (hit === undefined ? '' : hit ? '<b class="hit">Right</b>' : '<b class="miss">Wrong</b>');

/** A sentence for the history list. */
export function describeEvent(t, e) {
  const items = itemMap(t);
  const name = (id) => items.get(id)?.name ?? 'an item';
  const [kind, a, b, c] = e.key.split(':');
  const change = e.action === 'change' ? ' (changed)' : '';
  if (kind === 'g') {
    const group = t.config.groups[+a];
    const where = group?.name ?? 'a group';
    if (b === 'rank') return e.value ? `ranked ${where}: ${e.value.map(name).join(', ')}${change}` : `cleared the ranking of ${where}`;
    if (b === 'tie') return e.value ? `settled a tie in ${where}: ${e.value.flat().map(name).join(', ')}` : `reopened a tie in ${where}`;
    const [x, y] = c.split('-').map((i) => name(group?.items[+i]));
    if (!e.value) return `cleared ${x} v ${y} in ${where}`;
    if (e.value === 'draw') return `${x} drew with ${y} in ${where}${change}`;
    const w = name(e.value);
    return `${w} beat ${w === x ? y : x} in ${where}${change}`;
  }
  const rounds = Math.log2(t.config.playoff.slots.length);
  const where = a === 'third' ? 'the third-place match' : +a === rounds - 1 ? 'the final' : `the ${roundName(+a, rounds).toLowerCase()}`;
  return e.value ? `${name(e.value)} won in ${where}${change}` : `cleared a result in ${where}`;
}
