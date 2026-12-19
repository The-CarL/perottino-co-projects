// Iron Meridian account console. Authentication and Live Ops authorization are server-side.
const mounted = new WeakMap();
const titles = {
  login: 'Sign in', signup: 'Create an account', confirm: 'Confirm your email',
  resend: 'Resend a confirmation code', forgot: 'Recover your account', reset: 'Reset your password',
  profile: 'Your account', admin: 'Live operations',
};
const descriptions = {
  login: 'Sign in to keep your profile and match progress. You can also play as a guest.',
  signup: 'Set up a profile to save your preferences and progress across sessions.',
  confirm: 'Enter the code sent to your email address to activate your account.',
  resend: 'Request a new account confirmation code.',
  forgot: 'Request a code to reset your password.',
  reset: 'Enter your recovery code and choose a new password.',
};
const submitting = {
  login: 'Signing in…', signup: 'Creating account…', confirm: 'Confirming email…',
  resend: 'Requesting code…', forgot: 'Requesting code…', reset: 'Resetting password…',
};
const statsLabels = {
  matches: 'Matches', wins: 'Wins', kills: 'Kills', deaths: 'Deaths', assists: 'Assists',
  objectives: 'Objectives', score: 'Score', shots: 'Shots fired', hits: 'Hits', seconds: 'Time played (seconds)',
};
const nameHint = 'Use 2–20 letters, numbers, spaces, hyphens, or underscores. Start with a letter or number.';
const safeKey = (key) => key.length > 0 && !['__proto__', 'prototype', 'constructor'].includes(key);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const formatter = new Intl.NumberFormat();
let fieldSequence = 0;

function el(tag, { className, text, ...attributes } = {}, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== false && value != null) node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children);
  return node;
}

function button(text, className, action, attrs) {
  const node = el('button', { className, type: 'button', text, ...attrs });
  node.addEventListener('click', action);
  return node;
}

function field(label, control, description) {
  control.id = `iron-account-field-${++fieldSequence}`;
  const wrapper = el('div', { className: 'im-acct-field' },
    el('label', { className: 'im-acct-field-label', for: control.id, text: label }), control);
  return description ? withHint(wrapper, control, description) : wrapper;
}

function toggle(label, control, description) {
  const wrapper = el('label', { className: 'im-acct-toggle' }, control, el('span', { text: label }));
  return description ? withHint(wrapper, control, description) : wrapper;
}

function withHint(label, control, text) {
  const id = `iron-account-hint-${++fieldSequence}`;
  control.setAttribute('aria-describedby', id);
  return el('div', { className: 'im-acct-with-hint' }, label, el('small', { id, text }));
}

function input(name, attributes) {
  return el('input', { name, ...attributes });
}

function own(object, key) {
  return isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined;
}

function titleCase(key) {
  const label = key.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : 'Value';
}

function numberText(value) {
  return formatter.format(value);
}

function careerFrom(value) {
  if (!isObject(value) || typeof value.rank !== 'string' ||
      !Number.isSafeInteger(value.points) || value.points < 0) return null;
  if (value.next === null) return { rank: value.rank, points: value.points, next: null };
  if (!isObject(value.next) || typeof value.next.rank !== 'string' ||
      !Number.isSafeInteger(value.next.points) || value.next.points <= value.points) return null;
  return { rank: value.rank, points: value.points, next: { rank: value.next.rank, points: value.next.points } };
}

function accountFrom(payload) {
  const account = payload?.account;
  if (account === null) return null;
  if (!isObject(account) || typeof account.id !== 'string' || !account.id ||
      typeof account.name !== 'string' || typeof account.skin !== 'string') throw Error();
  const progress = Object.fromEntries(Object.entries(isObject(account.progress) ? account.progress : {})
    .filter(([key, value]) => safeKey(key) && Number.isFinite(value)));
  const achievements = Array.isArray(account.achievements) ? account.achievements.filter((item) =>
    isObject(item) && typeof item.title === 'string').map(({ id, title, description, earned }) => ({
    id: typeof id === 'string' ? id : '', title,
    description: typeof description === 'string' ? description : '', earned: earned === true,
  })) : [];
  // Never publish unexpected account data (such as an email, credential, or token) to game code.
  return {
    id: account.id, name: account.name, skin: account.skin, admin: account.admin === true,
    preferences: { sound: account.preferences?.sound !== false, reducedMotion: account.preferences?.reducedMotion === true },
    progress, achievements, career: careerFrom(account.career),
  };
}

class RequestError extends Error {
  constructor(status, message = '') {
    super(message);
    this.status = status;
  }
}

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error.trim() : '';
    throw new RequestError(response.status, message.length <= 320 ? message : '');
  }
  if (!isObject(payload)) throw Error();
  return payload;
}

function failure(error, fallback, privateValues = []) {
  const recoveryHelp = new Set([
    'Your password changed, but recovery could not finish. Request a new code before trying again.',
    'Recovery could not be completed. Request a new code before trying again.',
  ]);
  if (error instanceof RequestError && (error.status < 500 || recoveryHelp.has(error.message)) && error.message &&
      !privateValues.some((val) => val && error.message.toLowerCase().includes(val.toLowerCase()))) {
    return error.message;
  }
  return fallback;
}

function configPath(config, key) {
  const pieces = key.split('.');
  if (!pieces.every(safeKey)) return null;
  // A literal key in the server's object takes precedence over a nested path.
  return Object.hasOwn(config, key) ? [key] : pieces;
}

function configValue(config, path) {
  return path.reduce((value, key) => own(value, key), config);
}

function writeConfig(config, path, value) {
  let target = config;
  for (const key of path.slice(0, -1)) {
    const child = own(target, key);
    if (child === undefined) target[key] = {};
    else if (!isObject(child)) throw Error();
    target = target[key];
  }
  target[path.at(-1)] = value;
}

function readAdmin(payload) {
  if (!isObject(payload.config) || !Array.isArray(payload.fields) ||
      (typeof payload.revision !== 'string' && !Number.isFinite(payload.revision))) throw Error();
  const seen = new Set();
  const fields = payload.fields.map((fieldSpec) => {
    if (!isObject(fieldSpec) || typeof fieldSpec.key !== 'string' || seen.has(fieldSpec.key) ||
        !['integer', 'number', 'boolean', 'string'].includes(fieldSpec.type)) throw Error();
    const path = configPath(payload.config, fieldSpec.key);
    if (!path) throw Error();
    seen.add(fieldSpec.key);
    return { ...fieldSpec, path };
  });
  return { ...payload, fields };
}

function statusView(value, depth = 0, budget = { remaining: 240 }) {
  if (--budget.remaining < 0) return 'Additional details';
  if (value == null) return 'Not reported';
  if (typeof value === 'number') return numberText(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value;
  if (depth >= 5) return 'Additional details';
  if (Array.isArray(value)) {
    return value.length ? el('ul', { className: 'im-acct-status-list' }, ...value.slice(0, 30).map((item) =>
      el('li', {}, statusView(item, depth + 1, budget)))) : 'None';
  }
  const entries = Object.entries(value).slice(0, 40);
  return entries.length ? el('dl', { className: 'im-acct-status-grid' }, ...entries.map(([key, datum]) =>
    el('div', {}, el('dt', { text: titleCase(key) }), el('dd', {}, statusView(datum, depth + 1, budget))))) : 'Not reported';
}

export function initAccount() {
  const opener = document.querySelector('#account-button');
  const root = document.querySelector('#account-root');
  if (!opener || !root) return null;
  if (mounted.has(root)) return mounted.get(root);

  let account = null;
  let available = false;
  let skins = [];
  let phase = 'loading';
  let view = 'login';
  let carryEmail = '';
  let admin = null;
  let denied = false;
  let conflict = false;
  let busy = '';
  let presentation = 0;
  let saveAdmin = null;

  const dialog = el('dialog', {
    id: 'iron-account-dialog', className: 'im-acct-dialog', 'aria-labelledby': 'iron-account-title',
  });
  const heading = el('h2', { id: 'iron-account-title', tabindex: '-1', text: 'Account' });
  const close = button('×', 'im-acct-close', () => dialog.close(), { 'aria-label': 'Close account' });
  const issue = el('p', { className: 'im-acct-issue', role: 'alert', 'aria-atomic': 'true' });
  const state = el('p', { className: 'im-acct-state', role: 'status', 'aria-atomic': 'true' });
  const body = el('div', { className: 'im-acct-body' });
  const connection = el('span', { className: 'im-acct-connection', text: 'Connecting' });
  dialog.append(
    el('header', { className: 'im-acct-header' },
      el('span', { className: 'im-acct-kicker', text: 'Iron Meridian / Account' }), heading, close),
    el('div', { className: 'im-acct-feedback' }, issue, state), body,
    el('footer', { className: 'im-acct-footer' }, connection,
      el('span', { text: 'IRON MERIDIAN NETWORK' })),
  );
  root.append(dialog);
  opener.setAttribute('aria-haspopup', 'dialog');
  opener.setAttribute('aria-controls', dialog.id);
  if (opener instanceof HTMLButtonElement && !opener.hasAttribute('type')) opener.type = 'button';

  function updateConnection() {
    const key = phase === 'loading' ? 'loading' : phase === 'error' ? 'unreachable' : account ? 'signed-in' :
      available ? 'guest' : 'unavailable';
    const labels = { loading: 'Connecting', unreachable: 'Service unreachable', 'signed-in': 'Signed in', guest: 'Guest session', unavailable: 'Accounts unavailable' };
    opener.dataset.accountState = key;
    connection.dataset.connection = key;
    connection.textContent = labels[key];
  }

  function publish(reason) {
    updateConnection();
    document.dispatchEvent(new CustomEvent('iron:account', { detail: { account: structuredClone(account), reason } }));
    if (reason !== 'bootstrap') window.dispatchEvent(new Event('identitychange'));
  }

  function syncBusy() {
    body.setAttribute('aria-busy', String(Boolean(busy)));
    for (const control of body.querySelectorAll('button')) {
      if (busy || (control === saveAdmin && conflict)) control.setAttribute('aria-disabled', 'true');
      else control.removeAttribute('aria-disabled');
    }
  }

  function begin(message) {
    if (busy) return false;
    busy = message;
    issue.textContent = '';
    state.textContent = message;
    syncBusy();
    return true;
  }

  function finish() {
    if (state.textContent === busy) state.textContent = '';
    busy = '';
    syncBusy();
  }

  function showIssue(message) {
    issue.textContent = message;
    issue.scrollIntoView({ block: 'nearest' });
  }

  const isCurrent = (token) => dialog.open && token === presentation;

  function action(text, kind, callback, attrs) {
    return button(text, `im-acct-button im-acct-${kind}`, (event) => {
      if (!busy && event.currentTarget.getAttribute('aria-disabled') !== 'true') callback(event);
    }, attrs);
  }

  function submitButton(text) {
    return el('button', { className: 'im-acct-button im-acct-primary', type: 'submit', text });
  }

  function go(next, { note = '' } = {}) {
    view = next;
    admin = null;
    denied = false;
    conflict = false;
    issue.textContent = '';
    state.textContent = note || busy;
    render(true);
  }

  function nav() {
    if (!account?.admin) return '';
    return el('nav', { className: 'im-acct-nav', 'aria-label': 'Account sections' },
      action('Profile & progress', 'tab', () => { if (view !== 'profile') go('profile'); }, {
        'aria-pressed': String(view === 'profile'),
      }),
      action('Live operations', 'tab', () => {
        if (view !== 'admin') { go('admin'); void loadAdmin(); }
      }, { 'aria-pressed': String(view === 'admin') }));
  }

  function authPane() {
    const mode = view;
    const form = el('form', { className: 'im-acct-form', autocomplete: 'on', method: 'post' });
    const email = input('email', {
      required: true, type: 'email', autocomplete: ['signup', 'login', 'reset'].includes(mode) ? 'username' : 'email',
      inputmode: 'email', autocapitalize: 'none', spellcheck: 'false',
    });
    email.value = carryEmail;
    if (mode === 'signup') form.append(field('Display name', input('name', { required: true, autocomplete: 'nickname' }), nameHint));
    form.append(field('Email address', email));
    if (mode === 'confirm' || mode === 'reset') form.append(field('Code', input('code', {
      required: true, type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', spellcheck: 'false',
    }), 'Enter the 6-digit code from your email.'));
    if (['signup', 'reset', 'login'].includes(mode)) form.append(field(mode === 'reset' ? 'New password' : 'Password', input('password', {
      required: true, type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password',
    }), mode === 'login' ? '' : 'Use 12–128 characters.'));
    form.append(el('div', { className: 'im-acct-submit' }, submitButton({
      login: 'Sign in', signup: 'Create account', confirm: 'Confirm email', resend: 'Request confirmation code',
      forgot: 'Request recovery code', reset: 'Reset password',
    }[mode])));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy) return;
      const data = Object.fromEntries(new FormData(form));
      data.email = data.email.trim();
      if ('code' in data) {
        data.code = data.code.trim();
        if (!data.code) {
          issue.textContent = 'Enter the code from your email.';
          form.elements.namedItem('code').focus();
          return;
        }
      }
      if ('name' in data) {
        data.name = data.name.trim();
        if (!data.name) {
          issue.textContent = 'Enter a display name.';
          form.elements.namedItem('name').focus();
          return;
        }
      }
      void submitAuth(mode, data);
    });
    const links = {
      login: [['signup', 'Create an account'], ['forgot', 'Forgot password?'], ['confirm', 'Confirm an existing account']],
      signup: [['login', 'Back to sign in'], ['confirm', 'Already have a confirmation code?']],
      confirm: [['resend', 'Need a new confirmation code?'], ['login', 'Back to sign in']],
      resend: [['confirm', 'I have a confirmation code'], ['login', 'Back to sign in']],
      forgot: [['reset', 'I have a recovery code'], ['login', 'Back to sign in']],
      reset: [['forgot', 'Need a new recovery code?'], ['login', 'Back to sign in']],
    }[mode];
    const alternatives = el('div', { className: 'im-acct-alternatives' }, ...links.map(([next, label]) =>
      action(label, 'text', () => { carryEmail = email.value.trim(); go(next); })));
    if (mode === 'login') alternatives.append(action('Continue as guest', 'text', () => dialog.close()));
    return el('section', { className: 'im-acct-section' },
      el('p', { className: 'im-acct-copy', text: descriptions[mode] }), form, alternatives);
  }

  async function submitAuth(mode, data) {
    if (!begin(submitting[mode])) return;
    const token = presentation;
    try {
      const result = await request(`/api/account/${mode}`, 'POST', data);
      if (mode === 'login') {
        const signedIn = accountFrom(result);
        if (!signedIn) throw Error();
        account = signedIn;
        carryEmail = '';
        publish('login');
        if (dialog.open) go('profile', { note: isCurrent(token) ? 'Signed in.' : '' });
      } else {
        if (result.ok !== true) throw Error();
        if (isCurrent(token)) {
          carryEmail = data.email;
          const [next, note] = {
            signup: ['confirm', 'Check your email for a confirmation code. If your account is already confirmed, go back to sign in.'],
            confirm: ['login', 'Email confirmed. You can now sign in.'],
            resend: ['confirm', 'If the account needs confirmation, a new code has been sent.'],
            forgot: ['reset', 'If recovery is available for that account, a code has been sent.'],
            reset: ['login', 'Password reset. Sign in with your new password.'],
          }[mode];
          go(next, { note });
        }
      }
    } catch (error) {
      if (isCurrent(token)) showIssue(failure(error,
        'We could not complete that request. Check your connection and try again.',
        [data.email, data.code, data.password]));
    } finally {
      finish();
    }
  }

  function careerPane({ rank, points, next }) {
    const milestone = next
      ? `${numberText(points)} / ${numberText(next.points)} career points · Next rank: ${next.rank}`
      : `${numberText(points)} career points · Highest rank reached`;
    return el('section', { className: 'im-acct-career', 'aria-labelledby': 'iron-career-title' },
      el('h3', { id: 'iron-career-title', text: 'Career rank' }),
      el('strong', { className: 'im-acct-rank', text: rank }),
      el('p', { className: 'im-acct-copy', text: milestone }),
      ...(next ? [el('progress', { value: points, max: next.points, 'aria-label': `Career points toward ${next.rank}` })] : []),
      el('small', { text: 'Earn 5 points per elimination and 1 per minute played. Ranks do not affect combat.' }));
  }

  function progressPane() {
    const items = Object.entries(account.progress);
    const stats = items.length ? el('dl', { className: 'im-acct-stats' }, ...items.map(([key, value]) =>
      el('div', {}, el('dt', { text: own(statsLabels, key) || titleCase(key) }), el('dd', { text: numberText(value) })))) :
      el('p', { className: 'im-acct-copy', text: 'No match progress recorded yet.' });
    const medals = account.achievements.length ? el('ul', { className: 'im-acct-achievements' },
      ...account.achievements.map(({ title, description, earned }) =>
        el('li', { 'data-earned': String(earned) },
          el('span', { className: 'im-acct-badge', text: earned ? 'Earned' : 'Locked' }),
          el('strong', { text: title }), description ? el('small', { text: description }) : ''))) :
      el('p', { className: 'im-acct-copy', text: 'No achievements to show yet.' });
    return el('section', { className: 'im-acct-section im-acct-progress', 'aria-labelledby': 'iron-progress-title' },
      el('h3', { id: 'iron-progress-title', text: 'Match progress' }), stats,
      el('h4', { text: 'Achievements' }), medals);
  }

  function profilePane() {
    const name = input('name', { required: true, autocomplete: 'nickname' });
    name.value = account.name;
    const choices = skins.some(({ id }) => id === account.skin) ? skins :
      [{ id: account.skin, label: account.skin ? titleCase(account.skin) : 'Current skin' }, ...skins];
    const skin = el('select', { name: 'skin' }, ...choices.map(({ id, label }) => el('option', { value: id, text: label })));
    skin.value = account.skin;
    const sound = input('sound', { type: 'checkbox' });
    const reduced = input('reducedMotion', { type: 'checkbox' });
    sound.checked = account.preferences.sound;
    reduced.checked = account.preferences.reducedMotion;
    const form = el('form', { className: 'im-acct-form', method: 'post' },
      field('Display name', name, nameHint), field('Operator skin', skin),
      el('fieldset', { className: 'im-acct-preferences' },
        el('legend', { text: 'Preferences' }), toggle('Game sound', sound), toggle('Reduce motion', reduced)),
      el('div', { className: 'im-acct-submit' }, submitButton('Save profile')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy) return;
      if (!name.value.trim()) { issue.textContent = 'Enter a display name.'; name.focus(); return; }
      void saveProfile({
        name: name.value.trim(), skin: skin.value, preferences: { sound: sound.checked, reducedMotion: reduced.checked },
      });
    });
    return el('section', { className: 'im-acct-section' },
      el('p', { className: 'im-acct-copy', text: 'Customize your operator and keep your progress when you sign in again.' }),
      form, ...(account.career ? [careerPane(account.career)] : []), progressPane(),
      el('div', { className: 'im-acct-alternatives' },
        action('Refresh account', 'text', () => { void bootstrap({ announce: true }); }),
        action('Sign out', 'secondary', () => { void logout(); })));
  }

  async function saveProfile(data) {
    if (!begin('Saving profile…')) return;
    const token = presentation;
    try {
      const updated = accountFrom(await request('/api/account/profile', 'PATCH', data));
      if (!updated) throw Error();
      account = updated;
      publish('profile');
      if (dialog.open) go('profile', { note: isCurrent(token) ? 'Profile saved.' : '' });
    } catch (error) {
      if (isCurrent(token)) showIssue(error.status === 401 ?
        'Your session may have ended. Refresh your account and sign in again if prompted.' :
        failure(error, 'Could not save your profile. Try again.'));
    } finally {
      finish();
    }
  }

  async function logout() {
    if (!begin('Signing out…')) return;
    const token = presentation;
    try {
      const result = await request('/api/account/logout', 'POST', {});
      if (result.ok !== true) throw Error();
      account = null;
      carryEmail = '';
      publish('logout');
      if (dialog.open) go('login', { note: isCurrent(token) ? 'Signed out. You can keep playing as a guest.' : '' });
    } catch (error) {
      if (isCurrent(token)) showIssue(failure(error, 'Could not confirm sign-out. Refresh your account or try again.'));
    } finally {
      finish();
    }
  }

  function adminEditor(snapshot, refresh) {
    const form = el('form', { className: 'im-acct-form', method: 'post' });
    const controls = [];
    for (const spec of snapshot.fields) {
      const { key, path, type } = spec;
      const label = typeof spec.label === 'string' && spec.label.trim() ? spec.label : titleCase(key);
      let description = typeof spec.description === 'string' ? spec.description : '';
      const value = configValue(snapshot.config, path);
      let control;
      if (type === 'boolean') {
        control = input(key, { type: 'checkbox' });
        control.checked = value === true;
        form.append(toggle(label, control, description));
      } else {
        const options = Array.isArray(spec.options) ? spec.options.filter((option) => typeof option === 'string') : [];
        if (type === 'string') {
          control = options.length ? el('select', { name: key, required: true },
            ...options.map((option) => el('option', { value: option, text: option }))) : input(key, { type: 'text' });
          if (options.length && !options.includes(value)) control.prepend(el('option', { value: '', text: 'Choose an option', disabled: true }));
          control.value = typeof value === 'string' && (!options.length || options.includes(value)) ? value : '';
        } else {
          control = input(key, { type: 'number', required: true, step: type === 'integer' ? 1 : 'any',
            min: Number.isFinite(spec.min) ? spec.min : undefined, max: Number.isFinite(spec.max) ? spec.max : undefined });
          control.value = Number.isFinite(value) ? String(value) : '';
          if (Number.isFinite(spec.min) && Number.isFinite(spec.max)) {
            description = [description, `${type === 'integer' ? 'Whole numbers' : 'Range'}: ${numberText(spec.min)}–${numberText(spec.max)}.`]
              .filter(Boolean).join(' ');
          }
        }
        form.append(field(label, control, description));
      }
      controls.push({ control, path, type, initial: control.type === 'checkbox' ? control.checked : control.value });
    }
    if (!controls.length) return el('p', { className: 'im-acct-copy', text: 'No editable settings are available.' });
    saveAdmin = submitButton('Apply live config');
    form.append(el('div', { className: 'im-acct-submit' }, saveAdmin));
    const updateRefresh = () => {
      const changed = controls.some(({ control, initial }) => (control.type === 'checkbox' ? control.checked : control.value) !== initial);
      refresh.textContent = changed ? 'Discard edits and refresh' : 'Refresh live operations';
    };
    form.addEventListener('input', updateRefresh);
    form.addEventListener('change', updateRefresh);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy || conflict) return;
      try {
        const config = structuredClone(snapshot.config);
        for (const { control, path, type } of controls) {
          const value = type === 'boolean' ? control.checked : type === 'string' ? control.value : control.valueAsNumber;
          if ((type === 'integer' && !Number.isInteger(value)) || (type === 'number' && !Number.isFinite(value))) {
            issue.textContent = 'Enter a valid number for each numeric setting.';
            control.focus();
            return;
          }
          writeConfig(config, path, value);
        }
        void loadAdmin({ revision: snapshot.revision, config });
      } catch {
        issue.textContent = 'Could not prepare this configuration. Refresh live operations and try again.';
      }
    });
    return form;
  }

  function adminPane() {
    const refresh = action('Refresh live operations', 'secondary', () => { void loadAdmin(); });
    if (denied) {
      return el('section', { className: 'im-acct-section' },
        el('p', { className: 'im-acct-copy', text: 'Live operations require server-authorized administrator access.' }),
        action('Recheck account access', 'secondary', () => { void bootstrap({ announce: true }); }));
    }
    if (!admin) return el('section', { className: 'im-acct-section' },
      el('p', { className: 'im-acct-copy', text: 'Load the current service status and live configuration.' }), refresh);
    return el('div', { className: 'im-acct-admin' },
      el('section', { className: 'im-acct-section', 'aria-labelledby': 'iron-health-title' },
        el('h3', { id: 'iron-health-title', text: 'Service status' }), statusView(admin.status),
        el('div', { className: 'im-acct-submit' }, refresh)),
      el('section', { className: 'im-acct-section im-acct-config', 'aria-labelledby': 'iron-config-title' },
        el('h3', { id: 'iron-config-title', text: 'Live configuration' }),
        el('p', { className: 'im-acct-copy', text: 'These settings apply to the live service. Revision: ' + admin.revision }),
        adminEditor(admin, refresh)));
  }

  async function loadAdmin(update) {
    if (!account?.admin || view !== 'admin' || denied || !begin(update ? 'Applying live configuration…' : 'Loading live operations…')) return;
    const token = presentation;
    try {
      const result = readAdmin(await (update ? request('/api/admin/config', 'PATCH', update) : request('/api/admin')));
      if (isCurrent(token)) {
        admin = result;
        conflict = false;
        render(true);
        state.textContent = update ? 'Live configuration applied.' : 'Live operations refreshed.';
      }
    } catch (error) {
      if (isCurrent(token)) {
        if (error.status === 401 || error.status === 403) {
          denied = true;
          admin = null;
          render(true);
          showIssue('The server denied administrator access. Recheck your account to continue.');
        } else if (update && error.status === 409) {
          conflict = true;
          showIssue('The configuration changed on the server. Your edits are still here. Refresh to load the latest settings before saving.');
        } else {
          showIssue(failure(error, update ?
            'Could not apply this configuration. Your edits are still here; retry or refresh.' :
            'Could not load live operations. Try refreshing.'));
        }
      }
    } finally {
      finish();
    }
  }

  function render(focus = false) {
    if (!dialog.open) return;
    saveAdmin = null;
    dialog.dataset.view = view;
    let content;
    if (phase === 'loading') {
      heading.textContent = 'Account';
      content = el('p', { className: 'im-acct-copy', text: 'Checking the account service. Guest play does not require an account.' });
    } else if (phase === 'error' || (!available && !account)) {
      heading.textContent = 'Account service unavailable';
      content = el('section', { className: 'im-acct-section' },
        el('p', { className: 'im-acct-copy', text: 'You can keep playing as a guest. Retry to reconnect to the account service.' }),
        el('div', { className: 'im-acct-alternatives' },
          action('Retry account service', 'primary', () => { void bootstrap({ announce: true }); }),
          action('Continue as guest', 'text', () => dialog.close())));
    } else if (account) {
      if (view !== 'admin' || !account.admin) view = 'profile';
      heading.textContent = titles[view];
      content = el('div', {}, nav(), view === 'admin' ? adminPane() : profilePane());
    } else {
      heading.textContent = titles[view];
      content = authPane();
    }
    dialog.dataset.view = view;
    body.replaceChildren(content);
    syncBusy();
    if (focus) { dialog.scrollTop = 0; heading.focus({ preventScroll: true }); }
  }

  async function bootstrap({ announce = false } = {}) {
    if (!begin('Checking account service…')) return;
    const token = presentation;
    try {
      const result = await request('/api/account');
      if (typeof result.available !== 'boolean' || !Array.isArray(result.skins)) throw Error();
      const current = accountFrom(result);
      const seen = new Set();
      const choices = result.skins.filter((choice) => {
        if (!isObject(choice) || typeof choice.id !== 'string' || typeof choice.label !== 'string' || seen.has(choice.id)) return false;
        seen.add(choice.id);
        return true;
      });
      account = current;
      available = result.available;
      skins = choices;
      phase = 'ready';
      publish('bootstrap');
      if (dialog.open) go(account ? 'profile' : 'login', { note: announce && isCurrent(token) && (available || account) ? 'Account refreshed.' : '' });
    } catch {
      if (phase !== 'ready') phase = 'error';
      updateConnection();
      if (dialog.open && (phase === 'error' || isCurrent(token))) {
        if (phase === 'error') render(true);
        showIssue('Could not connect to the account service. Try again.');
      }
    } finally {
      finish();
    }
  }

  function open() {
    if (dialog.open) return;
    dialog.showModal();
    presentation++;
    carryEmail = '';
    go(account ? 'profile' : 'login');
    if (account) void bootstrap();
  }

  opener.addEventListener('click', (event) => { event.preventDefault(); open(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    presentation++;
    carryEmail = '';
    admin = null;
    issue.textContent = '';
    state.textContent = '';
    body.replaceChildren();
    if (dialog.contains(document.activeElement) || document.activeElement === document.body) opener.focus({ preventScroll: true });
  });
  for (const event of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'click']) {
    dialog.addEventListener(event, (inputEvent) => inputEvent.stopPropagation());
  }
  const controller = Object.freeze({ dialog, open });
  mounted.set(root, controller);
  updateConnection();
  void bootstrap();
  return controller;
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initAccount, { once: true });
else initAccount();
