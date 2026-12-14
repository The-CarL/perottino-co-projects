'use strict';

const $ = id => document.getElementById(id);
const currency = value => `${value < 0 ? '−' : ''}$${Math.abs(value).toLocaleString('en-US')}`;
const venues = new Map([['Print Yard', 'print'], ['Circuit Shed', 'circuit'], ['Build Grove', 'build']]);
const storageKey = 'field-day-plan-2027';
const isBudget = value => Number.isSafeInteger(value) && value >= 0;
let ids = new Set();
let sessions = [];
let byId = new Map();
let loaded = false;
let pendingScore;
let budget = 50;
let walk = false;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  walk = saved?.walk === true;
  if (isBudget(saved?.budget)) budget = saved.budget;
  if (Array.isArray(saved?.ids)) ids = new Set(saved.ids.filter(id => typeof id === 'string'));
} catch { /* The planner still works in this tab if storage is unavailable. */ }
$('budget').value = budget;
$('walk').checked = walk;

const duration = session => `${session.start}–${session.end}`;
const price = session => session.price ? currency(session.price) : 'Free';
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};

function save() {
  try { localStorage.setItem(storageKey, JSON.stringify({ ids: [...ids], budget, walk })); }
  catch { /* Keep editing even when storage is unavailable. */ }
}

function card(session, itinerary) {
  const item = node('li', '', 'card');
  const content = node('div');
  const metadata = node('p', `${duration(session)} `, 'metadata');
  metadata.append(node('span', session.venue, venues.get(session.venue)));
  content.append(metadata, node('h3', session.title), node('p', `${session.theme} · ${price(session)}`));
  const active = ids.has(session.id);
  const action = active ? 'Remove' : 'Add';
  const button = node('button', action);
  button.type = 'button';
  button.setAttribute('aria-label', `${action} ${session.title}`);
  if (active && !itinerary) button.classList.add('selected-action');
  button.addEventListener('click', () => {
    if (active) ids.delete(session.id);
    else ids.add(session.id);
    save();
    renderLists();
    if (itinerary) {
      const buttons = Array.from($('selected').querySelectorAll('button'));
      const index = sessions.filter(s => ids.has(s.id) && s.start < session.start).length;
      (buttons[index] || buttons.at(-1) || $('itinerary-heading')).focus();
    } else {
      programButtons.get(session.id)?.focus();
    }
    $('action-status').textContent = `${active ? 'Removed' : 'Added'} ${session.title}.`;
    score();
  });
  item.append(content, button);
  if (!itinerary) programButtons.set(session.id, button);
  return item;
}

const programButtons = new Map();
function renderProgram() {
  if (!loaded) return;
  const theme = $('theme').value;
  const venue = $('venue').value;
  const visible = sessions.filter(s => (!theme || s.theme === theme) && (!venue || s.venue === venue));
  programButtons.clear();
  $('sessions').replaceChildren(...visible.map(s => card(s, false)));
  $('program-status').textContent = visible.length
    ? `${visible.length} of ${sessions.length} sessions`
    : 'No sessions match. Clear filters to see the program.';
}

function renderLists() {
  renderProgram();
  const selected = sessions.filter(s => ids.has(s.id));
  $('selected').replaceChildren(...selected.map(s => card(s, true)));
  $('itinerary-empty').hidden = selected.length > 0;
  renderConflicts();
}

function renderConflicts() {
  if (!loaded) return;
  const { findConflicts, walkingMinutes } = fieldDayConflicts;
  const conflicts = findConflicts(sessions.filter(s => ids.has(s.id)), walk);
  const details = conflicts.map(({ ids: [a, b], type, gapMinutes }) => {
    const [first, second] = [byId.get(a), byId.get(b)];
    if (type === 'walking') {
      const gap = gapMinutes === 0 ? 'no time to walk between venues'
        : `only ${gapMinutes} ${gapMinutes === 1 ? 'minute' : 'minutes'} between venues`;
      return node('li', `Tight connection: ${first.title} → ${second.title}: ${gap}. Allow ${walkingMinutes} minutes to walk.`);
    }
    const end = first.end < second.end ? first.end : second.end;
    return node('li', `${first.title} and ${second.title} overlap ${second.start}–${end}.`);
  });
  $('conflicts').replaceChildren(...details);
  const tight = conflicts.filter(conflict => conflict.type === 'walking').length;
  const overlaps = conflicts.length - tight;
  const summary = [];
  if (overlaps) summary.push(`${overlaps} time ${overlaps === 1 ? 'overlap' : 'overlaps'}`);
  if (tight) summary.push(`${tight} tight ${tight === 1 ? 'connection' : 'connections'}`);
  const message = summary.length ? `${summary.join(' and ')}. See your itinerary.`
    : walk ? 'No time overlaps or tight connections.' : 'No time overlaps.';
  const status = $('conflict-status');
  if (status.textContent !== message) status.textContent = message;
  status.classList.toggle('warning', conflicts.length > 0);
}

function status(text, warning = false) {
  const region = $('plan-status');
  if (region.textContent !== text) region.textContent = text;
  region.classList.toggle('warning', warning);
}

async function score({ keepTotals = false } = {}) {
  if (!loaded) return;
  pendingScore?.abort();
  $('retry-plan').hidden = true;
  if (!keepTotals) {
    $('total').textContent = '—';
    $('remaining').textContent = '—';
    $('remaining').classList.remove('warning');
  }
  if (!isBudget($('budget').valueAsNumber)) {
    status('Plan check paused until the budget is valid.');
    return;
  }
  const controller = new AbortController();
  pendingScore = controller;
  if (!keepTotals) status('Checking your plan…');
  try {
    const response = await fetch('/api/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...ids], budget, walk }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('Plan check failed');
    const plan = await response.json();
    if (controller.signal.aborted) return;
    $('total').textContent = currency(plan.total);
    $('remaining').textContent = currency(plan.remaining);
    const over = plan.remaining < 0;
    $('remaining').classList.toggle('warning', over);
    const budgetStatus = over ? `${currency(-plan.remaining)} over budget`
      : plan.remaining === 0 ? 'Exactly on budget' : `${currency(plan.remaining)} left in your budget`;
    status(`${budgetStatus}.`, over);
  } catch {
    if (controller.signal.aborted) return;
    status('Could not check the plan. Your selections are unchanged.', true);
    $('retry-plan').hidden = false;
  }
}

async function loadProgram() {
  $('retry-program').hidden = true;
  $('program-status').textContent = 'Loading the program…';
  try {
    const response = await fetch('/api/program');
    if (!response.ok) throw new Error('Program request failed');
    const program = await response.json();
    sessions = [...program.sessions].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
    byId = new Map(sessions.map(s => [s.id, s]));
    ids = new Set([...ids].filter(id => byId.has(id)));
    for (const key of ['theme', 'venue']) {
      $(key).append(...Array.from(new Set(sessions.map(s => s[key]))).sort().map(value => new Option(value, value)));
    }
    loaded = true;
    renderLists();
    score();
  } catch {
    $('program-status').textContent = 'Could not load the program. Please retry.';
    $('retry-program').hidden = false;
  }
}

$('theme').addEventListener('change', renderProgram);
$('venue').addEventListener('change', renderProgram);
$('clear').addEventListener('click', () => {
  $('theme').value = '';
  $('venue').value = '';
  renderProgram();
});
$('budget').addEventListener('input', () => {
  const value = $('budget').valueAsNumber;
  const valid = isBudget(value);
  $('budget-error').hidden = valid;
  $('budget').setAttribute('aria-invalid', String(!valid));
  if (valid) {
    budget = value;
    save();
  }
  score();
});
$('retry-program').addEventListener('click', loadProgram);
$('walk').addEventListener('change', () => {
  walk = $('walk').checked;
  save();
  renderConflicts();
  score({ keepTotals: true });
});
$('retry-plan').addEventListener('click', () => score());
loadProgram();
