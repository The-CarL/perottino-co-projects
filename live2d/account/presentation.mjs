const htmlEntities = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => htmlEntities[character]);
}

const appearanceLabels = new Map([
  ['amber', 'Amber'],
  ['mint', 'Mint'],
  ['violet', 'Violet'],
]);

function renderGuest() {
  return `
    <section aria-labelledby="account-optional">
      <h2 id="account-optional">An account is optional</h2>
      <p>Verify your email to save your display name, appearance, and the light you bank while signed in. Light banked as a guest does not transfer to your account.</p>
      <p>Return promptly after signing in. If your guest run has ended, the game will ask whether you want to rejoin.</p>
      <div class="actions">
        <form method="post" action="/auth/signup">
          <button type="submit">Create an account</button>
        </form>
        <form method="post" action="/auth/login">
          <button type="submit" class="secondary">Sign in</button>
        </form>
      </div>
    </section>
    <section aria-labelledby="account-recovery">
      <h2 id="account-recovery">Need to recover access?</h2>
      <p id="recovery-help">If an account can be recovered with that address, you’ll receive instructions.</p>
      <form method="post" action="/auth/recover">
        <button type="submit" class="secondary" aria-describedby="recovery-help">Recover account</button>
      </form>
    </section>`;
}

function renderVerified(profile, appearances) {
  const options = [...new Set(appearances.filter(token => appearanceLabels.has(token)))];
  // The service can report empty cosmetics with a stored balance.
  const hasNoCosmetics = profile === null || (profile.displayName === null && profile.appearance === null);
  const selectedAppearance = hasNoCosmetics
    ? (options.includes('amber') ? 'amber' : options[0])
    : profile.appearance;
  const total = profile === null ? 0 : profile.lifetimeLightBanked;
  const previewLabel = appearanceLabels.get(selectedAppearance);
  const hasSelection = options.includes(selectedAppearance);

  return `
    <section aria-labelledby="banked-heading">
      <h2 id="banked-heading">Lifetime light banked</h2>
      <p class="total">${escapeHtml(total ?? 'Unavailable')}</p>
      <p>${hasNoCosmetics ? 'No saved display name or appearance yet. Choose both to personalize your profile.' : 'Your saved profile was restored.'}</p>
    </section>
    <section aria-labelledby="profile-heading">
      <h2 id="profile-heading">Profile</h2>
      <form method="post" action="/account" class="profile">
        <div class="field">
          <label for="display-name">Display name</label>
          <p id="display-name-help" class="hint">Your display name is public. Choose a nickname, not your email address. Use 1–20 characters (Unicode code points): letters, digits, spaces, underscores, apostrophes, or hyphens.</p>
          <input type="text" id="display-name" name="displayName" value="${escapeHtml(profile?.displayName)}"
            autocomplete="nickname" aria-describedby="display-name-help" required>
        </div>
        <div class="field">
          <label for="appearance">Appearance</label>
          <select id="appearance" name="appearance" aria-describedby="appearance-preview" required>
            ${hasSelection ? '' : '<option value="" selected disabled>Choose an appearance</option>'}
            ${options.map(token => `<option value="${escapeHtml(token)}"${token === selectedAppearance ? ' selected' : ''}>${escapeHtml(appearanceLabels.get(token))}</option>`).join('\n            ')}
          </select>
          <p class="preview" id="appearance-preview">${previewLabel
            ? `<span class="swatch swatch--${escapeHtml(selectedAppearance)}" aria-hidden="true"></span>
              <span>${hasNoCosmetics ? 'Starting' : 'Saved'} appearance: ${escapeHtml(previewLabel)}. The preview updates after saving.</span>`
            : 'No preview available. The preview updates after saving.'}</p>
        </div>
        <button type="submit">Save profile</button>
      </form>
    </section>
    <section aria-label="Sign out">
      <form method="post" action="/auth/logout">
        <button type="submit" class="secondary">Sign out</button>
      </form>
    </section>`;
}

function renderUnavailable() {
  return `
    <section aria-labelledby="account-unavailable">
      <h2 id="account-unavailable">Account temporarily unavailable</h2>
      <p>We can’t show your account details right now. Try again or return to the game.</p>
      <a href="/account">Retry account</a>
    </section>`;
}

export function renderAccountPage({ state, profile, message, appearances = [] }) {
  const content = state === 'guest'
    ? renderGuest()
    : state === 'verified' && (profile === null || (profile && typeof profile === 'object'))
      ? renderVerified(profile, appearances)
      : renderUnavailable();

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Account · Lantern Relay</title>
  <style>
    :root {
      color-scheme: dark;
      font: 100%/1.5 system-ui, sans-serif;
      color: #f5eee5;
      background: #14121c;
    }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; }
    main { width: min(100%, 42rem); margin-inline: auto; padding: clamp(1rem, 4vw, 2.5rem); }
    h1, h2, p { margin: 0; overflow-wrap: anywhere; }
    h1 { font-size: clamp(2rem, 6vw, 3rem); line-height: 1.15; }
    h2 { font-size: 1.25rem; line-height: 1.25; }
    header { display: grid; justify-items: start; gap: .5rem; margin-bottom: 1.25rem; }
    .brand { color: #f7cc82; font-weight: 600; }
    a { color: #f7cc82; text-underline-offset: .2em; }
    header a, section > a { display: inline-flex; min-height: 2.75rem; align-items: center; }
    section, .status {
      margin-block: .875rem;
      padding: clamp(1rem, 3vw, 1.5rem);
      border: 1px solid #766881;
      border-radius: .75rem;
      background: #211c2b;
    }
    section { display: grid; gap: .75rem; }
    .status { border-inline-start: .25rem solid #f7cc82; }
    .total { font-size: clamp(1.75rem, 5vw, 2.5rem); font-weight: 700; font-variant-numeric: tabular-nums; }
    .actions { display: flex; flex-wrap: wrap; gap: .75rem; }
    form { margin: 0; }
    .profile { display: grid; justify-items: start; gap: 1.25rem; }
    .field { display: grid; gap: .5rem; width: 100%; min-width: 0; }
    label { font-weight: 600; }
    .hint, .preview { color: #d8ccdf; }
    input, select, button {
      font: inherit;
      min-height: 2.75rem;
      max-width: 100%;
      padding: .55rem .8rem;
      border: 1px solid #a597b2;
      border-radius: .4rem;
    }
    input, select { width: 100%; color: inherit; background: #14121c; }
    button { color: #211708; background: #f7cc82; border-color: #f7cc82; font-weight: 650; cursor: pointer; }
    button.secondary { color: #f5eee5; background: #302639; border-color: #a597b2; }
    :focus-visible { outline: 3px solid #b9e3ff; outline-offset: 3px; }
    .preview { display: flex; align-items: center; gap: .65rem; }
    .swatch { flex: none; width: 1.5rem; height: 1.5rem; border: 1px solid currentColor; border-radius: 50%; }
    .swatch--amber { background: #f7b957; }
    .swatch--mint { background: #89e3b9; }
    .swatch--violet { background: #cbb1ff; }
    @media (forced-colors: active) {
      .swatch { forced-color-adjust: none; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="brand">Lantern Relay</p>
      <h1>Account</h1>
      <a href="/">Back to game</a>
    </header>
    ${message == null || message === '' ? '' : `<p class="status" role="status">${escapeHtml(message)}</p>`}
    ${content}
  </main>
</body>
</html>`;
}
