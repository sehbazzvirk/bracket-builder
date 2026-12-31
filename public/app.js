// The tournament page: live bracket, starting bracket, forecasts, history and admin.
import { compute, pickProgress, scoreForecast, cleanPicks, impossiblePlaces, TIEBREAKERS } from './engine.js';
import { drawBracket, describeEvent, itemMap } from './render.js';
import { esc, $, recall, remember, rememberTournament, tournamentMemory, forgetTournament, call, passwordProof, toast, openDialog, confirmDialog, copy, when, plural } from './ui.js';
import { setupPage } from './setup.js';

const main = $('#main');
const id = /^\/t\/([^/]+)/.exec(location.pathname)?.[1];
const VISIBILITY = { public: 'Everyone can see forecasts', after: 'Forecasts are revealed when the tournament ends', private: 'Forecasts stay private to each player' };

const S = { t: null, state: null, tab: 'bracket', drafts: {}, forecasting: false, picks: {}, open: null, games: {}, editing: false };

if (!id) setupPage(main); else openTournament();

async function openTournament() {
  // Admin and personal links carry their key after the #, which browsers never send to the server.
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('admin')) rememberTournament(id, { admin: hash.get('admin') });
  if (hash.get('player')) rememberTournament(id, { player: hash.get('player') });
  if (hash.size) history.replaceState(null, '', location.pathname);
  main.addEventListener('click', onClick);
  main.addEventListener('change', onChange);
  main.addEventListener('submit', onSubmit);
  main.addEventListener('toggle', (e) => {
    if (e.target.matches?.('details.games')) S.games[e.target.dataset.group] = e.target.open;
  }, true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.t) poll(true); });
  await refresh();
}

// ---- Loading and staying up to date ----
let pollTimer, quiet = 0;
async function refresh() {
  try {
    setData(await call('GET', `t/${id}`, { id }));
    schedule();
  } catch (e) {
    if (e.locked) return lockScreen();
    if (S.t) return toast(e.message);
    main.innerHTML = `<div class="page narrow"><h1>${e.status === 404 ? 'Tournament not found' : 'The bracket did not load'}</h1><p>${esc(e.message)}</p>
      <p><button type="button" class="btn primary" id="again">Try again</button></p></div>`;
    $('#again').onclick = refresh;
  }
}
function setData(t) {
  S.t = t;
  S.state = compute(t, t.results);
  if (tournamentMemory(id).player && !t.player) rememberTournament(id, { player: undefined });
  rememberTournament(id, { name: t.name, seen: Date.now(), finished: S.state.complete });
  document.title = `${t.name} | Bracket Builder`;
  if (S.forecasting && S.state.complete) S.forecasting = false;
  if (!S.editing) draw();
}
function schedule() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, quiet > 8 ? 30_000 : 8_000);
}
async function poll(now = false) {
  if (now) quiet = 0;
  if (!document.hidden && !S.editing) {
    try {
      const next = await call('GET', `t/${id}?v=${S.t.version}`, { id });
      if (next.unchanged) quiet++; else { quiet = 0; setData(next); }
    } catch (e) { if (e.locked) return lockScreen(); quiet++; }
  }
  schedule();
}

function lockScreen() {
  clearTimeout(pollTimer);
  S.t = null;
  main.innerHTML = `<div class="page narrow"><h1>This tournament has a password</h1><p>Ask the person who sent you the link if you do not have it.</p>
    <form id="unlock" class="stack"><label>Password<input type="password" name="password" autocomplete="off" required autofocus></label>
    <p class="error" role="alert"></p><button class="btn primary">Open tournament</button></form></div>`;
}

// ---- Drawing ----
function draw() {
  const { t, state } = S;
  const scroll = $('.rounds', main)?.scrollLeft || 0;
  if (S.forecasting) {
    drawForecasting();
  } else {
    const tabs = [['bracket', 'Bracket'], ['start', 'Start'], ['forecasts', 'Forecasts'], ['history', 'History'], ...(t.isAdmin ? [['admin', 'Admin']] : [])];
    main.innerHTML = `<div class="page">
      <div class="title"><div><h1>${esc(t.name)}</h1>${t.description ? `<p>${esc(t.description)}</p>` : ''}</div>
        <button type="button" class="btn" data-act="share">Share link</button></div>
      <div class="progress"><progress max="${state.total}" value="${state.done}" aria-label="Results entered"></progress>
        <span>${state.complete ? 'Finished' : `${state.done} of ${state.total} results in`}</span></div>
      <nav class="tabs" aria-label="Tournament">${tabs.map(([k, n]) => `<button type="button" data-tab="${k}" ${S.tab === k ? 'aria-current="page"' : ''}>${n}</button>`).join('')}</nav>
      ${{ bracket: bracketTab, start: startTab, forecasts: forecastsTab, history: historyTab, admin: adminTab }[S.tab]()}</div>`;
  }
  const rounds = $('.rounds', main);
  if (rounds) rounds.scrollLeft = scroll;
  for (const d of main.querySelectorAll('details.games')) if (d.dataset.group in S.games) d.open = S.games[d.dataset.group];
}

const canEnter = () => !S.t.locked && (S.t.isAdmin || S.t.resultsBy === 'everyone');

function champion() {
  if (!S.state.complete || !S.state.champion) return '';
  return `<div class="champion"><span>Winner</span><strong>${esc(itemMap(S.t).get(S.state.champion).name)}</strong></div>`;
}
function bracketTab() {
  const { t, state } = S;
  const note = t.locked ? 'The admin has locked the results.'
    : !canEnter() ? 'The admin enters the results. This page updates by itself.'
    : state.complete ? 'All results are in. Tap a winner again to clear a mistake.' : `${t.config.groups.length && t.config.groupMode === 'ranking' ? 'Rank each group, then tap the winner of each playoff match.' : 'Tap the winner of each matchup.'} Everyone sees it within seconds.`;
  return `${champion()}<p class="hint">${note}</p>${drawBracket(t, state, { mode: canEnter() ? 'play' : 'view', drafts: S.drafts })}
    ${state.complete ? '' : '<p><button type="button" class="btn" data-act="forecast">Forecast the rest</button></p>'}`;
}
function startTab() {
  return `<p class="hint">This is how the bracket looked before any results.</p>${drawBracket(S.t, compute(S.t, {}))}`;
}

function forecastsTab() {
  const { t, state } = S;
  if (S.open) {
    const f = t.forecasts.find((x) => x.id === S.open);
    if (f) {
      const s = scoreForecast(t, t.results, f);
      return `<p><button type="button" class="btn small" data-act="close-forecast">All forecasts</button></p><h2>${esc(f.player)}</h2>
        <p class="hint">Made ${when(f.createdAt)} with ${plural(compute(t, f.base).done, 'result')} in. ${s.possible ? `${s.points} of ${s.possible} points so far.` : 'Nothing to score yet.'}</p>
        ${drawBracket(t, compute(t, f.base, f.picks), { marks: s.marks })}
        ${f.mine ? `<p><button type="button" class="btn danger" data-act="delete-forecast" data-id="${f.id}">Delete forecast</button></p>` : ''}`;
    }
    S.open = null;
  }
  const items = itemMap(t);
  const list = t.forecasts.map((f) => ({ f, s: scoreForecast(t, t.results, f), end: compute(t, f.base, f.picks), at: compute(t, f.base).done }))
    .sort((a, b) => b.s.points - a.s.points || a.at - b.at || a.f.createdAt - b.f.createdAt);
  return `<p>${state.complete ? 'The tournament is over, so forecasts are closed.' : 'Predict everything from where the bracket stands now to the final. Saved forecasts cannot be edited, but you can make a new one at any point.'}</p>
    ${state.complete ? '' : `<p><button type="button" class="btn primary" data-act="forecast">${recall(`draft:${id}`) ? 'Continue my forecast' : 'Make a forecast'}</button></p>`}
    ${list.length ? `<table class="board"><thead><tr><th scope="col">Player</th><th scope="col">Winner pick</th><th scope="col">Results known</th><th scope="col">Points</th></tr></thead><tbody>
      ${list.map(({ f, s, end, at }) => `<tr><td><button type="button" class="link" data-act="open-forecast" data-id="${f.id}">${esc(f.player)}</button>${f.mine ? ' (you)' : ''}</td>
        <td>${end.champion ? esc(items.get(end.champion).name) : 'Groups only'}</td><td>${at} of ${state.total}</td><td class="pts">${s.points}<small> of ${s.max}</small></td></tr>`).join('')}</tbody></table>
      <p class="hint">Scoring: 1 point for each correct group place, 2 for a first-round playoff winner, doubling each round after. The third-place match is worth 2. Only results that were unknown when the forecast was made count.</p>`
    : '<p class="hint">No forecasts to show yet.</p>'}
    ${t.hiddenForecasts ? `<p class="hint">${plural(t.hiddenForecasts, 'other forecast')} hidden. ${VISIBILITY[t.forecastVisibility]}.</p>` : ''}
    ${t.player ? `<p class="hint">You are playing as ${esc(t.player.name)} on this device. To carry on as ${esc(t.player.name)} on another one, open your personal link there.</p>
      <p><button type="button" class="btn small" data-act="copy-me">Copy my personal link</button></p>` : ''}`;
}

function historyTab() {
  const { t } = S;
  return t.events.length ? `<ol class="history">${t.events.map((e) => `<li><strong>${esc(e.who)}</strong> ${esc(describeEvent(t, e))}<time>${when(e.at)}</time></li>`).join('')}</ol>`
    : '<p class="hint">Every result will be listed here with who entered it.</p>';
}

function drawForecasting() {
  const { t } = S;
  const state = compute(t, t.results, S.picks);
  const p = pickProgress(state);
  const name = itemMap(t);
  const odd = state.groups.filter((g) => g.predicted).flatMap((g) => impossiblePlaces(t, S.state.groups[g.index], g.order).slice(0, 1)
    .map(([hi, lo]) => `In ${g.name}, ${name.get(hi).name} can no longer finish above ${name.get(lo).name} on points.`));
  main.innerHTML = `<div class="page forecasting"><div class="title"><div><h1>Your forecast</h1><p>Results already in are fixed. Everything in grey is your prediction.</p></div></div>
    ${odd.map((x) => `<div class="notice">${esc(x)}</div>`).join('')}
    ${drawBracket(t, state, { mode: 'forecast', drafts: S.drafts })}
    <div class="bar"><span>${p.made} of ${plural(p.total, 'pick')} made</span>
      <button type="button" class="btn" data-act="leave-forecast">Close</button>
      <button type="button" class="btn primary" data-act="save-forecast" ${state.filled ? '' : 'disabled'}>Save forecast</button></div></div>`;
}

function adminTab() {
  const { t } = S;
  const radio = (name, value, label, on) => `<label class="check"><input type="radio" name="${name}" value="${value}" ${on ? 'checked' : ''}>${label}</label>`;
  return `<div class="stack">
    <section><h2>Links</h2><p>Anyone with the player link can join. Keep the admin link to yourself. It is the only way back in as admin from another device.</p>
      <div class="row"><button type="button" class="btn primary" data-act="share">Share player link</button><button type="button" class="btn" data-act="copy-admin">Copy admin link</button></div></section>
    <form id="settings" class="stack"><h2>Settings</h2>
      <label>Name<input name="name" maxlength="100" required value="${esc(t.name)}"></label>
      <label>Description<textarea name="description" maxlength="500" rows="2">${esc(t.description)}</textarea></label>
      <fieldset><legend>Who enters results?</legend>${radio('resultsBy', 'everyone', 'Every player', t.resultsBy === 'everyone')}${radio('resultsBy', 'admin', 'Only the admin', t.resultsBy === 'admin')}</fieldset>
      <fieldset><legend>Who can see forecasts?</legend>${radio('forecastVisibility', 'public', 'Everyone, right away', t.forecastVisibility === 'public')}
        ${radio('forecastVisibility', 'after', 'Everyone, once the tournament ends', t.forecastVisibility === 'after')}${radio('forecastVisibility', 'private', 'Only the person who made it', t.forecastVisibility === 'private')}</fieldset>
      <fieldset><legend>Password</legend>${radio('pw', 'keep', t.hasPassword ? 'Keep the current password' : 'No password', true)}${radio('pw', 'set', 'Set a new password', false)}
        ${t.hasPassword ? radio('pw', 'none', 'Remove the password', false) : ''}<input type="text" name="password" maxlength="100" autocomplete="off" placeholder="New password" aria-label="New password" hidden></fieldset>
      <label class="check"><input type="checkbox" name="locked" ${t.locked ? 'checked' : ''}>Lock results so nobody can change them</label>
      <p class="error" role="alert"></p><div><button class="btn primary">Save settings</button></div></form>
    <section><h2>Groups, playoffs and catalogue</h2><p>${t.config.groupMode === 'matchup' && t.config.groups.length ? `Tie-breakers in order: ${esc(t.config.tiebreakers.map((k) => TIEBREAKERS[k].name).join(', ') || 'none')}.` : ''} Changing the setup clears any results and forecasts.</p>
      <button type="button" class="btn" data-act="edit-setup">Change setup</button></section>
    <section><h2>Delete tournament</h2><p>This removes the bracket, results and forecasts for everyone.</p><button type="button" class="btn danger" data-act="delete">Delete tournament</button></section></div>`;
}

// ---- Actions ----
async function needPlayer(why) {
  if (S.t.player) return true;
  return openDialog(`<form class="stack"><h2>What is your name?</h2><p>${esc(why)}</p><label>Name<input name="name" maxlength="40" required autocomplete="nickname" value="${esc(recall('name', ''))}"></label>
    <p class="error" role="alert"></p><div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Continue</button></div></form>`, (d, close) => {
    $('form', d).onsubmit = async (e) => {
      e.preventDefault();
      const name = e.target.name.value.trim();
      try {
        const p = await call('POST', `t/${id}/join`, { id, data: { name } });
        rememberTournament(id, { player: p.token });
        remember('name', name);
        S.t.player = { id: p.id, name: p.name };
        close(true);
      } catch (err) { $('.error', d).textContent = err.message; }
    };
  });
}

let saving = false;
async function saveResult(key, value, { quietly = false } = {}) {
  if (saving) return;
  const { t } = S;
  if (!t.isAdmin && !(await needPlayer('It shows next to the results you enter.'))) return;
  const before = S.t.results[key] ?? null;
  const next = { ...S.t.results, [key]: value };
  if (value === null) delete next[key];
  const lost = compute(S.t, next).stale.length;
  if (lost && !(await confirmDialog('Clear later results?', `This changes who plays in later matches, so ${plural(lost, 'later result')} will be cleared.`, 'Change result', true))) return;
  saving = true;
  try {
    await call('PUT', `t/${id}/result`, { id, data: { key, value, expect: before } });
    delete S.drafts[key];
    await refresh();
    if (!quietly) toast(value === null ? 'Result cleared.' : 'Result saved.', lost ? null : { label: 'Undo', run: () => saveResult(key, before, { quietly: true }) });
  } catch (e) {
    toast(e.message);
    if (e.refresh) await refresh();
  } finally { saving = false; }
}

const savePicks = () => remember(`draft:${id}`, Object.keys(S.picks).length ? S.picks : null);
function setPick(key, value) {
  if (value === null) delete S.picks[key]; else S.picks[key] = value;
  S.picks = cleanPicks(S.t, S.t.results, S.picks);
  savePicks();
  draw();
}

function rankTap(key, value) {
  const gi = +key.split(':')[1];
  const forecast = S.forecasting;
  const g = S.state.groups[gi];
  const tie = key.endsWith(':tie');
  const pool = tie ? g.ties.flat() : S.t.config.groups[gi].items;
  const list = [...(S.drafts[key] || []), value];
  const left = pool.filter((x) => !list.includes(x));
  if (left.length === 1) list.push(left[0]);
  if (list.length < pool.length) { S.drafts[key] = list; return draw(); }
  if (forecast) { delete S.drafts[key]; return setPick(key, list); }
  S.drafts[key] = list.slice(0, -1);
  const answer = tie ? g.ties.map((c) => list.filter((x) => c.includes(x))) : list;
  return saveResult(key, answer).then(() => draw());
}

const actions = {
  async share() {
    const url = `${location.origin}/t/${id}`;
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ title: S.t.name, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    copy(url, 'Player link');
  },
  'copy-admin': () => copy(`${location.origin}/t/${id}#admin=${tournamentMemory(id).admin}`, 'Admin link'),
  'copy-me': () => copy(`${location.origin}/t/${id}#player=${tournamentMemory(id).player}`, 'Personal link'),
  result: (b) => {
    const { key, value } = b.dataset;
    if (S.forecasting) return setPick(key, S.picks[key] === value ? null : value);
    return saveResult(key, S.t.results[key] === value ? null : value);
  },
  clear: (b) => saveResult(b.dataset.key, null),
  rank: (b) => rankTap(b.dataset.key, b.dataset.value),
  unrank: (b) => { S.drafts[b.dataset.key] = S.drafts[b.dataset.key].filter((x) => x !== b.dataset.value); draw(); },
  rerank: (b) => { S.drafts[b.dataset.key] = []; draw(); },
  'cancel-rank': (b) => { delete S.drafts[b.dataset.key]; draw(); },
  'use-order': (b) => { delete S.drafts[b.dataset.key]; setPick(b.dataset.key, S.state.groups[+b.dataset.key.split(':')[1]].rows.map((r) => r.id)); },
  async forecast() {
    if (!(await needPlayer('Your forecast is saved under this name.'))) return;
    S.picks = cleanPicks(S.t, S.t.results, recall(`draft:${id}`, {}));
    S.forecasting = true;
    S.drafts = {};
    draw();
    scrollTo(0, 0);
  },
  'leave-forecast': () => { S.forecasting = false; S.drafts = {}; draw(); scrollTo(0, 0); if (Object.keys(S.picks).length) toast('Your picks are kept on this device until you save.'); },
  async 'save-forecast'(b) {
    b.disabled = true;
    try {
      const f = await call('POST', `t/${id}/forecasts`, { id, data: { picks: S.picks } });
      remember(`draft:${id}`, null);
      Object.assign(S, { forecasting: false, picks: {}, drafts: {}, tab: 'forecasts', open: f.id });
      await refresh();
      scrollTo(0, 0);
      toast('Forecast saved.');
    } catch (e) { toast(e.message); b.disabled = false; if (e.refresh) await refresh(); }
  },
  'open-forecast': (b) => { S.open = b.dataset.id; draw(); scrollTo(0, 0); },
  'close-forecast': () => { S.open = null; draw(); },
  async 'delete-forecast'(b) {
    if (!(await confirmDialog('Delete this forecast?', 'It cannot be brought back.', 'Delete forecast', true))) return;
    try { await call('DELETE', `t/${id}/forecasts/${b.dataset.id}`, { id }); S.open = null; await refresh(); } catch (e) { toast(e.message); }
  },
  'edit-setup': () => {
    S.editing = true;
    setupPage(main, S.t, async (saved) => {
      S.editing = false;
      if (saved) { S.drafts = {}; S.picks = {}; savePicks(); S.tab = 'bracket'; await refresh(); toast('Setup saved.'); } else draw();
      scrollTo(0, 0);
    });
  },
  async delete() {
    if (!(await confirmDialog('Delete this tournament?', 'Everyone loses the bracket, results and forecasts. This cannot be undone.', 'Delete tournament', true))) return;
    try { await call('DELETE', `t/${id}`, { id }); forgetTournament(id); location.href = '/'; } catch (e) { toast(e.message); }
  },
};

function onClick(e) {
  if (S.editing) return;
  const tab = e.target.closest('[data-tab]');
  if (tab) { S.tab = tab.dataset.tab; S.open = null; return draw(); }
  const b = e.target.closest('[data-act]');
  if (b && actions[b.dataset.act]) actions[b.dataset.act](b);
}
function onChange(e) {
  if (!S.editing && e.target.name === 'pw') {
    const box = $('input[name=password]', main);
    box.hidden = e.target.value !== 'set';
    if (!box.hidden) box.focus();
  }
}
async function onSubmit(e) {
  if (S.editing) return;
  e.preventDefault();
  const f = e.target, error = $('.error', f), button = $('button:not([type=button])', f);
  error.textContent = '';
  button.disabled = true;
  try {
    if (f.id === 'unlock') {
      const { accessToken } = await call('POST', `t/${id}/unlock`, { id, data: { passwordProof: await passwordProof(id, f.password.value) } });
      rememberTournament(id, { access: accessToken });
      await refresh();
    } else if (f.id === 'settings') {
      const v = Object.fromEntries(new FormData(f));
      const data = { name: v.name, description: v.description, resultsBy: v.resultsBy, forecastVisibility: v.forecastVisibility, locked: f.locked.checked };
      if (v.pw === 'none') data.passwordProof = '';
      if (v.pw === 'set') {
        if (!v.password.trim()) throw new Error('Type the new password first.');
        data.passwordProof = await passwordProof(id, v.password);
      }
      await call('PUT', `t/${id}/settings`, { id, data });
      await refresh();
      toast('Settings saved.');
    }
  } catch (err) { error.textContent = err.message; } finally { button.disabled = false; }
}
