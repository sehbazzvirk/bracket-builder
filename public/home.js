// Home page: a small working bracket, and the tournaments opened on this device.
import { compute } from './engine.js';
import { drawBracket } from './render.js';
import { allTournaments, esc, $, when } from './ui.js';

const demo = {
  id: 'demo',
  items: ['Mushroom', 'Pineapple', 'Pepperoni', 'Olives'].map((name, i) => ({ id: `i${i}`, name })),
  config: { groupMode: 'matchup', groups: [], points: { win: 3, draw: 1, loss: 0 }, draws: false, tiebreakers: [],
    playoff: { slots: [0, 1, 2, 3].map((i) => ({ t: 'i', id: `i${i}` })), third: false } },
};
let results = {};
function draw() {
  const state = compute(demo, results);
  $('#demo').innerHTML = drawBracket(demo, state, { mode: 'play' }).replace('<h2>Playoffs</h2>', '');
  $('#demo-note').textContent = state.champion ? `${demo.items.find((i) => i.id === state.champion).name} wins.` : 'Tap the winners.';
}
$('#demo').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act=result]');
  if (!b) return;
  const { key, value } = b.dataset;
  if (results[key] === value) delete results[key]; else results[key] = value;
  for (const k of compute(demo, results).stale) delete results[k];
  draw();
});
draw();

const mine = Object.entries(allTournaments()).filter(([, t]) => t.name).sort((a, b) => b[1].seen - a[1].seen);
if (mine.length) {
  $('#mine').hidden = false;
  $('#mine ul').innerHTML = mine.slice(0, 50).map(([id, t]) => `<li><a href="/t/${esc(id)}">${esc(t.name)}</a> <small>${t.finished ? 'Finished' : `Opened ${when(t.seen)}`}${t.admin ? ', you are the admin' : ''}</small></li>`).join('');
}
