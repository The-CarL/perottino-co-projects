const $ = id => document.getElementById(id);
const codePattern = /^[A-F0-9]{8}$/;
const link = code => new URL(`/?room=${code}`, location.origin).href;
let room = new URL(location.href).searchParams.get('room')?.trim().toUpperCase() ?? '';
if (!codePattern.test(room)) room = '';
let authenticated = false;
let checking = false;
let busy = false;
let state;
let ws;
let pending;
let counter = 0;
let generation = 0;
let retry;
let watchdog;
let pulse;
let probeAt = 0;
let delay = 500;
let displayedCode;
let displayedRound;
const notices = {
  room_not_found: 'No room has that code. Check it with your host.',
  bad_code: 'Enter the eight-character room code.',
  room_full: 'This room is full.',
  already_started: 'The round has started. Only returning players can join.',
  need_three_players: 'At least three players must join before you can start.',
  host_only: 'Only the host can start a round.',
  round_in_progress: 'A round is already in progress.',
  round_closed: 'The round has already been revealed.',
  stale_round: 'That round has ended. Use the current choices.',
};
const notice = text => { $('notice').textContent = text; };
const status = text => { $('status').textContent = text; };
const connected = () => ws?.readyState === WebSocket.OPEN;

function render() {
  $('access').hidden = authenticated || checking;
  $('lobby').hidden = !authenticated || !!state;
  $('room').hidden = !authenticated || !state;
  $('unlock').disabled = busy;
  const ready = connected() && !pending && navigator.onLine;
  $('create').disabled = $('join').disabled = !ready;
  if (!state || !authenticated) return;
  $('room-code').textContent = state.code;
  $('count').textContent = `${state.count} of 8 seats filled`;
  if (displayedCode !== state.code) {
    displayedCode = state.code;
    $('share').open = false;
    $('room-link').value = link(state.code);
    $('qr').hidden = true;
    $('qr').removeAttribute('src');
  }
  const r = state.round;
  const start = $('start');
  start.hidden = !state.host || r?.stage === 'choosing';
  start.disabled = !ready || state.count < 3;
  start.textContent = r ? 'Start another round' : 'Start round';
  const roundKey = JSON.stringify([r, ready, state.count, state.host]);
  if (displayedRound === roundKey) return;
  displayedRound = roundKey;
  const container = $('round');
  container.replaceChildren();
  const text = (tag, value) => {
    const el = document.createElement(tag);
    el.textContent = value;
    container.append(el);
    return el;
  };
  if (!r) {
    text('p', state.count < 3 ? 'At least three players are needed.' : state.host ? 'Ready when you are.' : 'Waiting for the host to start.');
    return;
  }
  if (r.stage === 'revealed') {
    text('h3', 'The room chose…');
    r.choices.forEach((choice, i) => text('p', `${choice}: ${r.totals[i]}`));
    return;
  }
  text('h3', 'What happens next?');
  text('p', `${r.submitted} of ${state.count} players have chosen. Choices are private until the reveal.`);
  if (r.ownChoice !== null) text('p', `Your choice: ${r.choices[r.ownChoice]}`);
  r.choices.forEach((choice, i) => {
    const button = text('button', choice);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(r.ownChoice === i));
    button.disabled = !ready || r.ownChoice === i;
    button.addEventListener('click', () => send('choose', { round: r.id, choice: i }));
  });
}

function setRoom(code) {
  room = code;
  history.replaceState(null, '', code ? link(code) : '/');
}
function stopSocket() {
  generation++;
  clearTimeout(retry);
  clearTimeout(watchdog);
  clearInterval(pulse);
  const previous = ws;
  ws = undefined;
  if (previous) previous.close();
  if (pending?.type === 'create') notice('Room creation could not be confirmed. It was not retried.');
  pending = undefined;
  probeAt = 0;
}
function reconnect() {
  stopSocket();
  status(navigator.onLine ? 'Connection interrupted. Reconnecting…' : 'Offline. Reconnects automatically when back online.');
  render();
  if (!navigator.onLine || document.hidden) return;
  retry = setTimeout(connect, delay);
  delay = Math.min(delay * 2, 8000);
}
async function connect() {
  stopSocket();
  if (!navigator.onLine || document.hidden) { reconnect(); return; }
  const attempt = generation;
  checking = true;
  status(state ? 'Restoring your room…' : 'Checking access…');
  render();
  try {
    const response = await fetch('/session', { signal: AbortSignal.timeout(8000) });
    if (attempt !== generation) return;
    checking = false;
    if (response.status === 401) {
      authenticated = false;
      state = undefined;
      status('Enter your personal invite to continue.');
      render();
      return;
    }
    if (response.status !== 204) { reconnect(); return; }
    authenticated = true;
  } catch {
    if (attempt === generation) { checking = false; reconnect(); }
    return;
  }
  status('Connecting…');
  const socket = new WebSocket(new URL('/live', location.origin.replace(/^http/, 'ws')));
  ws = socket;
  watchdog = setTimeout(reconnect, 8000);
  socket.addEventListener('open', () => {
    if (attempt !== generation) return;
    clearTimeout(watchdog);
    if (room) send('join', { code: room }, true);
    else { delay = 500; status('Connected'); render(); }
    pulse = setInterval(() => {
      if (!connected() || document.hidden) return;
      if (probeAt) {
        if (Date.now() - probeAt >= 9000) reconnect();
        return;
      }
      probeAt = Date.now();
      socket.send('{"type":"ping"}');
    }, 5000);
  });
  socket.addEventListener('close', () => { if (attempt === generation) reconnect(); });
  socket.addEventListener('message', event => {
    if (attempt !== generation) return;
    const message = JSON.parse(event.data);
    if (message.type === 'pong') { probeAt = 0; return; }
    const completed = pending && message.requestId === pending.id ? pending : null;
    if (completed) { pending = undefined; clearTimeout(watchdog); }
    if (message.type === 'state') {
      if (completed?.type === 'create' || completed?.type === 'join') setRoom(message.code);
      if (message.code !== room) return;
      state = message;
      delay = 500;
      status('Connected');
    } else if (message.type === 'error' && completed) {
      if (completed.auto) { state = undefined; setRoom(''); }
      status('Connected');
      notice(notices[message.code] ?? 'That action could not be completed. Try again.');
    }
    render();
  });
}
function send(type, fields = {}, auto = false) {
  if (!connected() || pending) return;
  if (!auto) notice('');
  pending = { type, auto, id: String(++counter) };
  ws.send(JSON.stringify({ type, ...fields, requestId: pending.id }));
  watchdog = setTimeout(reconnect, 8000);
  render();
}
$('invite-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  notice('');
  const invite = $('invite');
  const token = invite.value.trim();
  invite.value = '';
  render();
  try {
    const response = await fetch('/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }), signal: AbortSignal.timeout(8000),
    });
    if (response.status === 204) connect();
    else notice(response.status === 401 ? 'That invite was not accepted.' : 'Could not check your invite. Try again.');
  } catch { notice('Could not reach the server. Check your connection and try again.'); }
  finally { busy = false; render(); }
});
$('code').value = room;
$('join-form').addEventListener('submit', event => {
  event.preventDefault();
  const code = $('code').value.trim().toUpperCase();
  if (codePattern.test(code)) send('join', { code });
  else notice(notices.bad_code);
});
$('create').addEventListener('click', () => send('create'));
$('start').addEventListener('click', () => send('start'));
$('leave').addEventListener('click', () => {
  $('code').value = state?.code ?? '';
  state = undefined;
  setRoom('');
  notice('');
  connect();
});
$('share').addEventListener('toggle', () => {
  if (!$('share').open || !state || $('qr').hasAttribute('src')) return;
  $('qr').hidden = false;
  $('qr').src = `/room-qr?room=${state.code}`;
});
$('qr').addEventListener('error', () => {
  $('qr').hidden = true;
  $('qr').removeAttribute('src');
  notice('The QR could not load. You can still share the link or room code.');
});
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('room-link').value); notice('Room link copied.'); }
  catch { $('room-link').select(); notice('Select and copy the room link.'); }
});
window.addEventListener('offline', reconnect);
window.addEventListener('online', connect);
window.addEventListener('pageshow', event => { if (event.persisted) connect(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy) connect(); });
connect();
