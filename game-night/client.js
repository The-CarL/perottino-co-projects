'use strict';
const $ = id => document.getElementById(id);
const valid = value => typeof value === 'string' && /^[\w-]{32}$/.test(value);
const fragment = new URLSearchParams(location.hash.slice(1));
const invitedId = fragment.get('room');
const invitation = fragment.get('invite');
const invited = valid(invitedId) && valid(invitation);
const params = new URLSearchParams(location.search);
const hostEnabled = $('host-account').dataset.enabled === 'true';
const asHost = hostEnabled && !invited && params.get('host') === '1';
let roomId = params.get('room');
if (invited) roomId = invitedId;
let secret, pending, busy = false, signingOut = false;
const createSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
  .replaceAll('+','-').replaceAll('/','_');
const status = text => { $('status').textContent = text; };
async function checkAccount() {
  $('sign-in').hidden = $('sign-out').hidden = $('account-retry').hidden = $('account-help').hidden = $('my-rooms').hidden = true;
  $('my-rooms-list').replaceChildren();
  $('my-rooms-status').textContent = '';
  const output = $('account-status');
  output.textContent = 'Checking your sign-in…';
  try {
    const response = await fetch('/auth/session', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (response.status === 204) {
      output.textContent = 'Signed in as a host.';
      $('sign-out').hidden = false;
      $('my-rooms').hidden = false;
    } else if (response.status === 401) {
      output.textContent = 'Not signed in.';
      $('sign-in').hidden = $('account-help').hidden = false;
    } else throw new Error('Unknown account state');
  } catch {
    output.textContent = 'Could not check your sign-in. You can try again.';
    $('account-retry').hidden = false;
  }
}
if (hostEnabled) {
  $('preview-description').textContent = 'This candidate tests host accounts and private rooms. Games aren’t available yet. Rooms expire after 24 hours.';
  $('host-account').hidden = false;
  $('account-retry').addEventListener('click', checkAccount);
  $('my-rooms').addEventListener('click', async () => {
    $('my-rooms').disabled = true;
    const list = $('my-rooms-list'), output = $('my-rooms-status');
    list.replaceChildren();
    output.textContent = 'Looking for your active rooms…';
    try {
      const { rooms } = await api('host-rooms', {});
      if ($('sign-out').hidden) return;
      list.replaceChildren(...rooms.map(room => {
        const item = document.createElement('li'), link = document.createElement('a');
        link.href = '/?' + new URLSearchParams({ room:room.roomId, host:'1' });
        link.textContent = `Resume as ${room.hostName} (expires ${new Date(room.expires*1000).toLocaleString()})`;
        item.append(link);
        return item;
      }));
      output.textContent = rooms.length ? 'Choose a room to resume.' : 'No active rooms.';
    } catch (error) { if (!$('sign-out').hidden) output.textContent = error.message; }
    finally { $('my-rooms').disabled = false; }
  });
  $('sign-out').addEventListener('click', async () => {
    if (busy) return;
    signingOut = true;
    $('sign-out').hidden = true;
    $('my-rooms').hidden = true;
    $('my-rooms-list').replaceChildren();
    $('my-rooms-status').textContent = '';
    if (!$('share').hidden) {
      $('lobby').hidden = true;
      $('share').hidden = true;
      $('invite').value = '';
      $('players').replaceChildren();
      $('seat').textContent = '';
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
  addEventListener('pageshow', event => { if (event.persisted) checkAccount(); });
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
function show(data) {
  $('entry').hidden = true;
  $('lobby').hidden = false;
  const mine = data.seats.find(s => s.id === data.seatId);
  $('seat').textContent = `Your seat: ${mine.name}${data.host ? ' (host)' : ''}`;
  $('players').replaceChildren(...data.seats.map(s => {
    const li = document.createElement('li');
    li.textContent = s.name + (s.role === 'host' ? ' (host)' : '') + (s.id === data.seatId ? ' — you' : '');
    return li;
  }));
  $('share').hidden = !data.host;
  if (data.host) $('invite').value = location.origin+'/#'+new URLSearchParams({room:data.roomId,invite:data.invite});
}
async function connect() {
  if (busy || signingOut || (!asHost && !valid(secret))) return;
  busy = true;
  try {
    show(await api('state', asHost ? {roomId,asHost:true} : {roomId,secret}));
    history.replaceState(null,'','/?room='+roomId+(asHost ? '&host=1' : ''));
    status('Connected to your original seat.');
  } catch(e) {
    if (e.status === 404) {
      $('lobby').hidden = true;
      $('entry').hidden = false;
      $('entry-title').textContent = 'Room unavailable';
      $('name').hidden = true;
      $('entry').querySelector('label').hidden = true;
      $('enter').hidden = true;
      $('start').hidden = false;
      status('This room may have expired, or this seat no longer has access. You can start a new room.');
    } else if (e.status === 401 && hostEnabled) {
      $('lobby').hidden = true;
      $('share').hidden = true;
      $('invite').value = '';
      status('Sign in, then choose Find my active rooms to recover your host seat.');
      checkAccount();
    } else {
      status('Could not reconnect. Use Refresh players / reconnect to try again.');
    }
  }
  finally { busy = false; }
}
$('enter').addEventListener('click', async () => {
  if (busy || signingOut) return;
  busy = true; $('enter').disabled = true;
  try {
    const name = $('name').value;
    pending ??= createSecret();
    const data = await api(invited ? 'join' : 'create',invited ? { name,roomId,invite:invitation,secret:pending } : { name,secret:pending });
    roomId = data.roomId; secret = pending; pending = undefined;
    let saved = true;
    try { localStorage.setItem(storage(roomId),secret); } catch { saved = false; }
    history.replaceState(null,'','/?room='+roomId);
    show(data);
    status(saved ? 'Connected.' : 'This browser blocked saved seat access. Keep this tab open.');
  } catch(e) { status(e.message); }
  finally { busy = false; $('enter').disabled = false; }
});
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
