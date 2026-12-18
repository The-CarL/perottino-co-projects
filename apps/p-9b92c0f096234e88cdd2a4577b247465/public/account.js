(() => {
  'use strict';
  if (window.ironAccount) return;

  const paint = ['olive', 'sand', 'slate', 'crimson', 'arctic', 'cobalt'];
  const decals = ['none', 'chevron', 'star', 'stripes'];
  const medals = [
    ['first-sortie', 'First Sortie', 'Play for 1 minute or complete 1 sortie', ['seconds', 60], ['matches', 1]],
    ['first-knockout', 'First Knockout', 'Record 1 kill', ['kills', 1]],
    ['ace', 'Ace', 'Record 10 kills', ['kills', 10]],
    ['veteran', 'Veteran', 'Play for 1 hour or complete 25 sorties', ['seconds', 3600], ['matches', 25]],
    ['iron-meridian', 'Iron Meridian', 'Record 50 kills or win 25 matches', ['kills', 50], ['wins', 25]],
  ];
  const stats = ['matches', 'wins', 'kills', 'deaths', 'damage', 'score', 'seconds'];
  const profileFields = ['displayName', 'paint', 'decals', 'reduceMotion'];
  const sessionActions = new Set(['signin', 'signout', 'profile']);
  const authViews = new Set(['signin', 'signup', 'confirm', 'recovery', 'reset']);
  const titles = {
    overview: 'Personnel dossier', appearance: 'Appearance & preferences', career: 'Career record',
    signin: 'Sign in', signup: 'Create account', confirm: 'Confirm email',
    recovery: 'Request a reset code', reset: 'Reset password',
  };
  const fmt = new Intl.NumberFormat();
  const pretty = (value) => value.replace(/[-_]+/g, ' ').replace(/\b\p{Ll}/gu, (letter) => letter.toUpperCase());
  function duration(seconds) {
    const whole = Math.floor(Math.max(0, seconds));
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor(whole / 60) % 60;
    const remainder = whole % 60;
    return [hours && `${fmt.format(hours)}h`, minutes && `${minutes}m`, (remainder || !hours && !minutes) && `${remainder}s`].filter(Boolean).join(' ');
  }
  const mark = '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M16 2 29 9.5v13L16 30 3 22.5v-13L16 2Z" stroke="currentColor" stroke-width="1.5"/><path d="M8 20V12l4 4 4-6 4 6 4-4v8M13 23h6" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  const go = (view, label, style = 'link') => `<button type="button" class="im-${style}" data-im-view="${view}">${label}</button>`;
  const email = (mode = 'email') => `<label>Email address<input name="email" type="email" autocomplete="${mode}" autocapitalize="none" spellcheck="false" required></label>`;
  const password = (label, mode) => `<label>${label}<input name="password" type="password" autocomplete="${mode}" ${mode === 'new-password' ? 'minlength="12" maxlength="128" ' : ''}required></label>`;
  const code = (label) => `<label>${label}<input name="code" type="text" inputmode="numeric" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" required></label>`;
  const submit = (label) => `<button class="im-primary" type="submit" data-im-mutate>${label}</button>`;
  const auth = (action, text, fields, label, links) => `
    <section class="im-auth" data-im-panel="${action}" hidden>
      <p class="im-intro">${text}</p>
      <form method="dialog" data-im-form="${action}" class="im-form">
        ${fields}
        <div class="im-actions">${submit(label)}${action === 'confirm' ? '<button class="im-secondary" type="button" data-im-action="resend" data-im-mutate>Resend code</button>' : ''}</div>
      </form>
      <div class="im-auth-links">${links}</div>
    </section>`;

  let dialog, pageRoot, panels, forms, status, issue, service, serviceText, retry, nav, title, legend, profileForm;
  let session = null, signature = null, view = 'overview', stagedEmail = '', opener = null;
  let serial = Promise.resolve(), readJob, revision = 0, viewVersion = 0;
  let busy = false, loading = false, loadError = false;

  const mounted = document.readyState === 'loading'
    ? new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, {once: true})).then(mount)
    : Promise.resolve().then(mount);
  window.ironAccount = Object.freeze({ready: refresh(), refresh});

  function mount() {
    pageRoot = document.querySelector('[data-iron-account-page]');
    const heading = pageRoot ? 'h1' : 'h2';
    dialog = document.createElement(pageRoot ? 'article' : 'dialog');
    dialog.id = 'iron-account-dialog';
    dialog.className = pageRoot ? 'im-account im-account--page' : 'im-account';
    dialog.setAttribute('aria-labelledby', 'im-account-title');
    dialog.innerHTML = `
      <div class="im-shell">
        <header class="im-header">
          <div class="im-brand">${mark}<div><span>IRON MERIDIAN</span><small>PERSONNEL TERMINAL</small></div></div>
          ${pageRoot ? '<a class="im-secondary im-return" href="/"><span aria-hidden="true">‹</span> Return to arena</a>' : '<button class="im-close" type="button" data-im-close aria-label="Close account dialog"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="1.8"/></svg></button>'}
        </header>
        <div class="im-body">
          <div class="im-heading"><p class="im-kicker" data-im-legend></p><${heading} id="im-account-title" tabindex="-1"></${heading}></div>
          <nav class="im-nav" aria-label="Dossier sections" hidden>
            ${go('overview', 'Overview', 'section')}${go('appearance', 'Appearance', 'section')}${go('career', 'Career', 'section')}
          </nav>
          <div class="im-back" hidden>${go('overview', '‹ Back to overview')}</div>
          <div class="im-service" hidden><p data-im-service-text role="status"></p><button type="button" class="im-secondary" data-im-retry hidden>Retry connection</button></div>
          <p class="im-message im-message-ok" role="status"></p>
          <p class="im-message im-message-error" role="alert"></p>
          <section data-im-panel="overview" hidden>
            <div class="im-overview" data-im-session-content hidden>
              <div class="im-summary">
                <span class="im-tag" data-im-kind></span>
                <h3 data-im-name></h3>
                <p class="im-rankline">Rank <strong data-im-rank></strong></p>
              </div>
              <div class="im-card" data-im-guest hidden>
                <p class="im-kicker">FIELD ACCESS</p>
                <h3>Playing as a guest</h3>
                <p>Your guest career progress carries over when you sign in. If preferences conflict, the account’s saved preferences are kept.</p>
                <div class="im-actions">${go('signin', 'Sign in', 'primary')}${go('signup', 'Create account', 'secondary')}</div>
              </div>
              <div class="im-card" data-im-signed-in hidden>
                <p class="im-kicker">ACCOUNT SESSION</p>
                <h3>Signed in</h3>
                <p>Signing out starts a fresh guest session. Your saved career and preferences stay with your account.</p>
                <div class="im-actions"><button type="button" class="im-secondary" data-im-action="signout" data-im-mutate>Sign out</button><a class="im-secondary" data-im-ops href="/admin" target="_blank" rel="noopener" hidden>Open arena operations (new tab)</a></div>
              </div>
            </div>
          </section>
          <section data-im-panel="appearance" hidden>
            <p class="im-intro">Set how you appear in the field and adjust motion preferences.</p>
            <form method="dialog" data-im-form="profile" class="im-form im-profile">
              <fieldset class="im-profile-fields" aria-label="Operator preferences">
                <label>Display name<input name="displayName" type="text" autocomplete="nickname"></label>
                <div class="im-fitout">
                  <label>Paint <span class="im-swatch" aria-hidden="true"></span><select name="paint"></select></label>
                  <label>Decal<select name="decals"></select></label>
                </div>
                <label class="im-check"><input type="checkbox" name="reduceMotion"><span>Reduce motion<small>Use fewer motion effects where supported.</small></span></label>
              </fieldset>
              <div class="im-actions">${submit('Save preferences')}<button type="button" class="im-link" data-im-discard hidden>Discard changes</button></div>
            </form>
          </section>
          <section data-im-panel="career" hidden>
            <p class="im-intro">Current rank <strong class="im-inline-rank" data-im-rank></strong></p>
            <dl class="im-stats">${stats.map((key) => `<div${key === 'seconds' ? ' class="im-time"' : ''}><dt>${key === 'seconds' ? 'Play time' : key === 'matches' ? 'Sorties' : pretty(key)}</dt><dd data-im-stat="${key}"></dd></div>`).join('')}</dl>
            <h3 class="im-medal-title">Achievements <span data-im-count></span></h3>
            <ul class="im-medals">${medals.map(([id, name, threshold, , alternative], index) => `<li data-im-medal="${id}">
              <span class="im-medal-mark" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
              <div><strong>${name}</strong><small>${threshold}</small><progress aria-label="${name} progress${alternative ? ' toward either threshold' : ''}"></progress>${alternative ? '<small class="im-medal-counts"></small>' : ''}</div>
              <span class="im-medal-state"></span>
            </li>`).join('')}</ul>
          </section>
          ${auth('signin', 'Access your saved career and preferences. Guest career progress carries over when you sign in.', email('username') + password('Password', 'current-password'), 'Sign in', go('recovery', 'Forgot password?') + go('signup', 'Create account') + go('confirm', 'Enter a confirmation code'))}
          ${auth('signup', 'Choose a password with 12–128 characters. Confirm your email address before signing in.', email('username') + password('Password', 'new-password'), 'Create account', go('signin', 'Already have an account? Sign in') + go('confirm', 'I have a confirmation code'))}
          ${auth('confirm', 'Enter the code sent to this email address. Use the same browser you used to sign up to confirm your email or resend the code.', email() + code('Confirmation code'), 'Confirm email', go('signin', 'Back to sign in'))}
          ${auth('recovery', 'Request a password reset code for the email you use to sign in.', email(), 'Send reset code', go('reset', 'I have a reset code') + go('signin', 'Back to sign in'))}
          ${auth('reset', 'Enter the reset code and choose a new password with 12–128 characters. You’ll sign in again afterward.', email() + code('Reset code') + password('New password', 'new-password'), 'Set new password', go('recovery', 'Request another reset code') + go('signin', 'Back to sign in'))}
        </div>
        <footer class="im-footer"><span>IRON MERIDIAN</span><span>IDENTITY / CAREER / EQUIPMENT</span></footer>
      </div>`;
    const $ = (selector) => dialog.querySelector(selector);
    panels = Object.fromEntries([...dialog.querySelectorAll('[data-im-panel]')].map((el) => [el.dataset.imPanel, el]));
    forms = Object.fromEntries([...dialog.querySelectorAll('form')].map((el) => [el.dataset.imForm, el]));
    profileForm = forms.profile;
    status = $('.im-message-ok'); issue = $('.im-message-error'); title = $('#im-account-title');
    service = $('.im-service'); serviceText = $('[data-im-service-text]'); retry = $('[data-im-retry]');
    nav = $('.im-nav'); legend = $('[data-im-legend]');
    (pageRoot || document.body).append(dialog);
    if (!pageRoot) mountDialog();
    dialog.addEventListener('click', onClick);
    dialog.addEventListener('submit', onSubmit);
    dialog.addEventListener('input', (event) => {
      const field = event.target;
      if (field.name === 'email') stagedEmail = field.value;
      if (field.form === profileForm) renderDraft();
    });
    window.addEventListener('pagehide', (event) => {
      if (!event.persisted) return;
      if (!pageRoot && dialog.open) closeDialog();
      else {
        clearAuth(true);
        if (session) loadProfile(session.profile);
        showView('overview', false);
      }
    });
    window.addEventListener('pageshow', (event) => { if (event.persisted) refresh(); });
    showView('overview', false);
  }

  function mountDialog() {
    const triggers = document.querySelectorAll('[data-account-open]');
    triggers.forEach(describeTrigger);
    if (!triggers.length) {
      const fallback = document.createElement('button');
      fallback.className = 'im-account-launch';
      fallback.type = 'button';
      fallback.setAttribute('data-account-open', '');
      fallback.innerHTML = `${mark}<span>Account</span>`;
      describeTrigger(fallback);
      document.body.append(fallback);
    }
    // Delegate so a header mounted by the game later works as well.
    document.addEventListener('click', (event) => {
      const trigger = event.target.closest?.('[data-account-open]');
      if (!trigger || event.defaultPrevented || trigger.matches(':disabled,[aria-disabled="true"]')) return;
      event.preventDefault();
      describeTrigger(trigger);
      if (dialog.open) return;
      opener = trigger;
      dialog.showModal();
      focusTitle();
      if (session) void refresh();
    });
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeDialog(); });
    dialog.addEventListener('close', () => { if (!dialog.open && opener) finishClose(); });
    // The personnel terminal must not drive gameplay keyboard or pointer handlers.
    for (const type of ['keydown', 'keyup', 'keypress', 'pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove', 'contextmenu', 'wheel', 'touchstart', 'touchmove', 'touchend']) {
      dialog.addEventListener(type, (event) => event.stopPropagation());
    }
  }

  function describeTrigger(trigger) {
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', 'iron-account-dialog');
  }

  function focusTitle() {
    if (!pageRoot) dialog.scrollTop = 0;
    title.focus({preventScroll: !pageRoot});
  }

  const isShowing = () => Boolean(pageRoot || dialog.open);

  function closeDialog() {
    dialog.close();
    finishClose();
  }

  function finishClose() {
    const trigger = opener;
    opener = null;
    clearAuth(true);
    if (session) loadProfile(session.profile);
    showView('overview', false);
    if (trigger?.isConnected) trigger.focus({preventScroll: true});
  }

  function clearAuth(clearEmail = false) {
    if (clearEmail) stagedEmail = '';
    for (const action of authViews) {
      const fields = forms[action].elements;
      if (fields.password) fields.password.value = '';
      if (fields.code) fields.code.value = '';
      if (clearEmail) fields.email.value = '';
    }
  }

  function feedback(text = '', error = false) {
    status.textContent = error ? '' : text;
    issue.textContent = error ? text : '';
  }

  function showView(next, focus = true) {
    if ((!session && next !== 'overview') || (session?.kind === 'account' && authViews.has(next))) return;
    if (view !== next) clearAuth();
    view = next;
    viewVersion++;
    title.textContent = titles[view];
    for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== view;
    if (authViews.has(view)) forms[view].elements.email.value = stagedEmail;
    feedback();
    renderChrome();
    if (focus && isShowing()) focusTitle();
  }

  function renderChrome() {
    const authOpen = authViews.has(view);
    legend.textContent = authOpen ? 'IDENTITY ACCESS' : {overview: 'OPERATOR / 01', appearance: 'OUTFITTING / 02', career: 'SERVICE LOG / 03'}[view];
    nav.hidden = !session || authOpen;
    dialog.querySelector('.im-back').hidden = !authOpen;
    for (const button of nav.querySelectorAll('[data-im-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset.imView === view));
    }
    service.hidden = !loadError && (Boolean(session) || !loading);
    const syncText = loading && (!session || loadError) ? 'Connecting to the account service…' : loadError
      ? session ? 'Could not sync. Showing the last loaded dossier.' : 'Account service is unavailable. Retry to load your dossier.'
      : '';
    if (serviceText.textContent !== syncText) serviceText.textContent = syncText;
    retry.hidden = !loadError;
    retry.setAttribute('aria-disabled', String(loading));
    for (const button of dialog.querySelectorAll('[data-im-mutate]')) {
      button.setAttribute('aria-disabled', String(busy || !session));
    }
    profileForm.querySelector('fieldset').disabled = busy || !session;
    profileForm.querySelector('[data-im-discard]').setAttribute('aria-disabled', String(busy || !session));
  }

  function setOption(field, choices, value) {
    if (!field.options.length) {
      for (const choice of choices) field.add(new Option(pretty(choice), choice));
    }
    for (const option of [...field.options]) if (!choices.includes(option.value)) option.remove();
    if (!choices.includes(value)) field.add(new Option(value ? `Current · ${pretty(value)}` : 'Current setting', value));
    field.value = value;
  }

  function readProfile() {
    const f = profileForm.elements;
    return {displayName: f.displayName.value, paint: f.paint.value, decals: f.decals.value, reduceMotion: f.reduceMotion.checked};
  }

  function loadProfile(profile, previous = null) {
    const f = profileForm.elements;
    const draft = readProfile();
    const value = (key) => previous && draft[key] !== previous[key] ? draft[key] : profile[key];
    const name = value('displayName');
    if (f.displayName.value !== name) f.displayName.value = name;
    f.reduceMotion.checked = value('reduceMotion');
    setOption(f.paint, paint, value('paint'));
    setOption(f.decals, decals, value('decals'));
    renderDraft();
  }

  function renderDraft() {
    const draft = readProfile();
    dialog.querySelector('.im-swatch').dataset.paint = draft.paint;
    dialog.querySelector('[data-im-discard]').hidden = !session || !profileFields.some((key) => draft[key] !== session.profile[key]);
  }

  function renderSession(previous, sameIdentity, fromProfile) {
    const $ = (selector) => dialog.querySelector(selector);
    $('[data-im-session-content]').hidden = !session;
    $('[data-im-guest]').hidden = session?.kind !== 'guest';
    $('[data-im-signed-in]').hidden = session?.kind !== 'account';
    $('[data-im-ops]').hidden = session?.kind !== 'account' || !session.isAdmin;
    if (!session) {
      $('[data-im-name]').textContent = '';
      $('[data-im-kind]').textContent = '';
      dialog.querySelectorAll('[data-im-rank], [data-im-stat], [data-im-count], .im-medal-state, .im-medal-counts').forEach((el) => { el.textContent = ''; });
      dialog.querySelectorAll('progress').forEach((el) => { el.value = 0; });
      loadProfile({displayName: '', paint: paint[0], decals: decals[0], reduceMotion: false});
      return;
    }
    const {kind, profile, career} = session;
    $('[data-im-kind]').textContent = kind === 'guest' ? 'GUEST OPERATOR' : 'ACCOUNT OPERATOR';
    $('[data-im-kind]').dataset.kind = kind;
    $('[data-im-name]').textContent = profile.displayName || (kind === 'guest' ? 'Guest' : 'Operator');
    dialog.querySelectorAll('[data-im-rank]').forEach((el) => { el.textContent = career.rank ? pretty(career.rank) : 'Not assigned'; });
    for (const key of stats) {
      const stat = $(`[data-im-stat="${key}"]`);
      stat.textContent = key === 'seconds' ? duration(career[key]) : fmt.format(career[key]);
      stat.parentElement.hidden = (key === 'matches' || key === 'wins') && career[key] === 0;
    }
    const unlocked = new Set(career.achievements);
    $('[data-im-count]').textContent = `${medals.filter(([id]) => unlocked.has(id)).length} / ${medals.length} unlocked`;
    for (const [id, , , [key, goal], alternative] of medals) {
      const row = $(`[data-im-medal="${id}"]`);
      const earned = unlocked.has(id);
      const progress = Math.min(goal, Math.max(0, career[key]));
      const bar = row.querySelector('progress');
      row.dataset.earned = String(earned);
      if (alternative) {
        const [otherKey, otherGoal] = alternative;
        const otherProgress = Math.min(otherGoal, Math.max(0, career[otherKey]));
        bar.max = 1;
        bar.value = Math.max(progress / goal, otherProgress / otherGoal);
        const target = (field, value, max) => field === 'seconds' ? `${duration(value)} / ${duration(max)}`
          : `${fmt.format(value)} / ${fmt.format(max)} ${field === 'matches' ? (max === 1 ? 'sortie' : 'sorties') : field}`;
        row.querySelector('.im-medal-counts').textContent = `${target(key, progress, goal)} · ${target(otherKey, otherProgress, otherGoal)}`;
      } else {
        bar.max = goal;
        bar.value = progress;
      }
      row.querySelector('.im-medal-state').textContent = earned ? 'Unlocked' : alternative ? 'Locked' : `${fmt.format(progress)} / ${goal}`;
    }
    if (!sameIdentity || fromProfile || profileFields.some((key) => previous.profile[key] !== profile[key])) {
      loadProfile(profile, sameIdentity && !fromProfile ? previous.profile : null);
    }
  }

  function isSession(data) {
    const p = data?.profile;
    const c = data?.career;
    return (data?.kind === 'guest' || data?.kind === 'account') && typeof data.playerId === 'string' &&
      typeof data.isAdmin === 'boolean' && p && ['displayName', 'paint', 'decals'].every((key) => typeof p[key] === 'string') &&
      typeof p.reduceMotion === 'boolean' && c && stats.every((key) => Number.isFinite(c[key])) &&
      typeof c.rank === 'string' && Array.isArray(c.achievements) && c.achievements.every((id) => typeof id === 'string');
  }

  function publish(data, action) {
    const previous = session;
    const retryHadFocus = document.activeElement === retry;
    const sameIdentity = Boolean(previous && data && previous.kind === data.kind && previous.playerId === data.playerId);
    session = data;
    loadError = !data;
    const nextSignature = data && JSON.stringify([data.kind, data.playerId, data.isAdmin,
      ...profileFields.map((key) => data.profile[key]), data.career.rank, ...stats.map((key) => data.career[key]),
      [...new Set(data.career.achievements)].sort()]);
    const changed = nextSignature !== signature;
    signature = nextSignature;
    if (changed || action === 'profile') renderSession(previous, sameIdentity, action === 'profile');
    if (!sameIdentity && previous) {
      clearAuth(true);
      showView('overview');
    } else renderChrome();
    if (isShowing() && retryHadFocus && retry.hidden) focusTitle();
    if (changed && data) {
      window.dispatchEvent(new CustomEvent('iron:account', {detail: structuredClone(data)}));
      if (!sameIdentity) window.dispatchEvent(new CustomEvent('iron-meridian:session-changed', {detail: structuredClone(data)}));
    }
  }

  async function request(path, body) {
    const response = await fetch(`/api/identity/${path}`, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin',
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
      ...(body ? {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {}),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw {status: response.status, code: data?.error?.code};
    if (path === 'session' || sessionActions.has(path)) {
      const expectedKind = {signin: 'account', signout: 'guest'}[path];
      if (isSession(data) && (!expectedKind || data.kind === expectedKind)) {
        // Only expose the session contract, even if the service returns unexpected fields.
        const {kind, playerId, isAdmin, profile, career} = data;
        return {
          kind, playerId, isAdmin,
          profile: Object.fromEntries(profileFields.map((key) => [key, profile[key]])),
          career: Object.fromEntries([...stats, 'rank', 'achievements'].map((key) => [key, career[key]])),
        };
      }
    } else if (data?.ok === true) return data;
    throw {status: 502};
  }

  function enqueue(work) {
    const job = serial.then(() => mounted).then(work);
    serial = job.catch(() => {});
    return job;
  }

  function refresh() {
    // Queue reads and writes together so slow progress reads cannot resurrect an old session.
    if (readJob?.revision === revision) return readJob.promise;
    const entry = {revision, promise: enqueue(async () => {
      loading = true;
      renderChrome();
      try {
        const data = await request('session');
        publish(data, 'session');
        return structuredClone(data);
      } catch (error) {
        if (error?.status === 401 || error?.status === 403) publish(null, 'session');
        loadError = true;
        return null;
      } finally {
        if (readJob === entry) readJob = null;
        loading = false;
        renderChrome();
      }
    })};
    readJob = entry;
    return entry.promise;
  }

  function onClick(event) {
    event.stopPropagation();
    const button = event.target.closest('button');
    if (!button || !dialog.contains(button)) return;
    if (button.hasAttribute('data-im-close')) return closeDialog();
    if (button.hasAttribute('data-im-retry')) return refresh();
    if (button.dataset.imView) return showView(button.dataset.imView);
    if (busy || !session) return;
    if (button.hasAttribute('data-im-discard')) {
      loadProfile(session.profile);
      profileForm.elements.displayName.focus();
      return;
    }
    const action = button.dataset.imAction;
    if (action === 'signout' && session.kind === 'account') perform(action, {});
    if (action === 'resend' && view === 'confirm') {
      const field = forms.confirm.elements.email;
      if (field.reportValidity()) {
        stagedEmail = field.value.trim();
        clearAuth();
        perform(action, {email: stagedEmail});
      }
    }
  }

  function onSubmit(event) {
    event.preventDefault();
    event.stopPropagation();
    const action = event.target.dataset.imForm;
    if (busy || !session || (action !== 'profile' && (view !== action || session.kind !== 'guest'))) return;
    if (action === 'profile' && view === 'appearance') return perform(action, readProfile());
    if (!authViews.has(action)) return;
    const fields = event.target.elements;
    stagedEmail = fields.email.value.trim();
    const body = {email: stagedEmail};
    if (fields.code) body.code = fields.code.value.trim();
    if (fields.password) body.password = fields.password.value;
    clearAuth();
    perform(action, body);
  }

  const errorCode = (error) => typeof error?.code === 'string' ? error.code.toLowerCase().replace(/[^a-z0-9]/g, '') : '';

  function failure(action, error) {
    const http = error?.status;
    const code = errorCode(error);
    if (http === 429 || /throttl|ratelimit|toomany|limitexceeded/.test(code)) return 'Too many attempts. Wait a little while before trying again.';
    if (!http || http >= 500 || ([404, 405].includes(http) && /notfound|methodnotallowed/.test(code)) || /unavailable|notconfigured/.test(code)) {
      return 'The account service could not complete that request. Please try again.';
    }
    if (action === 'signin') return 'Could not sign in. Check your email and password. If you haven’t confirmed your email, enter a confirmation code first.';
    if ((action === 'confirm' || action === 'resend') && /confirmationbrowser|signupcontext|samebrowser|browsermismatch|pendingregistration/.test(code)) {
      return 'Use the browser where you started signup to confirm your email or resend the code. If you already confirmed, try signing in.';
    }
    if (action === 'confirm' || action === 'reset') {
      if (/expiredcode/.test(code)) return `The ${action === 'reset' ? 'reset' : 'confirmation'} code expired. Request a new code.`;
      if (/password/.test(code) && action === 'reset') return 'Choose a stronger new password and re-enter your reset code.';
      if (code === 'invalidinput' && action === 'reset') return 'Check the email, six-digit reset code, and new password.';
      return `Could not verify the ${action === 'reset' ? 'reset' : 'confirmation'} code. Check the email and code, or request a new code.`;
    }
    if (action === 'signup') return /password/.test(code)
      ? 'Choose a stronger password and try again.'
      : 'Could not create an account with those details. Check the email and password, or try signing in or entering a confirmation code.';
    if (action === 'profile' || action === 'signout') {
      if (http === 401 || http === 403) return 'Your session could not be verified. The dossier is being reloaded.';
      if (http === 409 && action === 'profile') return 'Preferences changed elsewhere. Review your draft and save again.';
      return action === 'profile' ? 'Preferences were not saved. Check your display name and selections, then try again.' : 'Could not sign out. Please try again.';
    }
    return 'The code request could not be completed. Check the address and try again.';
  }

  function advanceAuth(action) {
    if (action === 'signup') {
      showView('confirm');
      feedback('If a confirmation code can be sent to that address, look for it in your inbox.');
    } else if (action === 'confirm') {
      showView('signin');
      feedback('Email confirmed. Sign in to continue.');
    } else if (action === 'recovery') {
      showView('reset');
      feedback('If a reset code can be sent to that address, look for it in your inbox.');
    } else if (action === 'reset') {
      showView('signin');
      feedback('Password updated. Sign in with your new password.');
    } else if (action === 'resend') {
      feedback('If a confirmation code can be sent to that address, look for it in your inbox.');
    }
  }

  function privateCodeOutcome(action, error) {
    if (![400, 404, 409].includes(error?.status)) return false;
    const code = errorCode(error);
    if (action === 'signup') return /alreadyexists|usernameexists|emailinuse|accountinuse/.test(code) || error.status === 409;
    return (action === 'resend' || action === 'recovery') && /usernotfound|accountnotfound|emailnotfound|unknownuser|unknownemail|alreadyconfirmed/.test(code);
  }

  function perform(action, body) {
    if (busy) return;
    const initialView = viewVersion;
    const identity = session;
    const activeView = () => isShowing() && viewVersion === initialView;
    const profileDraft = action === 'profile' ? {...body} : null;
    busy = true;
    revision++;
    feedback(action === 'profile' ? 'Saving preferences…' : 'Working…');
    renderChrome();
    enqueue(async () => {
      try {
        // A queued refresh may have switched identity before this write could start.
        if (identity?.playerId !== session?.playerId || identity?.kind !== session?.kind) return;
        if (profileDraft) {
          // Preserve newer server values for fields the player did not change.
          for (const key of profileFields) if (profileDraft[key] === identity.profile[key]) body[key] = session.profile[key];
        }
        const inFlight = request(action, body);
        delete body.code;
        delete body.password;
        const data = await inFlight;
        const current = activeView();
        if (sessionActions.has(action)) publish(data, action);
        if (!current) return;
        if (action === 'signin') {
          feedback('Signed in. Your account dossier is ready.');
        } else if (action === 'signout') {
          feedback('Signed out. You’re now in a fresh guest session.');
        } else if (action === 'profile') {
          feedback('Preferences saved.');
        } else advanceAuth(action);
      } catch (error) {
        const current = activeView();
        const http = error?.status;
        const invalidSession = (action === 'profile' || action === 'signout') && (http === 401 || http === 403);
        if (invalidSession) {
          // Do not continue showing an unverified account dossier.
          publish(null, 'session');
        }
        if (current) {
          if (action === 'reset' && errorCode(error) === 'resetsigninrequired') {
            showView('signin');
            feedback('The password change could not be verified. Try signing in with your new password.');
          } else if (privateCodeOutcome(action, error)) advanceAuth(action);
          else feedback(failure(action, error), true);
        }
        // A lost or malformed response doesn't prove a session write didn't happen.
        if (invalidSession || (action === 'profile' && http === 409) || (sessionActions.has(action) && (!http || http === 502))) refresh();
      } finally {
        delete body.code;
        delete body.password;
        busy = false;
        renderChrome();
      }
    });
  }
})();
