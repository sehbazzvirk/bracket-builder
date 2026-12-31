// The setup form, used to create a tournament and to change one later.
import { autoPlayoff, checkSetup, ordinal, roundName, TIEBREAKERS, LIMITS } from './engine.js';
import { readSheets, guessColumns } from './sheet.js';
import { esc, $, recall, remember, rememberTournament, call, passwordProof, newId, toast, openDialog, confirmDialog, copy, plural, thumb } from './ui.js';

const letters = (i) => `Group ${String.fromCharCode(65 + i)}`;
const blank = () => ({
  name: '', description: '', items: [], groupsOn: true, playoffOn: true,
  groups: [0, 1, 2, 3].map((i) => ({ name: letters(i), items: [null, null, null, null] })),
  groupMode: 'matchup', draws: false, points: { win: 3, draw: 1, loss: 0 }, tiebreakers: ['h2h', 'wins', 'sb'],
  advance: 2, slots: null, custom: false, third: false,
  resultsBy: 'everyone', forecastVisibility: 'public', password: '',
});

export function setupPage(main, existing = null, onDone = null) {
  let D;
  if (existing) {
    const c = structuredClone(existing.config);
    D = { ...blank(), items: structuredClone(existing.items), groupsOn: c.groups.length > 0, playoffOn: c.playoff.slots.length > 0, groupMode: c.groupMode,
      draws: c.draws, points: c.points, tiebreakers: c.tiebreakers, slots: c.playoff.slots, custom: true, third: c.playoff.third };
    if (c.groups.length) D.groups = c.groups;
    D.advance = Math.max(1, ...c.playoff.slots.filter((s) => s.t === 'g').map((s) => s.p));
  } else D = { ...blank(), ...recall('setup', {}) };

  const save = () => { if (!existing) remember('setup', { ...D, password: '' }); };
  const root = document.createElement('div');
  root.className = 'page setup';
  main.replaceChildren(root);
  fixSlots();
  draw();

  // ---- Keeping the playoff in step with the groups ----
  function fixSlots() {
    if (!D.playoffOn) return;
    if (!D.groupsOn) {
      D.slots = (D.slots || []).map((s) => (s.t === 'g' ? { t: 'i', id: null } : s));
      if (D.slots.length < 2) D.slots = Array.from({ length: 8 }, () => ({ t: 'i', id: null }));
      return;
    }
    if (!D.custom || !D.slots) D.slots = autoPlayoff(D.groups.map((g) => g.items.length), D.advance);
    else D.slots = D.slots.map((s) => (s.t === 'g' && (!D.groups[s.g] || s.p > D.groups[s.g].items.length) ? { t: 'g', g: -1, p: 0 } : s));
  }
  function config() {
    return {
      groupMode: D.groupMode, draws: D.draws, points: D.points, tiebreakers: D.tiebreakers,
      groups: D.groupsOn ? D.groups : [],
      playoff: { slots: D.playoffOn ? D.slots : [], third: D.third && D.playoffOn && D.slots.length > 2 },
    };
  }
  /** Every spot that holds a catalogue item: [get, set, label] */
  function spots() {
    const out = [];
    if (D.groupsOn) D.groups.forEach((g) => g.items.forEach((_, i) => out.push({ get: () => g.items[i], set: (v) => { g.items[i] = v; }, where: g.name })));
    if (D.playoffOn) D.slots.forEach((s, i) => { if (s.t === 'i') out.push({ get: () => s.id, set: (v) => { s.id = v; }, where: `playoff match ${Math.floor(i / 2) + 1}` }); });
    return out;
  }

  // ---- Drawing ----
  function draw() {
    const byId = new Map(D.items.map((i) => [i.id, i]));
    const empty = spots().filter((s) => !s.get()).length;
    const pick = (value, data) => `<button type="button" class="slot ${value ? '' : 'empty'}" ${data}>${value ? `${thumb(byId.get(value))}<span>${esc(byId.get(value)?.name)}</span>` : 'Choose item'}</button>`;
    const radio = (name, value, label, help) => `<label class="check"><input type="radio" name="${name}" value="${value}" ${D[name] === value ? 'checked' : ''}><span>${label}${help ? `<small>${help}</small>` : ''}</span></label>`;
    const number = (label, attrs, value, min, max) => `<label class="num">${label}<input type="number" inputmode="numeric" ${attrs} value="${value}" min="${min}" max="${max}"></label>`;

    root.innerHTML = `
    <h1>${existing ? 'Change setup' : 'Create a tournament'}</h1>
    ${existing ? '' : `<section class="stack"><h2>Name</h2>
      <label>Tournament name<input data-text="name" maxlength="100" value="${esc(D.name)}" placeholder="Best pizza topping"></label>
      <label>Description (optional)<textarea data-text="description" maxlength="500" rows="2">${esc(D.description)}</textarea></label></section>`}

    <section class="stack"><h2>Catalogue</h2>
      <p>Import an Excel or CSV file with one item per row. Columns for category, description and image link are optional. <a href="/catalogue-template.xlsx" download>Download a template</a>.</p>
      <div class="row"><label class="btn ${D.items.length ? '' : 'primary'}">Import from Excel<input type="file" id="file" accept=".xlsx,.csv,.tsv,.txt" class="sr"></label>
        <button type="button" class="btn" data-do="type">Type items in</button>${D.items.length ? '<button type="button" class="btn" data-do="view-items">View catalogue</button>' : ''}</div>
      <p class="count">${D.items.length ? `${plural(D.items.length, 'item')} in the catalogue.` : 'No items yet.'}</p></section>

    <section class="stack"><h2>Group stage</h2>
      <label class="check"><input type="checkbox" data-flag="groupsOn" ${D.groupsOn ? 'checked' : ''}>Start with groups</label>
      ${D.groupsOn ? `<div class="row">${number('Number of groups', 'data-n="groups"', D.groups.length, 1, LIMITS.groups)}
          ${number('Items in every group', 'data-n="all-sizes"', D.groups.every((g) => g.items.length === D.groups[0].items.length) ? D.groups[0].items.length : '', 2, LIMITS.groupSize)}</div>
        <p class="hint">You can also give each group its own size below.</p>
        <fieldset><legend>How is each group decided?</legend>${radio('groupMode', 'matchup', 'Matchups', 'Every item faces every other item in its group. Points and places are worked out for you.')}
          ${radio('groupMode', 'ranking', 'Ranking', 'You agree on the final order of each group and enter it.')}</fieldset>
        ${D.groupMode === 'matchup' ? `<label class="check"><input type="checkbox" data-flag="draws" ${D.draws ? 'checked' : ''}>Allow draws</label>
          <div class="row">${number('Win', 'data-n="win"', D.points.win, -100, 100)}${D.draws ? number('Draw', 'data-n="draw"', D.points.draw, -100, 100) : ''}${number('Loss', 'data-n="loss"', D.points.loss, -100, 100)}</div>
          ${tiebreakers()}` : ''}
        <div class="row between"><h3>Who is in each group?</h3><div class="row"><button type="button" class="btn small" data-do="fill" ${D.items.length && empty ? '' : 'disabled'}>Fill empty spots at random</button>
          <button type="button" class="btn small" data-do="clear" ${spots().some((s) => s.get()) ? '' : 'disabled'}>Clear all</button></div></div>
        <div class="groups">${D.groups.map((g, gi) => `<div class="group"><div class="row nowrap"><input data-group-name="${gi}" maxlength="40" value="${esc(g.name)}" aria-label="Name of group ${gi + 1}">
          ${number('<span class="sr">Items in this group</span>', `data-n="size" data-g="${gi}"`, g.items.length, 2, LIMITS.groupSize)}</div>
          <ol class="slots">${g.items.map((v, i) => `<li>${pick(v, `data-group="${gi}" data-i="${i}"`)}</li>`).join('')}</ol></div>`).join('')}</div>` : ''}</section>

    <section class="stack"><h2>Playoffs</h2>
      <label class="check"><input type="checkbox" data-flag="playoffOn" ${D.playoffOn ? 'checked' : ''}>${D.groupsOn ? 'Finish with playoffs' : 'Playoffs'}</label>
      ${D.playoffOn ? playoffs(pick, number) : ''}</section>

    ${existing ? '' : `<section class="stack"><h2>Players</h2>
      <fieldset><legend>Who enters results?</legend>${radio('resultsBy', 'everyone', 'Every player')}${radio('resultsBy', 'admin', 'Only me')}</fieldset>
      <fieldset><legend>Who can see forecasts?</legend>${radio('forecastVisibility', 'public', 'Everyone, right away')}${radio('forecastVisibility', 'after', 'Everyone, once the tournament ends')}${radio('forecastVisibility', 'private', 'Only the person who made it')}</fieldset>
      <label>Password (optional)<input data-text="password" maxlength="100" autocomplete="off" value="${esc(D.password)}"><small>Players type this before they can see the bracket.</small></label></section>`}
    <div class="error" role="alert" id="problems"></div>
    <div class="row"><button type="button" class="btn primary" data-do="submit">${existing ? 'Save setup' : 'Create tournament'}</button>
      <button type="button" class="btn" data-do="${existing ? 'cancel' : 'reset'}">${existing ? 'Cancel' : 'Start over'}</button></div>`;
  }

  function tiebreakers() {
    const off = Object.keys(TIEBREAKERS).filter((k) => !D.tiebreakers.includes(k));
    return `<div class="stack"><h3>When items finish level on points</h3><p class="hint">Rules are used from top to bottom. If a tie is still left, players decide it on the bracket page.</p>
      <ol class="rules">${D.tiebreakers.map((k, i) => `<li><span>${TIEBREAKERS[k].name}<small>${TIEBREAKERS[k].help}</small></span>
        <div class="row"><button type="button" class="btn small" data-do="rule-up" data-k="${k}" ${i ? '' : 'disabled'}>Move up</button><button type="button" class="btn small" data-do="rule-off" data-k="${k}">Remove</button></div></li>`).join('')}</ol>
      ${off.length ? `<div class="row">${off.map((k) => `<button type="button" class="btn small" data-do="rule-on" data-k="${k}" title="${TIEBREAKERS[k].help}">Add ${TIEBREAKERS[k].name.toLowerCase()}</button>`).join('')}</div>` : ''}</div>`;
  }

  function playoffs(pick, number) {
    const sizes = [2, 4, 8, 16, 32, 64];
    const used = new Set(D.slots.filter((s) => s.t === 'g').map((s) => `${s.g}:${s.p}`));
    const options = (s) => {
      const value = s.t === 'g' ? `g:${s.g}:${s.p}` : s.t;
      const places = D.groupsOn ? D.groups.map((g, gi) => `<optgroup label="${esc(g.name)}">${g.items.map((_, p) => {
        const v = `g:${gi}:${p + 1}`;
        return `<option value="${v}" ${v === value ? 'selected' : ''} ${v !== value && used.has(`${gi}:${p + 1}`) ? 'disabled' : ''}>${ordinal(p + 1)} ${esc(g.name)}</option>`;
      }).join('')}</optgroup>`).join('') : '';
      return `${s.g === -1 ? '<option value="" selected>Choose</option>' : ''}${places}<option value="i" ${value === 'i' ? 'selected' : ''}>An item from the catalogue</option><option value="bye" ${value === 'bye' ? 'selected' : ''}>Bye (opponent goes through)</option>`;
    };
    const slot = (i) => {
      const s = D.slots[i];
      return `<div class="feed"><select data-slot="${i}" aria-label="Match ${Math.floor(i / 2) + 1}, side ${(i % 2) + 1}">${options(s)}</select>${s.t === 'i' ? pick(s.id, `data-slot-item="${i}"`) : ''}</div>`;
    };
    return `<div class="row">${D.groupsOn ? number('Advance from each group', 'data-n="advance"', D.advance, 1, LIMITS.groupSize) : ''}
        <label class="num">Playoff places<select data-n="places">${sizes.map((n) => `<option ${n === D.slots.length ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
      <h3>First round matches</h3>
      <p class="hint">${D.groupsOn ? 'Suggested so group winners meet runners-up from other groups. Change any side to set your own matches.' : 'Choose who faces who.'} Winners of matches 1 and 2 meet next, then 3 and 4, and so on.</p>
      ${D.groupsOn && D.custom ? '<div><button type="button" class="btn small" data-do="suggest">Use suggested matches</button></div>' : ''}
      ${D.groupsOn ? '' : `<div class="row"><button type="button" class="btn small" data-do="fill" ${D.items.length ? '' : 'disabled'}>Fill empty spots at random</button></div>`}
      ${D.slots.length ? `<ol class="matches">${Array.from({ length: D.slots.length / 2 }, (_, m) => `<li><strong>${roundName(0, Math.log2(D.slots.length)) === 'Final' ? 'Final' : `Match ${m + 1}`}</strong>${slot(m * 2)}<span class="v">v</span>${slot(m * 2 + 1)}</li>`).join('')}</ol>`
    : '<p class="error">At least two items have to advance. Raise the number that advance or add a group.</p>'}
      ${D.slots.length > 2 ? `<label class="check"><input type="checkbox" data-flag="third" ${D.third ? 'checked' : ''}>Play a third-place match</label>` : ''}`;
  }

  const redraw = () => { const y = scrollY; fixSlots(); save(); draw(); scrollTo(0, y); };

  // ---- Input ----
  root.oninput = (e) => {
    const el = e.target;
    if (el.dataset.text) { D[el.dataset.text] = el.value; save(); }
    if (el.dataset.groupName) { D.groups[+el.dataset.groupName].name = el.value; save(); }
  };
  root.onchange = async (e) => {
    const el = e.target, d = el.dataset;
    if (el.id === 'file') { const [file] = el.files; el.value = ''; if (file) await importFile(file); return; }
    if (d.flag) { D[d.flag] = el.checked; if (d.flag === 'groupsOn') { D.custom = false; if (!el.checked) D.slots = null; } return redraw(); }
    if (el.type === 'radio') { D[el.name] = el.value; return redraw(); }
    if (d.groupName) return redraw();
    if (d.slot) {
      const v = el.value.split(':');
      D.slots[+d.slot] = v[0] === 'g' ? { t: 'g', g: +v[1], p: +v[2] } : v[0] === 'i' ? { t: 'i', id: null } : { t: 'bye' };
      D.custom = true;
      return redraw();
    }
    if (!d.n) return;
    let n = Number(el.value);
    if (d.n === 'places') {
      const filler = () => (D.groupsOn ? { t: 'bye' } : { t: 'i', id: null });
      D.slots = Array.from({ length: n }, (_, i) => D.slots[i] || filler());
      D.custom = true;
      return redraw();
    }
    if (el.value === '' || !Number.isFinite(n)) return redraw();
    if (['win', 'draw', 'loss'].includes(d.n)) { D.points[d.n] = Math.max(-100, Math.min(100, n)); return redraw(); }
    n = Math.round(Math.max(+el.min, Math.min(+el.max, n)));
    const resize = (g, size) => { g.items = Array.from({ length: size }, (_, i) => g.items[i] ?? null); };
    if (d.n === 'groups') {
      const size = D.groups[0].items.length;
      D.groups = Array.from({ length: n }, (_, i) => D.groups[i] || { name: letters(i), items: Array(size).fill(null) });
    } else if (d.n === 'all-sizes') D.groups.forEach((g) => resize(g, n));
    else if (d.n === 'size') resize(D.groups[+d.g], n);
    else if (d.n === 'advance') { D.advance = n; D.custom = false; }
    redraw();
  };
  root.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.group) { const g = D.groups[+d.group]; return choose((v) => { g.items[+d.i] = v; }, g.items[+d.i]); }
    if (d.slotItem) { const s = D.slots[+d.slotItem]; return choose((v) => { s.id = v; }, s.id); }
    const i = D.tiebreakers.indexOf(d.k);
    switch (d.do) {
      case 'type': return typeItems();
      case 'view-items': return viewItems();
      case 'fill': return fill();
      case 'clear': spots().forEach((s) => s.set(null)); return redraw();
      case 'suggest': D.custom = false; return redraw();
      case 'rule-up': D.tiebreakers.splice(i - 1, 0, ...D.tiebreakers.splice(i, 1)); return redraw();
      case 'rule-off': D.tiebreakers.splice(i, 1); return redraw();
      case 'rule-on': D.tiebreakers.push(d.k); return redraw();
      case 'cancel': return onDone(false);
      case 'reset': if (await confirmDialog('Start over?', 'This clears everything on this page.', 'Start over', true)) { D = blank(); redraw(); scrollTo(0, 0); } return;
      case 'submit': return submit(b);
    }
  };

  function fill() {
    const used = new Set(spots().map((s) => s.get()));
    const pool = D.items.filter((i) => !used.has(i.id));
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const open = spots().filter((s) => !s.get());
    open.forEach((s) => { if (pool.length) s.set(pool.pop().id); });
    const left = spots().filter((s) => !s.get()).length;
    redraw();
    if (left) toast(`The catalogue ran out. ${plural(left, 'spot')} still empty.`);
  }

  // ---- Catalogue ----
  function addItems(list) {
    const have = new Set(D.items.map((i) => i.name.toLowerCase()));
    let next = D.items.reduce((m, i) => Math.max(m, Number(i.id.slice(1)) || 0), 0) + 1, added = 0, skipped = 0;
    for (const x of list) {
      const name = x.name?.trim().slice(0, 120);
      if (!name) continue;
      if (have.has(name.toLowerCase()) || D.items.length >= LIMITS.items) { skipped++; continue; }
      have.add(name.toLowerCase());
      const item = { id: `i${next++}`, name };
      if (x.category) item.category = x.category.slice(0, 80);
      if (x.note) item.note = x.note.slice(0, 300);
      if (/^https:\/\//i.test(x.image || '') && x.image.length <= 1000) item.image = x.image;
      D.items.push(item);
      added++;
    }
    redraw();
    toast(`${plural(added, 'item')} added.${skipped ? ` ${skipped} skipped as duplicates or over the limit.` : ''}`);
  }

  async function importFile(file) {
    let sheets;
    try { sheets = await readSheets(file); } catch (e) { return openDialog(`<h2>That file did not import</h2><p>${esc(e.message)}</p><div class="row end"><button type="button" class="btn" data-close>Close</button></div>`); }
    const rowsPicked = await openDialog('<div id="imp"></div>', (d, close) => {
      let s = 0, g = guessColumns(sheets[0].rows);
      const show = () => {
        const rows = sheets[s].rows, width = Math.max(...rows.map((r) => r.length));
        const label = (c) => (g.headings && rows[0][c] ? rows[0][c] : `Column ${c + 1}`);
        const select = (k, title, optional) => `<label>${title}<select data-col="${k}">${optional ? '<option value="-1">Not in this file</option>' : ''}${Array.from({ length: width }, (_, c) => `<option value="${c}" ${g.columns[k] === c ? 'selected' : ''}>${esc(label(c))}</option>`).join('')}</select></label>`;
        const data = rows.slice(g.headings ? 1 : 0).filter((r) => r[g.columns.name]);
        $('#imp', d).innerHTML = `<h2>Import ${esc(file.name)}</h2><div class="stack">
          ${sheets.length > 1 ? `<label>Sheet<select data-sheet>${sheets.map((x, i) => `<option value="${i}" ${i === s ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : ''}
          <label class="check"><input type="checkbox" data-headings ${g.headings ? 'checked' : ''}>The first row is headings</label>
          <div class="cols">${select('name', 'Item name')}${select('category', 'Category', true)}${select('note', 'Description', true)}${select('image', 'Image link', true)}</div>
          <p class="hint">First items: ${esc(data.slice(0, 4).map((r) => r[g.columns.name]).join(', ') || 'none found')}</p>
          <div class="row end"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" data-go ${data.length ? '' : 'disabled'}>Import ${plural(data.length, 'item')}</button></div></div>`;
        $('[data-go]', d).onclick = () => close(data.map((r) => Object.fromEntries(Object.entries(g.columns).map(([k, c]) => [k, c < 0 ? '' : r[c] || '']))));
      };
      d.onchange = (e) => {
        const t = e.target;
        if (t.matches('[data-sheet]')) { s = +t.value; g = guessColumns(sheets[s].rows); }
        if (t.matches('[data-headings]')) g.headings = t.checked;
        if (t.dataset.col) g.columns[t.dataset.col] = +t.value;
        show();
      };
      show();
    });
    if (rowsPicked) addItems(rowsPicked);
  }

  async function typeItems() {
    const text = await openDialog('<h2>Type items in</h2><label>One item per line<textarea rows="9"></textarea></label><div class="row end"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" data-go>Add items</button></div>',
      (d, close) => { $('[data-go]', d).onclick = () => close($('textarea', d).value); });
    if (text?.trim()) addItems(text.split('\n').map((name) => ({ name })));
  }

  async function viewItems() {
    const answer = await openDialog(`<h2>${plural(D.items.length, 'item')}</h2><ul class="catalogue">${D.items.map((i) => `<li>${thumb(i)}<span>${esc(i.name)}${i.category ? `<small>${esc(i.category)}</small>` : ''}</span><button type="button" class="btn small" data-drop="${esc(i.id)}">Remove</button></li>`).join('')}</ul>
      <div class="row end"><button type="button" class="btn danger" data-all>Remove all</button><button type="button" class="btn primary" data-close>Done</button></div>`, (d, close) => {
      d.addEventListener('click', (e) => {
        const drop = e.target.dataset.drop;
        if (drop) { remove([drop]); e.target.closest('li').remove(); $('h2', d).textContent = plural(D.items.length, 'item'); }
      });
      $('[data-all]', d).onclick = () => close('all');
    });
    if (answer === 'all') remove(D.items.map((i) => i.id));
    redraw();
  }
  function remove(ids) {
    const gone = new Set(ids);
    spots().forEach((s) => { if (gone.has(s.get())) s.set(null); });
    D.items = D.items.filter((i) => !gone.has(i.id));
  }

  async function choose(set, current) {
    if (!D.items.length) return toast('Import or type in some items first.');
    const taken = new Map(spots().filter((s) => s.get()).map((s) => [s.get(), s]));
    const answer = await openDialog(`<h2>Choose an item</h2><input type="search" placeholder="Search the catalogue" aria-label="Search the catalogue"><ul class="catalogue pick"></ul>
      <div class="row end">${current ? '<button type="button" class="btn" data-empty>Leave empty</button>' : ''}<button type="button" class="btn" data-close>Cancel</button></div>`, (d, close) => {
      const show = () => {
        const q = $('input', d).value.trim().toLowerCase();
        const hits = D.items.filter((i) => `${i.name} ${i.category || ''}`.toLowerCase().includes(q)).sort((a, b) => taken.has(a.id) - taken.has(b.id));
        $('ul', d).innerHTML = hits.slice(0, 150).map((i) => `<li><button type="button" data-id="${esc(i.id)}" ${i.id === current ? 'aria-current="true"' : ''}>${thumb(i)}<span>${esc(i.name)}<small>${esc([i.category, taken.has(i.id) ? `in ${taken.get(i.id).where}` : ''].filter(Boolean).join(', '))}</small></span></button></li>`).join('')
          || '<li class="hint">Nothing matches. Try fewer letters.</li>';
      };
      $('input', d).oninput = show;
      $('ul', d).onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) close({ id: b.dataset.id }); };
      if (current) $('[data-empty]', d).onclick = () => close({ id: null });
      show();
    });
    if (!answer || answer.id === current) return;
    // Choosing an item that is already placed swaps the two spots.
    if (answer.id && taken.has(answer.id)) taken.get(answer.id).set(current ?? null);
    set(answer.id);
    redraw();
  }

  // ---- Saving ----
  async function submit(button) {
    const errors = checkSetup(D.items, config());
    if (!existing && !D.name.trim()) errors.unshift('Give the tournament a name.');
    const box = $('#problems', root);
    if (errors.length) { box.innerHTML = `<p>Fix this first:</p><ul>${errors.slice(0, 6).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`; return; }
    box.textContent = '';
    button.disabled = true;
    const setup = { items: D.items, config: config() };
    try {
      if (existing) {
        const send = (reset) => call('PUT', `t/${existing.id}/structure`, { id: existing.id, data: { ...setup, reset } });
        try { await send(false); } catch (e) {
          if (!e.needsReset) throw e;
          if (!(await confirmDialog('Clear results and forecasts?', e.message, 'Save and clear', true))) return;
          await send(true);
        }
        return onDone(true);
      }
      const id = newId();
      const made = await call('POST', 'tournaments', { data: {
        id, name: D.name, description: D.description, resultsBy: D.resultsBy, forecastVisibility: D.forecastVisibility,
        passwordProof: D.password ? await passwordProof(id, D.password) : null, ...setup } });
      rememberTournament(made.id, { admin: made.adminKey, access: made.accessToken || undefined, name: D.name, seen: Date.now() });
      remember('setup', null);
      const link = `${location.origin}/t/${made.id}`;
      await openDialog(`<h2>${esc(D.name)} is ready</h2><p>Send the player link to your friends. Save the admin link somewhere safe, because it is the only way to manage this tournament from another device.</p>
        <div class="stack"><button type="button" class="btn primary" data-c="player">Copy player link</button><button type="button" class="btn" data-c="admin">Copy admin link</button><button type="button" class="btn" data-close>Open the bracket</button></div>`,
        (d) => { d.addEventListener('click', (e) => { const c = e.target.dataset.c; if (c) copy(c === 'admin' ? `${link}#admin=${made.adminKey}` : link, c === 'admin' ? 'Admin link' : 'Player link'); }); });
      location.href = link;
    } catch (e) { box.textContent = e.message; } finally { button.disabled = false; }
  }
}
