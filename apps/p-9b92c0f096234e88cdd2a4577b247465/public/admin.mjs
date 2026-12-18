const $ = id => document.getElementById(id);
const form = $('rules'), save = $('save'), controls = $('controls');
let current = null, busy = false, dirty = false;
const fields = new Map();

function note(message, error = false) {
  $('status-note').textContent = message;
  $('status-note').dataset.error = error;
}
function label(key) { return key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase()); }
function metric(name, value) {
  const card = document.createElement('div'); card.className = 'metric';
  const title = document.createElement('dt'), n = document.createElement('dd');
  title.textContent = name; n.textContent = value; card.append(title, n); return card;
}
function showTelemetry(data) {
  const h = data.status;
  $('telemetry').replaceChildren(metric('Connected', `${h.players} / ${h.maxPlayers}`), metric('Registered', h.authenticated), metric('Active bots', h.bots), metric('Mean tick', `${h.avgTickMs} ms`), metric('Peak tick', `${h.peakTickMs} ms`), metric('Dropped ticks', h.droppedTicks), metric('Uptime', `${Math.floor(h.uptimeSeconds / 60)} min`), metric('Release', h.revision.slice(0, 9)));
  $('refreshed').textContent = `Updated ${new Date().toLocaleTimeString()}`;
}
function renderForm(data) {
  current = data;
  $('revision').textContent = `Ruleset R${data.configRevision}`;
  controls.replaceChildren(); fields.clear();
  for (const [key, val] of Object.entries(data.settings)) {
    const schema = data.schema?.[key] || {};
    const wrapper = document.createElement('div'); wrapper.className = 'control';
    const text = document.createElement('label'); text.textContent = schema.label || label(key);
    const input = document.createElement(Array.isArray(schema.options) ? 'select' : 'input');
    input.id = `field-${key}`; input.name = key; text.htmlFor = input.id;
    if (input.tagName === 'SELECT') {
      for (const option of schema.options) { const item = document.createElement('option'); item.value = option; item.textContent = label(String(option)); input.append(item); }
      input.value = val;
    } else if (typeof val === 'number') {
      input.type = 'number'; input.value = val; input.required = true;
      input.step = schema.step ?? 'any'; if (schema.min != null) input.min = schema.min; if (schema.max != null) input.max = schema.max;
    } else if (typeof val === 'boolean') { input.type = 'checkbox'; input.checked = val; }
    else { input.type = 'text'; input.value = val; input.maxLength = 32; input.required = true; }
    const help = document.createElement('small'); help.id = `${input.id}-help`;
    help.textContent = schema.description || (schema.min != null && schema.max != null ? `${schema.min}–${schema.max}${schema.unit ? ` ${schema.unit}` : ''}` : '');
    input.setAttribute('aria-describedby', help.id);
    wrapper.append(text, input, help); controls.append(wrapper); fields.set(key, input);
  }
  dirty = false; save.disabled = true;
}
async function request(method, payload) {
  const res = await fetch('/api/admin', { method, credentials: 'same-origin', headers: payload ? { 'content-type': 'application/json' } : {}, body: payload ? JSON.stringify(payload) : undefined, signal: AbortSignal.timeout(7000) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}
function onError(err) {
  if (err.status === 401 || err.status === 403) {
    $('content').hidden = true; $('denied').hidden = false;
    $('denied-text').textContent = err.status === 401 ? 'Return to the arena and sign in with your verified administrator account.' : 'This account does not have command access. Only authorized verified accounts may tune the arena.';
    note('Command channel locked.', true);
  } else if (err.status === 409) {
    note('A newer ruleset is live. Discard and refresh before applying your edits.', true);
  } else if (err.status === 400) {
    note(err.message, true);
  } else {
    note('The operations link is unavailable. Try again shortly.', true);
  }
}
async function refresh(replace = false) {
  if (busy) return;
  busy = true;
  try {
    const data = await request('GET');
    const changed = current && current.configRevision !== data.configRevision;
    $('content').hidden = false; $('denied').hidden = true;
    showTelemetry(data);
    if (!current || replace || (changed && !dirty)) renderForm(data);
    if (changed && dirty) note('A newer ruleset is live. Refresh before applying edits.', true);
    else if (!dirty) note('Command link online.');
  } catch (err) { onError(err); } finally { busy = false; }
}
form.addEventListener('input', () => { dirty = true; save.disabled = false; });
$('reset').addEventListener('click', () => void refresh(true));
form.addEventListener('submit', async e => {
  e.preventDefault();
  if (!dirty || busy || !form.reportValidity()) return;
  const settings = {};
  for (const [key, input] of fields) {
    const prev = current.settings[key];
    const next = typeof prev === 'boolean' ? input.checked : typeof prev === 'number' ? Number(input.value) : input.value;
    if (prev !== next) settings[key] = next;
  }
  if (!Object.keys(settings).length) { note('No changes to apply.'); dirty = false; save.disabled = true; return; }
  busy = true; save.disabled = true; note('Applying live settings…');
  try {
    const data = await request('PUT', { configRevision: current.configRevision, settings });
    renderForm(data); showTelemetry(data); note(`Ruleset R${data.configRevision} is live.`);
  } catch (err) { onError(err); } finally { busy = false; save.disabled = !dirty; }
});
await refresh();
setInterval(() => { if (!document.hidden && !$('content').hidden) void refresh(); }, 5000);
