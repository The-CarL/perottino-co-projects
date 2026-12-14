'use strict';
module.exports = `
const form = document.querySelector('form');
const button = form.querySelector('button');
const status = document.querySelector('#status');
const list = document.querySelector('ul');
const endpoint = location.pathname + '/roster';
let id;
try {
  id = sessionStorage.getItem(endpoint);
  if (!id) sessionStorage.setItem(endpoint, id = crypto.randomUUID());
} catch { id ??= crypto.randomUUID(); }
async function request(options) {
  const res = await fetch(endpoint, { ...options, signal: AbortSignal.timeout(5000) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Room unavailable.');
  const prior = JSON.stringify(Array.from(list.children, (li) => li.textContent));
  if (prior !== JSON.stringify(data.names)) {
    list.replaceChildren(...data.names.map((name) => {
      const li = document.createElement('li');
      li.textContent = name;
      return li;
    }));
  }
}
async function poll() {
  try {
    if (!document.hidden) {
      await request();
      if (status.textContent !== 'Joined room.') status.textContent = 'Joined room.';
    }
  } catch (error) {
    if (error.message === 'This test room has expired.') { status.textContent = error.message; return; }
    status.textContent = 'Could not refresh players. Retrying…';
  }
  setTimeout(poll, 2000);
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = 'Joining…';
  try {
    await request({ method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: document.querySelector('input').value }) });
    form.hidden = true;
    document.querySelector('section').hidden = false;
    status.textContent = 'Joined room.';
    setTimeout(poll, 2000);
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
});`;
