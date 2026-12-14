'use strict';

const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Secret Pick</title><link rel="stylesheet" href="/game.css"><script defer src="/game.js"></script>
<main><header><strong>Game Night</strong><small>Secret Pick · One turn</small></header><h1 id="title">Secret Pick</h1><p id="hint"></p><p id="progress" role="status"></p><div id="actions"></div><p id="notice" role="status"></p><p id="error" role="status"></p><footer id="build"></footer></main></html>`;
const css = `*{box-sizing:border-box}body{margin:0;background:#140f24;color:#f8f4ff;font:1.05rem/1.5 system-ui,sans-serif}main{max-width:30rem;margin:auto;padding:1.25rem}header{display:flex;flex-wrap:wrap;gap:.5rem;justify-content:space-between;border-bottom:1px solid #796b92;padding-bottom:1rem}small,footer,#progress{color:#d8caed}h1{line-height:1.15}#actions{display:grid;gap:.65rem}input,button{display:block;width:100%;min-height:48px;padding:.6rem .8rem;border-radius:.6rem;font:inherit}input{border:1px solid #9888b1;background:#fff;color:#140f24}button{background:#dfcdfc;color:#1b0c33;border:1px solid #dfcdfc;font-weight:700;text-align:left}button:disabled{opacity:.65}button:focus-visible,input:focus-visible{outline:3px solid #ffe18e;outline-offset:2px}#error{color:#ffd0cb}footer{font-size:.75rem;overflow-wrap:anywhere}`;

function client() {
  const el = id => document.getElementById(id);
  const text = (id, value) => { el(id).textContent = value; };
  const room = /^#room=([a-f0-9]{24})$/.exec(location.hash)?.[1];
  const labels = ['Movie marathon', 'Board game night', 'Late-night diner'];
  let token, state, busy = false, timer, failures = 0;
  const storage = id => `secret-pick:${id}`;
  const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
  const url = id => `${location.origin}/#room=${id}`;
  function button(label, action, disabled = false) {
    const b = document.createElement('button');
    b.textContent = label; b.disabled = disabled || busy;
    b.addEventListener('click', action); el('actions').append(b); return b;
  }
  function field(label, type, value = '') {
    const wrapper = document.createElement('label'); wrapper.textContent = label;
    const input = document.createElement('input'); input.type = type; input.value = value;
    input.autocomplete = 'off'; input.readOnly = type === 'url'; wrapper.append(input);
    el('actions').append(wrapper); return input;
  }
  async function request(action, payload, key) {
    const headers = {Authorization: `Bearer ${token}`};
    if (payload) headers['Content-Type'] = 'application/json';
    if (key) headers['X-Game-Night-Pilot-Key'] = key;
    const path = '/api/rooms' + (room ? `/${room}` : '') + (action ? `/${action}` : '');
    const r = await fetch(path, {method: payload ? 'POST' : 'GET', headers,
      body: payload ? JSON.stringify(payload) : undefined, signal: AbortSignal.timeout(8000)});
    if (!r.ok) {
      const obj = await r.json().catch(() => ({}));
      throw Object.assign(new Error(obj.error || 'Could not connect. Try again.'), {status: r.status});
    }
    const next = await r.json();
    if (!state || next.revision >= state.revision) state = next;
  }
  function schedule() {
    clearTimeout(timer);
    if (!room || !state || state.stage === 'revealed' || busy || document.hidden) return;
    timer = setTimeout(poll, Math.min(15000, 1700 * 2 ** failures) + Math.random() * 900);
  }
  async function poll() {
    if (busy || document.hidden) return;
    const before = state?.revision, stage = state?.stage;
    try {
      await request();
      if (busy) return;
      if (failures) text('error', '');
      failures = 0;
      if (before !== state.revision) {
        if (stage === 'lobby' && state.stage === 'lobby' && el('lobby-count')) updateLobby();
        else render();
      }
    } catch (e) {
      if (busy) return;
      if (e.status === 404) { clearTimeout(timer); text('error', e.message); el('actions').replaceChildren(); state = null; return; }
      failures++; text('error', 'Connection interrupted. Reconnecting…');
    }
    schedule();
  }
  async function act(action, payload, key) {
    if (busy) return;
    busy = true; clearTimeout(timer); text('error', ''); text('notice', '');
    el('actions').querySelectorAll('button').forEach(b => { b.disabled = true; });
    let navigating = false;
    try {
      await request(action, payload, key);
      if (!room) {
        localStorage.setItem(storage(state.id), token);
        history.replaceState(null, "", url(state.id));
        location.reload(); navigating = true; return;
      }
    } catch (e) {
      text('error', !room && !e.status ? 'Room creation was not confirmed. Check your connection before creating another room.' : e.message);
    } finally {
      if (!navigating) { busy = false; render(); schedule(); }
    }
  }
  function updateLobby() {
    const full = state.players.length === 4;
    text('hint', state.isHost
      ? (full ? 'All four are here. Start the turn.' : 'Send this link to three friends. Start when 4 of 4 have joined.')
      : 'The host starts when all four have joined.');
    text('lobby-count', `${state.players.length} of 4 joined`);
    if (state.isHost) el('start-turn').disabled = !full || busy;
  }
  function render() {
    el('actions').replaceChildren(); text('progress', '');
    if (!state && !room) {
      text('title', 'Host Secret Pick'); text('hint', 'Start a private room and invite three friends. Have a room link? Open it to join.');
      const key = field('Pilot host key', 'password');
      button('Create room', () => act('', {}, key.value.trim())); return;
    }
    if (!state) {
      text('title', 'Join Secret Pick'); text('hint', 'Join your friends for one turn. No account needed.');
      button('Join room', () => act('join', {})); return;
    }
    const host = state.isHost;
    text('progress', `You’re Player ${state.you}${host ? ' · Host' : ''}`);
    if (state.stage === 'lobby') {
      text('title', host ? 'Invite your friends' : 'You’re in');
      if (host) {
        button('Copy invite link', async () => {
          try {
            await navigator.clipboard.writeText(url(room));
            if (state?.stage === 'lobby') text('notice', 'Invite link copied. Paste it into a message to your friends.');
          } catch {
            const invite = el('actions').querySelector('input[type="url"]');
            if (!invite) return;
            invite.focus(); invite.select();
            text('notice', 'Copy the selected link, then paste it into a message. On a phone, touch and hold the link if needed.');
          }
        });
        field('Room link', 'url', url(room));
      }
      const count = document.createElement('div');
      count.setAttribute('role', 'status');
      count.id = 'lobby-count';
      el('actions').append(count);
      if (host) button('Start turn', () => act('start', {})).id = 'start-turn';
      updateLobby();
    } else if (state.stage === 'picking') {
      const locked = state.players.filter(p => p.picked).length;
      if (state.picked) {
        text('title', 'Locked in');
        const remaining = 4 - locked;
        const waiting = remaining ? `Waiting for ${remaining} ${remaining === 1 ? 'player' : 'players'}.` : 'Everyone is locked in.';
        const next = host
          ? (remaining ? 'Reveal unlocks when everyone is locked in.' : 'Reveal and score when you’re ready.')
          : 'No action needed. The host reveals when everyone is locked in.';
        text('hint', `${waiting} Choices stay hidden until the reveal. ${next}`);
        if (host) button('Reveal and score', () => act('reveal', {}), locked !== 4);
      } else {
        text('title', host ? 'Make your secret pick' : 'Predict Player 1’s pick');
        text('hint', (host ? 'What would you choose for a night with friends?' : 'Which option do you think the host will choose?') + ' Tap once to lock it in.');
        labels.forEach((label, i) => button(label, () => act('pick', {pick: i + 1})));
      }
    } else {
      const answer = state.players[0].pick;
      text('title', 'The reveal'); text('hint', `Player 1 picked: ${labels[answer - 1]}`);
      const scores = document.createElement('ul');
      state.players.slice(1).forEach(p => {
        const li = document.createElement('li');
        li.textContent = `Player ${p.seat}: ${labels[p.pick - 1]} · ${p.pick === answer ? '1 point' : '0 points'}`; scores.append(li);
      });
      el('actions').append(scores);
    }
  }
  text('build', `Build ${document.currentScript.dataset.build}`);
  try {
    const saved = room && localStorage.getItem(storage(room));
    token = saved || newToken();
    if (room && !saved) localStorage.setItem(storage(room), token);
    render();
    if (saved) request().then(() => { if (!busy) render(); schedule(); }).catch(() => {});
    document.addEventListener('visibilitychange', schedule);
  } catch { text('error', 'This browser could not save your seat. Enable local storage and reload.'); }
}

exports.page = (event, build) => {
  const allowed = /^[a-f0-9]{40}$/.test(build || '') ? build : 'local';
  const routes = {'/': ['text/html', html.replace('defer src', `defer data-build="${allowed}" src`)],
    '/game.css': ['text/css', css], '/game.js': ['application/javascript', `(${client.toString()})();`]};
  const asset = Object.hasOwn(routes, event.rawPath) && routes[event.rawPath];
  if (!asset) return {statusCode: 404, body: 'Not found'};
  const method = event.requestContext.http.method;
  if (!['GET', 'HEAD'].includes(method)) return {statusCode: 405, headers: {allow: 'GET, HEAD'}};
  return {statusCode: 200, headers: {'content-type': `${asset[0]}; charset=utf-8`, 'cache-control': 'no-store',
    'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"},
    body: method === 'HEAD' ? '' : asset[1]};
};
