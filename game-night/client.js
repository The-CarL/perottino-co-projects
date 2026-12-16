'use strict';
const $ = id => document.getElementById(id);
const valid = value => typeof value === 'string' && /^[\w-]{32}$/.test(value);
const fragment = new URLSearchParams(location.hash.slice(1));
const invitedId = fragment.get('room');
const invitation = fragment.get('invite');
const invited = valid(invitedId) && valid(invitation);
const params = new URLSearchParams(location.search);
const hostEnabled = $('host-account').dataset.enabled === 'true';
let asHost = hostEnabled && !invited && params.get('host') === '1';
let roomId = params.get('room');
if (invited) roomId = invitedId;
let secret, pending, busy = false, signingOut = false, current, needsRefresh = false, accountEpoch = 0;
const createSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
  .replaceAll('+','-').replaceAll('/','_');
const status = text => { $('status').textContent = text; };
function clearHistory() {
  accountEpoch++;
  $('my-history').hidden = true;
  $('history-list').replaceChildren();
  $('history-status').textContent = '';
}
async function checkAccount() {
  clearHistory();
  const epoch = accountEpoch;
  $('sign-in').hidden = $('sign-out').hidden = $('account-retry').hidden = $('account-help').hidden = $('my-rooms').hidden = true;
  $('my-rooms-list').replaceChildren();
  $('my-rooms-status').textContent = '';
  const output = $('account-status');
  output.textContent = 'Checking your sign-in…';
  try {
    const response = await fetch('/auth/session', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (epoch !== accountEpoch) return;
    if (response.status === 204) {
      output.textContent = 'Signed in as a host.';
      $('sign-out').hidden = false;
      $('my-rooms').hidden = false;
      $('my-history').hidden = false;
    } else if (response.status === 401) {
      output.textContent = 'Not signed in.';
      $('sign-in').hidden = $('account-help').hidden = false;
    } else throw new Error('Unknown account state');
  } catch {
    if (epoch !== accountEpoch) return;
    output.textContent = 'Could not check your sign-in. You can try again.';
    $('account-retry').hidden = false;
  }
}
if (hostEnabled) {
  document.title = 'Signal Stack';
  document.querySelector('.tag').textContent = 'GAME NIGHT · SIGNAL STACK';
  $('preview-description').textContent = 'Play a private ordering game with 3–8 people. Rooms expire after 24 hours.';
  $('host-account').hidden = false;
  $('account-retry').addEventListener('click', checkAccount);
  $('my-rooms').addEventListener('click', async () => {
    $('my-rooms').disabled = true;
    const epoch = accountEpoch;
    const list = $('my-rooms-list'), output = $('my-rooms-status');
    list.replaceChildren();
    output.textContent = 'Looking for your active rooms…';
    try {
      const { rooms } = await api('host-rooms', {});
      if (epoch !== accountEpoch) return;
      list.replaceChildren(...rooms.map(room => {
        const item = document.createElement('li'), link = document.createElement('a');
        link.href = '/?' + new URLSearchParams({ room:room.roomId, host:'1' });
        link.textContent = `Resume as ${room.hostName} (expires ${new Date(room.expires*1000).toLocaleString()})`;
        item.append(link);
        return item;
      }));
      output.textContent = rooms.length ? 'Choose a room to resume.' : 'No active rooms.';
    } catch (error) { if (epoch === accountEpoch) output.textContent = error.message; }
    finally { $('my-rooms').disabled = false; }
  });
  $('my-history').addEventListener('click', async () => {
    const epoch = accountEpoch;
    const button = $('my-history'), output = $('history-status'), list = $('history-list');
    button.disabled = true;
    list.replaceChildren();
    output.textContent = 'Loading your completed rounds…';
    try {
      const { rounds } = await api('host-history', {});
      if (epoch !== accountEpoch) return;
      list.replaceChildren(...rounds.map(result => element('li',
        `${result.prompt} — ${scoreText(result)} — ${new Date(result.endedAt * 1000).toLocaleString()}`)));
      output.textContent = rounds.length ? 'Your most recent completed rounds (up to 100).' : 'No completed rounds yet.';
    } catch (error) { if (epoch === accountEpoch) output.textContent = error.message; }
    finally { button.disabled = false; }
  });
  $('sign-out').addEventListener('click', async () => {
    if (busy) return;
    signingOut = true;
    clearHistory();
    $('sign-out').hidden = true;
    $('my-rooms').hidden = true;
    $('my-rooms-list').replaceChildren();
    $('my-rooms-status').textContent = '';
    if (current?.host) {
      saveDraft(current, null);
      hideRoom();
    }
    $('account-status').textContent = 'Signing out…';
    try {
      const response = await fetch('/auth/logout', { method: 'POST', headers: { accept: 'application/json' },
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('Sign-out failed');
      const target = new URL((await response.json()).logout);
      if (target.protocol !== 'https:' || target.username || target.password || target.pathname !== '/logout') throw new Error('Invalid logout destination');
      location.replace(target.href);
    } catch {
      signingOut = false;
      $('account-status').textContent = 'Could not confirm sign-out. Check your sign-in before trying again.';
      $('account-retry').hidden = false;
    }
  });
  addEventListener('pagehide', () => {
    clearHistory();
    $('my-rooms-list').replaceChildren();
    if (current?.host) hideRoom();
  });
  addEventListener('pageshow', event => {
    if (!event.persisted) return;
    signingOut = false;
    checkAccount();
    if (asHost) { $('lobby').hidden = false; connect(); }
  });
  checkAccount();
}
const storage = id => 'signal-stack:seat:' + id;
function restore(id) { try { return localStorage.getItem(storage(id)); } catch { return null; } }
async function api(action, payload) {
  const response = await fetch('/api/'+action, { method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify(payload), cache:'no-store', signal:AbortSignal.timeout(8000) });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'Could not contact the room. Try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}
function hideRoom() {
  current = null;
  $('round').replaceChildren();
  $('lobby').hidden = true;
  $('share').hidden = true;
  $('invite').value = '';
  $('players').replaceChildren();
  $('seat').textContent = '';
}
function show(data) {
  if (current && draftKey(current) !== draftKey(data)) saveDraft(current, null);
  current = data;
  needsRefresh = false;
  $('entry').hidden = true;
  $('invite-wait').hidden = true;
  $('lobby').hidden = false;
  const mine = data.seats.find(s => s.id === data.seatId);
  $('seat').textContent = `Your seat: ${mine.name}${data.host ? ' (host)' : ''}`;
  $('players').replaceChildren(...data.seats.map(s => {
    const li = document.createElement('li');
    li.textContent = s.name + (s.role === 'host' ? ' (host)' : '') + (s.id === data.seatId ? ' — you' : '');
    return li;
  }));
  $('share').hidden = !data.host || Boolean(data.round && data.round.phase !== 'LOBBY');
  if (!$('share').hidden) $('invite').value = location.origin+'/#'+new URLSearchParams({room:data.roomId,invite:data.invite});
  else $('invite').value = '';
  renderRound(data);
}
const seatPayload = () => asHost ? { roomId, asHost: true } : { roomId, secret };
function reconnectFailure(e) {
  if (e.status === 404) {
    hideRoom();
    $('entry').hidden = false;
    $('entry-title').textContent = 'Room unavailable';
    $('name').hidden = true;
    $('entry').querySelector('label').hidden = true;
    $('enter').hidden = true;
    $('start').hidden = false;
    status('This room may have expired, or this seat no longer has access. You can start a new room.');
  } else if (e.status === 401 && hostEnabled) {
    hideRoom();
    status('Sign in, then choose Find my active rooms to recover your host seat.');
    checkAccount();
  } else {
    if (current?.round) { needsRefresh = true; renderRound(current); }
    status('Could not reconnect. Use Refresh room / reconnect to try again.');
  }
}
async function connect() {
  if (busy || signingOut || (!asHost && !valid(secret))) return;
  busy = true;
  const unfreeze = freezeRound();
  try {
    show(await api('state', seatPayload()));
    history.replaceState(null,'','/?room='+roomId+(asHost ? '&host=1' : ''));
    status('Connected to your original seat.');
  } catch(e) {
    reconnectFailure(e);
  }
  finally { busy = false; unfreeze(); }
}
async function enterRoom() {
  if (busy || signingOut) return;
  busy = true; $('enter').disabled = $('retry-join').disabled = true;
  try {
    const name = $('name').value;
    pending ??= createSecret();
    const data = await api(invited ? 'join' : 'create',invited ? { name,roomId,invite:invitation,secret:pending } : { name,secret:pending });
    if (data.waiting) {
      const wasWaiting = !$('invite-wait').hidden;
      $('entry').hidden = true;
      $('invite-wait').hidden = false;
      status('Not in the lobby yet.');
      if (!wasWaiting) $('invite-wait').querySelector('h2').focus();
      return;
    }
    roomId = data.roomId;
    asHost = hostEnabled && data.host;
    secret = asHost ? undefined : pending;
    pending = undefined;
    let saved = true;
    try { if (!asHost) localStorage.setItem(storage(roomId),secret); } catch { saved = false; }
    history.replaceState(null,'','/?room='+roomId+(asHost ? '&host=1' : ''));
    show(data);
    if (data.round) $('room-title').focus();
    status(saved ? 'Connected.' : 'This browser blocked saved seat access. Keep this tab open.');
  } catch(e) { status(e.message); }
  finally { busy = false; $('enter').disabled = $('retry-join').disabled = false; }
}
$('enter').addEventListener('click', enterRoom);
$('retry-join').addEventListener('click', enterRoom);
$('refresh').addEventListener('click', () => connect());
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('invite').value); status('Invite copied.'); }
  catch { $('invite').select(); status('Copy the selected invite link.'); }
});
if (valid(roomId) && (asHost || valid(secret = restore(roomId)))) {
  $('entry').hidden = true;
  $('lobby').hidden = false;
  status('Reconnecting…');
  connect();
} else if (invited) {
  $('entry-title').textContent = 'Join a private room'; $('enter').textContent = 'Join room';
  $('start').hidden = false;
} else if (location.hash || roomId) {
  $('entry-title').textContent = 'No saved seat on this browser'; $('name').hidden = true;
  $('entry').querySelector('label').hidden = true; $('enter').hidden = true; $('start').hidden = false;
  status('Reopen this room in the browser where you joined, or ask the host for an invite to join as a new player.');
}

// Drafts are tab-local and never sent without a current server view of this seat and phase.
function draftKey(data) {
  const round = data?.round;
  return round && ['CLUE', 'ORDER'].includes(round.phase)
    ? `signal-stack:draft:${data.roomId}:${data.seatId}:${round.id}:${round.phase}` : null;
}
function loadDraft(data) {
  try { return JSON.parse(sessionStorage.getItem(draftKey(data))); } catch { return null; }
}
function saveDraft(data, value) {
  const key = draftKey(data);
  if (!key) return;
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* Play still works when storage is unavailable. */ }
}
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function scoreText(result) {
  return result.percent === null ? 'Ended without a score' : `${result.percent}% — ${result.correct} of ${result.total} pairs correct`;
}
const clueText = clue => clue.text + (clue.label ? ` (duplicate ${clue.label})` : '');
function renderRound(data) {
  const { round, host } = data;
  const view = $('round');
  view.hidden = !round;
  if (!round) return;
  const roomTitle = $('room-title');
  const phaseChanged = roomTitle.dataset.phase !== round.phase;
  roomTitle.dataset.phase = round.phase;
  roomTitle.tabIndex = -1;
  roomTitle.textContent = { LOBBY: 'Room lobby', CLUE: 'Write a clue', ORDER: 'Order the clues', REVEAL: 'Round result',
    ENDED_WITHOUT_SCORE: 'Round ended' }[round.phase];
  const moveFocus = view.contains(document.activeElement) || (phaseChanged && $('lobby').contains(document.activeElement));
  view.replaceChildren();
  if (round.submitted) saveDraft(data, null);
  const say = text => view.append(element('p', text));
  const action = (text, run, disabled = false) => {
    const button = element('button', text);
    button.type = 'button';
    button.disabled = needsRefresh || disabled;
    button.addEventListener('click', run);
    view.append(button);
    return button;
  };
  if (needsRefresh) say('Refresh the room before taking another action.');
  if (round.phase === 'LOBBY') {
    say(round.promptsLeft ? 'The host can start with 3–8 seated players.' : 'No prompts left in this room. Start a new room to keep playing.');
    if (host) action('Start round', () => roundAction('start'), !round.promptsLeft || data.seats.length < 3);
  } else if (round.phase === 'CLUE') {
    say(`${round.prompt} · ${round.first} → ${round.last}`);
    say(`${round.clueCount} of ${round.players} clues locked.`);
    if (round.submitted) say('Your clue is locked. Refresh to check when everyone is ready.');
    else {
      say(`Your private position is ${round.position} of ${round.players}. Write a clue that fits that position. Don’t type the number.`);
      const label = element('label', 'Your clue (1–60 characters)');
      const input = element('input');
      input.id = label.htmlFor = 'clue-draft';
      input.autocomplete = 'off';
      input.disabled = needsRefresh;
      const saved = loadDraft(data);
      if (typeof saved === 'string') input.value = saved;
      input.addEventListener('input', () => saveDraft(data, input.value));
      view.append(label, input);
      action('Lock clue', () => roundAction('clue', { text: input.value }));
    }
  } else if (round.phase === 'ORDER') {
    say(`${round.prompt} · ${round.first} → ${round.last}`);
    say(`${round.ballotCount} of ${round.players} orders locked.`);
    if (round.submitted) say('Your order is locked. Refresh to check for the result.');
    else {
      say(`Move each clue into place, from ${round.first} to ${round.last}, then lock your order.`);
      const lookup = new Map(round.clues.map(clue => [clue.id, clue]));
      const saved = loadDraft(data);
      const order = Array.isArray(saved) && saved.length === lookup.size && new Set(saved).size === lookup.size &&
        saved.every(key => lookup.has(key)) ? saved : [...lookup.keys()];
      const list = element('ol');
      const update = () => {
        list.replaceChildren(...order.map((key, i) => {
          const text = clueText(lookup.get(key));
          const item = element('li');
          item.append(element('span', text));
          const controls = element('div');
          controls.className = 'move-controls';
          for (const [step, direction] of [[-1, 'up'], [1, 'down']]) {
            const button = element('button', `Move ${direction}`);
            button.type = 'button';
            button.setAttribute('aria-label', `Move ${text} ${direction}`);
            button.disabled = needsRefresh || i + step < 0 || i + step >= order.length;
            button.addEventListener('click', () => {
              const next = i + step;
              [order[i], order[next]] = [order[next], order[i]];
              saveDraft(data, order);
              update();
              const buttons = list.children[next].querySelectorAll('button');
              const same = buttons[step < 0 ? 0 : 1];
              (same.disabled ? buttons[step < 0 ? 1 : 0] : same).focus();
              status(`Moved ${text} to position ${next + 1} of ${order.length}.`);
            });
            controls.append(button);
          }
          item.append(controls);
          return item;
        }));
      };
      update();
      view.append(list);
      action('Lock order', () => roundAction('ballot', { order }));
    }
    if (host && round.canReveal) action('Reveal now', () => {
      if (confirm('Reveal now? Players who haven’t locked an order won’t count toward the score.')) roundAction('reveal');
    });
  } else {
    say(`${round.prompt} — ${scoreText(round.result)}`);
    say(`${round.result.ballots} of ${round.result.players} players locked an order.`);
    if (round.answer) {
      say(`Correct order: ${round.first} → ${round.last}`);
      const answer = element('ol');
      answer.append(...round.answer.map(clue => element('li', clueText(clue))));
      view.append(answer);
    }
    if (host) action('Replay — return to lobby', () => roundAction('replay'));
    else say('Refresh to check if the host has returned to the lobby.');
  }
  if (host && ['CLUE', 'ORDER'].includes(round.phase)) action('End without a score', () => {
    if (confirm('End this round for everyone without a score?')) roundAction('end');
  });
  if (moveFocus) roomTitle.focus();
}
// Keep the submitted draft visible, but prevent edits until the server
// confirms what happened. Do not re-enable controls disabled by room state.
function freezeRound() {
  const controls = [...$('round').querySelectorAll('input:enabled, button:enabled')];
  const focused = controls.includes(document.activeElement) ? document.activeElement : null;
  if (focused) $('room-title').focus();
  for (const control of controls) control.disabled = true;
  return () => {
    if (needsRefresh) return;
    for (const control of controls) if (control.isConnected) control.disabled = false;
    if (focused?.isConnected && document.activeElement === $('room-title')) focused.focus();
  };
}
async function roundAction(action, extra = {}) {
  if (busy || signingOut || needsRefresh || !current?.round) return;
  const previous = current.round;
  busy = true;
  const unfreeze = freezeRound();
  status('Updating the room…');
  try {
    show(await api(action, { ...seatPayload(), phase: previous.phase, roundId: previous.id, ...extra }));
    status(action === 'clue' ? 'Clue locked.' : action === 'ballot' ? 'Order locked.' : 'Room updated.');
  } catch (error) {
    if (error.status === 400) { status(error.message); return; }
    // Never resubmit automatically. First ask the server what this seat can do now.
    needsRefresh = true;
    status('Checking whether the room accepted that action…');
    try {
      const data = await api('state', seatPayload());
      show(data);
      const latest = data.round;
      if (latest?.id === previous.id && latest.phase === previous.phase) {
        status(latest.submitted ? 'The server shows your submission is locked.' : 'The room was refreshed. Your action is not confirmed; review the room before trying again.');
      } else status('The round has moved on. The screen shows the current server state.');
    } catch (readError) {
      if (readError.status === 401 || readError.status === 404) {
        reconnectFailure(readError);
      } else {
        renderRound(current);
        status('Could not confirm that action. Refresh to check server status before trying again.');
      }
    }
  } finally { busy = false; unfreeze(); }
}
