import { CONFIG_SPEC } from '../../../shared/game.js';
import './panels.css';

const SECTIONS = {
  account: ['01 / Pilot registry', 'Account'],
  loadout: ['02 / Chassis bay', 'Loadout'],
  settings: ['03 / Local controls', 'Settings'],
  admin: ['Ops / Restricted', 'Arena control'],
};
const LIVERIES = [
  ['Ion cyan', '#27dffa'], ['Ember orange', '#ff784a'],
  ['Reactor lime', '#b5f45b'], ['Arc violet', '#db87ff'],
  ['Signal gold', '#ffd35c'], ['Afterglow pink', '#ff70aa'],
];
const DEFAULT_PROFILE = { name: '', color: LIVERIES[0][1], preferences: { sound: true, shake: true } };
const MILESTONES = [
  ['first-tag', 'First tag', 'Tag 1 opponent.'],
  ['ten-tags', 'Ten tags', 'Tag 10 opponents in total.'],
  ['hot-streak', 'Hot streak', 'Reach a streak of 5 tags.'],
  ['canyon-regular', 'Canyon regular', 'Spend 10 minutes in the arena.'],
];
// Public authentication origin pinned by the identity team's checked product output.
const LOGIN_ORIGIN = 'https://perottino-co-dev-6d6d0493.auth.us-east-1.amazoncognito.com';
const ACCOUNT_NAME = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]{0,19}$/u;
const GUEST_NAME = /^[a-z0-9][a-z0-9 _-]{0,15}$/i;
let nextId = 0;

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}
const hint = text => el('p', 'frp-hint', text);
const eyebrow = text => el('p', 'frp-eyebrow', text);
const actionsRow = (...children) => el('div', 'frp-actions', ...children);
const card = (...children) => el('section', 'frp-card', ...children);

function button(text, modifier = '', type = 'button') {
  const node = el('button', `frp-action${modifier ? ` frp-action--${modifier}` : ''}`, text);
  node.type = type;
  return node;
}

function link(text, url, modifier = '') {
  const node = el('a', `frp-action${modifier ? ` frp-action--${modifier}` : ''}`, text);
  node.href = url;
  return node;
}

function field(label, control, help) {
  if (!control.id) control.id = `frp-field-${++nextId}`;
  const wrapper = el('div', 'frp-field');
  const title = el('label', '', label);
  title.htmlFor = control.id;
  wrapper.append(title, control);
  if (help) {
    const desc = el('small', 'frp-hint', help);
    desc.id = `${control.id}-help`;
    control.setAttribute('aria-describedby', desc.id);
    wrapper.append(desc);
  }
  return wrapper;
}

function metrics(entries) {
  return el('dl', 'frp-metrics', ...entries.map(([label, value]) =>
    el('div', '', el('dt', '', label), el('dd', '', String(value)))));
}

function recordCell(value) {
  return Number.isFinite(value) ? new Intl.NumberFormat().format(Math.max(0, Math.floor(value))) : '—';
}

function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m ${whole % 60}s` : `${whole}s`;
}

function apiError(err, fallback) {
  if (err?.status === 401) return 'Your game session has ended. Sign in again to continue.';
  if (err?.status === 403) return 'This session does not have permission for that action.';
  if (err?.status === 429) return 'Too many requests. Wait a moment, then try again.';
  if (err?.status >= 400 && err.status < 500 && err.message) return String(err.message).slice(0, 180);
  return fallback;
}

function editable({ name, color, preferences } = DEFAULT_PROFILE) {
  return {
    name: typeof name === 'string' ? name : '',
    color: LIVERIES.some(([, value]) => value === color) ? color : DEFAULT_PROFILE.color,
    preferences: { sound: preferences?.sound !== false, shake: preferences?.shake !== false },
  };
}

function sameProfile(a, b) {
  return a.name === b.name && a.color === b.color &&
    a.preferences.sound === b.preferences.sound && a.preferences.shake === b.preferences.shake;
}

function validProfile(value) {
  return typeof value?.name === 'string' && LIVERIES.some(([, color]) => value.color === color) &&
    typeof value.preferences?.sound === 'boolean' && typeof value.preferences?.shake === 'boolean';
}

function logoutDestination(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value, location.origin);
    if (url.username || url.password || url.hash) return null;
    if (url.origin === location.origin && url.pathname === '/' && !url.search) return url.href;
    if (url.origin === LOGIN_ORIGIN && url.pathname === '/logout' &&
        url.searchParams.size === 2 &&
        /^[a-z0-9]{1,128}$/i.test(url.searchParams.get('client_id') ?? '') &&
        url.searchParams.get('logout_uri') === `${location.origin}/`) return url.href;
  } catch { /* Keep the player at the arena for an invalid redirect. */ }
  return null;
}

function previewMark() {
  const svg = (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const chassis = svg('svg', { viewBox: '0 0 64 64', 'aria-hidden': 'true' });
  chassis.append(
    svg('path', { d: 'M32 1v9m0 44v9M1 32h9m44 0h9', stroke: '#a6bac4', 'stroke-width': '1' }),
    svg('path', { d: 'M11 24l9-9h24l9 9v25l-6 6H17l-6-6z', fill: '#0a151c', stroke: 'currentColor' }),
    svg('path', { d: 'M12 26h8v24h-3l-5-5zm32 0h8v19l-5 5h-3z', fill: 'currentColor' }),
    svg('path', { d: 'M22 23h20v22l-4 5H26l-4-5z', fill: '#173743', stroke: 'currentColor' }),
    svg('path', { d: 'M29 8h6v19h-6z', fill: 'currentColor' }),
    svg('circle', { cx: '32', cy: '34', r: '8', fill: '#0a151c', stroke: 'currentColor', 'stroke-width': '2' }),
    svg('circle', { cx: '32', cy: '34', r: '3', fill: 'currentColor' }),
  );
  return el('span', 'frp-preview-mark', chassis);
}

function adminMetrics(health = {}) {
  const version = typeof health.version === 'string' && health.version ? health.version : '—';
  return metrics([
    ['Humans', recordCell(health.humans)], ['Bots', recordCell(health.bots)],
    ['Tick cost', Number.isFinite(health.tickMs) ? `${health.tickMs.toFixed(1)} ms` : '—'],
    ['Connections', recordCell(health.connections)], ['Uptime', duration(health.uptime)],
    ['Release', version.length > 12 ? version.slice(0, 12) : version],
  ]);
}

function roster(players) {
  if (!Array.isArray(players) || !players.length) return hint('No players in this snapshot.');
  const heading = el('h3', '', 'Player roster');
  heading.id = `frp-roster-${++nextId}`;
  const headers = ['Pilot / type', 'Tags', 'Downs', 'Ping'];
  const cols = headers.map(text => {
    const cell = el('th', '', text);
    cell.scope = 'col';
    return cell;
  });
  const rows = players.map(p => el('tr', '',
    el('td', '', el('strong', '', String(p.name ?? 'Unnamed')), el('p', 'frp-eyebrow', p.bot ? 'Bot' : 'Human')),
    el('td', '', recordCell(p.kills)), el('td', '', recordCell(p.deaths)),
    el('td', '', Number.isFinite(p.ping) ? `${Math.max(0, Math.round(p.ping))} ms` : '—'),
  ));
  const table = el('table', 'frp-table', el('thead', '', el('tr', '', ...cols)), el('tbody', '', ...rows));
  table.setAttribute('aria-labelledby', heading.id);
  const scroll = el('div', 'frp-table-wrap', table);
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-labelledby', heading.id);
  return el('div', 'frp-stack', heading, scroll);
}

export function createPanels(host, actions) {
  const dialog = el('dialog', 'frp-drawer');
  const kicker = el('p', 'frp-kicker');
  const title = el('h2', 'frp-title');
  title.id = `frp-title-${++nextId}`;
  title.tabIndex = -1;
  dialog.setAttribute('aria-labelledby', title.id);
  const dismiss = button('×', 'close');
  dismiss.setAttribute('aria-label', 'Close panel');
  const notice = el('p', 'frp-notice');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-atomic', 'true');
  const content = el('div', 'frp-content');
  const body = el('div', 'frp-body', notice, content);
  const footerState = el('span', 'frp-link-indicator', 'Guest pilot');
  dialog.append(
    el('header', 'frp-head', el('div', 'frp-head-copy', kicker, title), dismiss),
    body,
    el('footer', 'frp-footer', footerState, el('span', 'frp-esc', el('kbd', '', 'Esc'), ' / Back to arena')),
  );
  host.append(dialog);

  let opener = null;
  let view = null;
  let frame = null;
  let epoch = 0;
  let mutation = null;
  let committed = null;
  let adminWrite = null;
  let accountMessage = null;
  let invalidSession = false;
  let disposed = false;

  const session = () => invalidSession ? null : frame?.session ?? null;
  const received = () => frame?.profile ?? session()?.profile ?? DEFAULT_PROFILE;
  const profile = () => editable(committed ?? (invalidSession ? DEFAULT_PROFILE : received()));
  const accessToken = data => data ? `pilot:${data.sub ?? ''}:${data.admin === true}` : 'guest';
  const isAdmin = () => session()?.admin === true;

  function status(text = '', error = false) {
    notice.dataset.tone = error ? 'error' : 'normal';
    notice.textContent = text;
  }

  function close() {
    if (!dialog.open) return;
    view = null;
    dialog.close();
    const target = opener;
    opener = null;
    if (target?.isConnected && typeof target.focus === 'function') target.focus({ preventScroll: true });
    // Clear private panel data when closed, including roster and profile text.
    content.replaceChildren();
    accountMessage = null;
    status();
  }

  dismiss.addEventListener('click', close);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  // The modal top layer makes the arena inert. Keep Tab on this surface even
  // in browsers that would otherwise hand the last tab stop to browser chrome.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll('a[href], button, input, [tabindex="0"]')]
      .filter(node => !node.disabled && !node.closest('[hidden]') && node.getClientRects().length &&
        (node.type !== 'radio' || node.checked));
    const first = stops[0];
    const last = stops.at(-1);
    if (!first) return;
    if ((event.shiftKey && (document.activeElement === first || !stops.includes(document.activeElement))) ||
        (!event.shiftKey && document.activeElement === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });

  function render(section) {
    view = { section, refresh: null, setBusy: null };
    const [label, name] = SECTIONS[section];
    kicker.textContent = label;
    title.textContent = name;
    footerState.textContent = isAdmin() ? 'Operator session' : session() ? 'Pilot session' : 'Guest pilot';
    dialog.dataset.section = section;
    status();
    content.replaceChildren();
    if (section === 'account') renderAccount(view);
    if (section === 'loadout') renderLoadout(view);
    if (section === 'settings') renderSettings(view);
    if (section === 'admin') renderAdmin(view);
    if (section === 'account' && accountMessage && !session()) status(...accountMessage);
    body.scrollTop = 0;
    if (section !== 'admin' && mutation) {
      view.setBusy?.(true);
      status(mutation.message);
    }
  }

  function open(section) {
    if (disposed || !Object.hasOwn(SECTIONS, section) || (section === 'admin' && !isAdmin())) return;
    if (dialog.open && view?.section === section) return;
    if (!dialog.open) opener = document.activeElement;
    render(section);
    if (!dialog.open) dialog.showModal();
    title.focus({ preventScroll: true });
  }

  function update(data) {
    if (disposed || !data) return;
    const previous = accessToken(frame?.session);
    const identityChanged = accessToken(data.session) !== previous;
    if (identityChanged) {
      invalidSession = false;
      if (data.session) accountMessage = null;
    }
    frame = data;
    if (identityChanged) {
      epoch++;
      mutation = null;
      committed = null;
      if (view?.section === 'admin' && !isAdmin()) close();
      else if (view) {
        render(view.section);
        title.focus({ preventScroll: true });
      }
    } else {
      if (committed && sameProfile(committed, editable(received()))) committed = null;
      view?.refresh?.();
    }
  }

  function dispose() {
    if (disposed) return;
    close();
    disposed = true;
    frame = committed = mutation = null;
    dialog.remove();
  }

  function endSession(text, destination) {
    invalidSession = true;
    epoch++;
    committed = null;
    if (destination) location.assign(destination);
    actions.signedOut();
    if (!view || disposed) return;
    // Recovery is contained to the open surface; never open a modal over play.
    if (view.section === 'admin') close();
    else {
      accountMessage = [text, text !== 'Signed out.'];
      render('account');
      title.focus({ preventScroll: true });
    }
  }

  async function runMutation(active, message, run, fallback) {
    if (disposed || mutation) return;
    const task = { message, epoch, section: active.section };
    mutation = task;
    view?.setBusy?.(true);
    status(message);
    const current = () => !disposed && task.epoch === epoch;
    try {
      const announce = await run(current);
      if (current() && view) status(view.section === task.section ? announce : '');
    } catch (err) {
      if (!current()) return;
      if (err?.status === 401 && session()) {
        mutation = null;
        endSession('Your game session has ended. Sign in again to continue.');
      } else if (view) {
        status(apiError(err, fallback), true);
      }
    } finally {
      if (mutation === task) {
        mutation = null;
        if (view?.section !== 'admin') {
          view?.setBusy?.(false);
          view?.refresh?.();
        }
      }
    }
  }

  function saveProfile(active, draft, category, onCommit) {
    const registered = Boolean(session());
    return runMutation(active, registered ? 'Saving to your pilot record…' : 'Saving on this device…', async current => {
      // Identity's patch API updates only the edited category. A preferences
      // save must not overwrite a newer livery from another open tab.
      const patch = category === 'settings' ? { preferences: draft.preferences } : { name: draft.name, color: draft.color };
      const result = registered ? (await actions.api('/api/profile', patch))?.profile : draft;
      if (!current()) return;
      if (!validProfile(result)) throw new Error('Missing pilot profile');
      committed = editable(result);
      onCommit?.(committed);
      if (category === 'settings') actions.preferencesChanged(committed.preferences);
      else actions.profileChanged({ ...(registered ? result : received()), ...committed });
      return category === 'settings' ? 'Preferences saved.' : 'Loadout saved.';
    }, 'Could not confirm the save. Your draft is still here; try again.');
  }

  function renderAccount(active) {
    if (!session()) {
      content.append(
        card(eyebrow('Open arena access'), el('h3', '', 'Playing as a guest'),
          hint('You can drive in and play immediately. A pilot account keeps your loadout, match record and milestones across devices.'),
          actionsRow(link('Sign in', '/api/auth/login', 'primary'), link('Create account', '/api/auth/signup'))),
        card(el('h3', '', 'Trouble signing in?'),
          hint('Reset a forgotten password through the secure sign-in service. To confirm an account or resend your verification code, start from Sign in.'),
          link('Recover password', '/api/auth/recovery')),
      );
      return;
    }
    const pilot = el('h3', 'frp-visual-name', profile().name || 'Pilot');
    const record = el('div', 'frp-stack');
    const refresh = button('Refresh pilot record');
    const leave = button('Sign out');
    let snapshot = null;
    let loading = false;
    let busy = false;
    const recordOf = p => JSON.stringify([p?.progression, p?.achievements]);
    let lastRecord;
    function refreshRecord() {
      const name = profile().name || 'Pilot';
      if (pilot.textContent !== name) pilot.textContent = name;
      const data = snapshot ?? session()?.profile ?? frame?.profile;
      const key = recordOf(data);
      if (key === lastRecord) return;
      lastRecord = key;
      const p = data?.progression;
      const earned = new Set(Array.isArray(data?.achievements) ? data.achievements : []);
      record.replaceChildren(
        card(eyebrow('Lifetime telemetry'), el('h3', '', 'Pilot record'), metrics([
          ['Tags', recordCell(p?.kills)], ['Downs', recordCell(p?.deaths)],
          ['Best streak', recordCell(p?.bestStreak)], ['Time in arena', duration(p?.seconds)],
        ]), hint('Recent arena activity can take a few seconds to appear.')),
        card(el('h3', '', 'Milestones'), el('ul', 'frp-milestones', ...MILESTONES.map(([key, label, detail]) => {
          const unlocked = earned.has(key);
          return el('li', '', el('div', '', el('strong', '', label), hint(detail)),
            el('span', `frp-milestone-status${unlocked ? ' frp-milestone-status--earned' : ''}`, unlocked ? 'Earned' : 'Not yet'));
        }))),
      );
    }
    function setBusy(value) {
      busy = value;
      refresh.setAttribute('aria-disabled', String(value || loading));
      leave.setAttribute('aria-disabled', String(value));
    }
    async function fetchRecord(announce) {
      if (busy || loading) return;
      loading = true;
      setBusy(false);
      if (announce) status('Reading pilot record…');
      try {
        const result = await actions.api('/api/session');
        if (disposed || view !== active || busy) return;
        if (result?.session === null) {
          endSession('Your game session has ended. Sign in again to continue.');
          return;
        }
        if (!validProfile(result?.session?.profile)) throw new Error('Missing pilot record');
        snapshot = result.session.profile;
        refreshRecord();
        if (announce) status('Pilot record refreshed.');
      } catch (err) {
        if (view !== active || disposed || busy) return;
        if (err?.status === 401) endSession('Your game session has ended. Sign in again to continue.');
        else status(apiError(err, 'The current pilot record is unavailable. Try Refresh pilot record again.'), true);
      } finally {
        loading = false;
        setBusy(busy);
      }
    }
    refresh.addEventListener('click', () => void fetchRecord(true));
    leave.addEventListener('click', () => {
      if (busy) return;
      void runMutation(active, 'Signing out…', async current => {
        const response = await actions.api('/api/auth/logout', {});
        if (!current()) return;
        const url = logoutDestination(response?.logoutUrl);
        // A successful POST has already ended the local session, even if the
        // hosted-login redirect is missing or invalid. Never follow it blindly.
        mutation = null;
        endSession(url ? 'Signed out.' : 'Game session ended. The secure sign-out page could not be reached.', url);
      }, 'Could not confirm sign-out. Refresh your pilot record before retrying.');
    });
    content.append(card(eyebrow('Registered pilot'), pilot, hint('Your pilot record is saved to this account.')),
      record, actionsRow(refresh, leave));
    active.refresh = refreshRecord;
    active.setBusy = setBusy;
    refreshRecord();
    if (!mutation) void fetchRecord(false);
  }

  function renderLoadout(active) {
    const registered = Boolean(session());
    const form = el('form', 'frp-form');
    const name = el('input');
    name.type = 'text';
    name.name = 'name';
    name.autocomplete = 'off';
    name.spellcheck = false;
    name.required = true;
    name.maxLength = registered ? 40 : 16; // UTF-16 limit; validate 20 Unicode code points below.
    const palette = el('fieldset', 'frp-palette');
    const groupName = `frp-livery-${++nextId}`;
    const radios = LIVERIES.map(([label, color]) => {
      const input = el('input');
      input.type = 'radio';
      input.name = groupName;
      input.value = color;
      const swatch = el('span', 'frp-swatch');
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.setProperty('--frp-livery', color);
      const tile = el('label', 'frp-tone', input, swatch, el('span', 'frp-tone-text', label));
      return { input, tile };
    });
    palette.append(el('legend', '', 'Chassis paint'), el('div', 'frp-tone-list', ...radios.map(({ tile }) => tile)));
    const mark = previewMark();
    const previewName = el('p', 'frp-preview-name');
    const previewLivery = el('p', 'frp-hint');
    const preview = el('div', 'frp-preview', mark, el('div', '', eyebrow('Chassis preview'), previewName, previewLivery));
    const save = button('Save loadout', 'primary', 'submit');
    let busy = false;
    let dirty = false;
    let baseline;
    function selected() {
      return radios.find(({ input }) => input.checked)?.input.value ?? DEFAULT_PROFILE.color;
    }
    function updatePreview() {
      const color = selected();
      mark.style.setProperty('--frp-livery', color);
      previewName.textContent = name.value.trim() || 'Pilot';
      previewLivery.textContent = LIVERIES.find(([, value]) => value === color)[0];
    }
    function fill(data) {
      baseline = data;
      name.value = data.name;
      for (const { input } of radios) input.checked = input.value === data.color;
      name.setCustomValidity('');
      dirty = false;
      updatePreview();
    }
    active.refresh = () => {
      const data = profile();
      if (!dirty && (data.name !== baseline.name || data.color !== baseline.color)) fill(data);
    };
    active.setBusy = value => {
      busy = value;
      name.readOnly = value;
      palette.disabled = value;
      save.setAttribute('aria-disabled', String(value));
    };
    form.addEventListener('input', () => {
      name.setCustomValidity('');
      dirty = name.value !== baseline.name || selected() !== baseline.color;
      updatePreview();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy || mutation) return;
      if (!frame?.profile || invalidSession) {
        status('The arena is still connecting. Try saving once the connection returns.', true);
        return;
      }
      const value = registered ? name.value.normalize('NFC').trim().replace(/ +/g, ' ') : name.value.trim();
      const valid = (registered ? ACCOUNT_NAME : GUEST_NAME).test(value);
      if (!valid) {
        name.setCustomValidity(registered
          ? 'Use 1–20 letters or numbers, spaces, dots, underscores or hyphens. Start with a letter or number.'
          : 'Use 1–16 English letters, numbers, spaces, underscores or hyphens. Start with a letter or number.');
        name.reportValidity();
        return;
      }
      const base = profile();
      const next = { ...base, name: value, color: selected() };
      if (sameProfile(base, next)) {
        fill(base);
        status('This loadout is already saved.');
        return;
      }
      void saveProfile(active, next, 'loadout', fill);
    });
    fill(profile());
    form.append(preview, field('Pilot name', name, registered
      ? 'Up to 20 letters or numbers; spaces, . _ and - are also allowed after the first character.'
      : 'Up to 16 English letters or numbers; spaces, _ and - are also allowed after the first character.'),
    palette, save);
    content.append(form, hint(registered
      ? 'Paint and pilot name are visible in the arena. They do not affect handling or tag damage.'
      : 'This guest loadout is saved on this device. Paint does not affect handling or tag damage.'));
  }

  function renderSettings(active) {
    const form = el('form', 'frp-form');
    const makeToggle = (key, label, detail) => {
      const input = el('input');
      input.type = 'checkbox';
      input.name = key;
      const heading = el('strong', '', label);
      const desc = el('span', 'frp-hint', detail);
      heading.id = `frp-pref-${++nextId}`;
      desc.id = `${heading.id}-help`;
      input.setAttribute('aria-labelledby', heading.id);
      input.setAttribute('aria-describedby', desc.id);
      return { input, label: el('label', 'frp-toggle', el('span', 'frp-toggle-copy', heading, desc), input) };
    };
    const toggles = [
      makeToggle('sound', 'Arena sound', 'Play audio cues for shots, impacts and arena events.'),
      makeToggle('shake', 'Screen shake', 'Allow camera jolts during arena action. Turn off for steadier motion.'),
    ];
    const save = button('Save preferences', 'primary', 'submit');
    let baseline;
    let busy = false;
    let dirty = false;
    function fill({ preferences }) {
      baseline = preferences;
      for (const { input } of toggles) input.checked = preferences[input.name];
      dirty = false;
    }
    active.refresh = () => {
      const data = profile();
      if (!dirty && toggles.some(({ input }) => baseline[input.name] !== data.preferences[input.name])) fill(data);
    };
    active.setBusy = value => {
      busy = value;
      for (const { input } of toggles) input.disabled = value;
      save.setAttribute('aria-disabled', String(value));
    };
    form.addEventListener('change', () => {
      dirty = toggles.some(({ input }) => baseline[input.name] !== input.checked);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy || mutation) return;
      if (!frame?.profile || invalidSession) {
        status('The arena is still connecting. Try saving once the connection returns.', true);
        return;
      }
      const base = profile();
      const preferences = Object.fromEntries(toggles.map(({ input }) => [input.name, input.checked]));
      const next = { ...base, preferences };
      if (sameProfile(base, next)) {
        fill(base);
        status('These preferences are already saved.');
        return;
      }
      void saveProfile(active, next, 'settings', fill);
    });
    fill(profile());
    form.append(...toggles.map(toggle => toggle.label), save);
    content.append(form, hint(session()
      ? 'Saved to your pilot account and applied immediately after saving.'
      : 'Saved on this device and applied immediately after saving.'));
  }

  function renderAdmin(active) {
    if (!isAdmin()) return;
    const refresh = button('Refresh snapshot');
    const healthSlot = el('div', 'frp-stack');
    const rosterSlot = el('div', 'frp-stack');
    const apply = button('Apply arena tuning', 'warning', 'submit');
    const discard = button('Reset draft');
    const form = el('form', 'frp-form frp-admin-config');
    const rows = Object.entries(CONFIG_SPEC);
    const inputs = rows.map(([key, spec]) => {
      const control = el('input');
      control.type = 'number';
      control.name = key;
      inputConstraints(control, spec);
      return control;
    });
    form.append(
      el('h3', '', 'Live arena tuning'),
      hint('Changes apply to the active arena and are retained across restarts.'),
      el('div', 'frp-fields', ...inputs.map((input, i) => {
        const { label, min, max, step } = rows[i][1];
        return field(label, input, `${min}–${max} · Step ${step}`);
      })),
      actionsRow(apply, discard),
    );
    form.hidden = true;
    content.append(
      el('div', 'frp-stack', hint('Server metrics and roster are a point-in-time snapshot.'), refresh),
      healthSlot, form, rosterSlot,
    );

    let baseline = null;
    let busy = false;
    let refreshRequired = false;
    const edited = () => inputs.filter(input => baseline?.[input.name] !== input.valueAsNumber);
    const current = () => !disposed && view === active && isAdmin();

    function inputConstraints(control, { min, max, step }) {
      control.min = String(min);
      control.max = String(max);
      control.step = String(step);
      control.required = true;
    }

    function setBusy(value) {
      busy = value;
      // Keeping focusable buttons in the tab order avoids losing focus on submission.
      refresh.setAttribute('aria-disabled', String(value));
      apply.setAttribute('aria-disabled', String(value || refreshRequired));
      discard.setAttribute('aria-disabled', String(value));
      for (const input of inputs) input.readOnly = value;
    }

    function acceptConfig(config, keepDraft = false) {
      if (!rows.every(([key, { min, max, step }]) => {
        const value = config?.[key];
        const n = (value - min) / step;
        return Number.isFinite(value) && value >= min && value <= max && Math.abs(n - Math.round(n)) < 1e-6;
      })) throw new Error('Invalid arena configuration response');
      const previousEdits = new Set(keepDraft ? edited() : []);
      baseline = Object.fromEntries(rows.map(([key]) => [key, config[key]]));
      for (const input of inputs) {
        if (!previousEdits.has(input)) input.value = String(baseline[input.name]);
      }
      form.hidden = false;
    }

    function handleError(err, fallback) {
      if (err?.status === 401) {
        endSession('Your game session has ended. Sign in again to continue.');
        return;
      }
      if (err?.status === 403) {
        form.hidden = true;
        healthSlot.replaceChildren();
        rosterSlot.replaceChildren();
        baseline = null;
        refresh.focus();
      }
      status(apiError(err, fallback), true);
    }

    async function snapshot() {
      if (busy || !current()) return;
      setBusy(true);
      status('Reading arena snapshot…');
      try {
        if (adminWrite) await adminWrite.catch(() => {});
        if (!current()) return;
        const data = await actions.api('/api/admin');
        if (!current()) return;
        acceptConfig(data?.config, Boolean(baseline));
        refreshRequired = false;
        healthSlot.replaceChildren(card(el('h3', '', 'Server status'), adminMetrics(data.health)));
        rosterSlot.replaceChildren(roster(data.players));
        status(edited().length ? 'Snapshot refreshed. Your tuning draft has been kept.' : 'Arena snapshot refreshed.');
      } catch (err) {
        if (current()) handleError(err, 'Snapshot unavailable. Try Refresh snapshot again.');
      } finally {
        if (current()) setBusy(false);
      }
    }

    discard.addEventListener('click', () => {
      if (busy || !baseline) return;
      acceptConfig(baseline);
      status('Draft reset to the last server settings.');
    });
    refresh.addEventListener('click', snapshot);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || refreshRequired || !current() || !baseline || !form.reportValidity()) return;
      if (!edited().length) {
        status('This tuning is already active.');
        return;
      }
      const config = Object.fromEntries(inputs.map(input => [input.name, input.valueAsNumber]));
      setBusy(true);
      status('Applying arena tuning…');
      const request = Promise.resolve().then(() => actions.api('/api/config', config));
      adminWrite = request;
      try {
        const result = await request;
        if (!current()) return;
        acceptConfig(result?.config);
        status('Arena tuning applied.');
      } catch (err) {
        if (current()) {
          refreshRequired = !err?.status || err.status === 409 || err.status >= 500;
          if (refreshRequired) {
            status('Could not confirm the save. Refresh the snapshot before retrying.', true);
            refresh.focus();
          } else handleError(err, 'Could not save arena tuning. Try again.');
        }
      } finally {
        if (adminWrite === request) adminWrite = null;
        if (current()) setBusy(false);
      }
    });
    void snapshot();
  }

  // Only failure callbacks interrupt play. After consumption, reload and
  // browser navigation no longer replay the notice.
  const url = new URL(location.href);
  const result = url.searchParams.get('account');
  if (result === 'error' || result === 'expired') {
    url.searchParams.delete('account');
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
    accountMessage = [
      result === 'expired'
        ? 'That sign-in link has expired. Start a new sign-in or keep playing as a guest.'
        : 'Sign-in could not finish. Try again or keep playing as a guest.',
      true,
    ];
    open('account');
  }

  return { open, close, update, blocked: () => dialog.open, dispose };
}
