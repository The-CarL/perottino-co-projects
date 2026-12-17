import { icon, ridgeMark } from './icons.js';
import { createRadar } from './radar.js';

const CONNECTION = {
  connecting: ['Linking', 'Joining the arena'],
  online: ['Live', 'Connected to the arena'],
  reconnecting: ['Reconnecting', 'Re-establishing arena link'],
  full: ['Arena full', 'Waiting for an open slot'],
  offline: ['Offline', 'Arena link unavailable'],
};

const TOOLBAR = [
  ['standings', 'Standings'], ['loadout', 'Loadout'], ['settings', 'Settings'],
  ['account', 'Account'], ['admin', 'Admin'],
];

const markup = `
  <div class="fr-hud">
    <div class="fr-vignette" aria-hidden="true"></div>
    <div class="fr-hit-edge" aria-hidden="true"></div>
    <header class="fr-top">
      <div class="fr-brand" aria-label="Flux Ridge">
        ${ridgeMark}
        <div class="fr-brand-type">
          <h1><span>Flux</span> Ridge</h1>
          <div class="fr-brand-sub"><i aria-hidden="true"></i> Canyon circuit</div>
        </div>
      </div>
      <section class="fr-link fr-plate" aria-label="Arena connection" data-link="connecting">
        <div class="fr-link-status" role="status"><i aria-hidden="true"></i><span data-fr="linkText">Linking</span></div>
        <div class="fr-link-metric" title="Human pilots"><strong data-fr="humans">–</strong><span data-fr="pilotLabel">Pilots</span></div>
        <div class="fr-link-metric fr-bot-count" title="Training opponents"><strong data-fr="bots">–</strong><span data-fr="droneLabel">Drones</span></div>
        <div class="fr-link-metric fr-ping" title="Round-trip latency">${icon('signal')}<strong data-fr="ping">–</strong><span>ms</span></div>
      </section>
      <nav class="fr-tools" aria-label="Arena menus">
        ${TOOLBAR.map(([section, label]) => `<button type="button" class="fr-tool fr-tool-${section}" data-fr-open="${section}" aria-haspopup="dialog" aria-label="${label}"${section === 'admin' ? ' hidden' : ''}>${icon(section)}<span aria-hidden="true" class="fr-tooltip">${label}</span></button>`).join('')}
      </nav>
    </header>
    <div class="fr-advisory" data-fr="advisory" hidden>
      ${icon('signal')}<span data-fr="linkDetail"></span>
    </div>
    <aside class="fr-race" aria-label="Arena leaders">
      <div class="fr-race-card fr-plate">
        <div class="fr-panel-heading">
          <span class="fr-panel-index" aria-hidden="true">01 /</span>
          <h2>Ridge leaders</h2>
          <span class="fr-col-head">Tags</span>
        </div>
        <ol data-fr="leaders" class="fr-leaders"></ol>
        <div class="fr-empty" data-fr="emptyLeaders">Awaiting pilot data</div>
      </div>
      <ul data-fr="feed" class="fr-feed" aria-label="Recent tags" hidden></ul>
    </aside>
    <section class="fr-rig fr-plate" aria-label="My rig telemetry" data-condition="waiting">
      <div class="fr-rig-top">
        <span class="fr-panel-index" aria-hidden="true">02 /</span>
        <span class="fr-call-sign" data-fr="rigName">Guest pilot</span>
        <span class="fr-rig-state" data-fr="condition">Awaiting link</span>
      </div>
      <div class="fr-integrity" role="meter" aria-label="Rig integrity" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="Awaiting link">
        <div class="fr-integrity-label"><span class="fr-hp-full">Integrity</span><span class="fr-hp-short" aria-hidden="true">HP</span><strong data-fr="hp">–</strong><small>%</small></div>
        <div class="fr-health-track" aria-hidden="true"><div class="fr-health-fill"></div></div>
      </div>
      <dl class="fr-stats">
        <div><dd data-fr="tags">0</dd><dt>Tags</dt></div>
        <div><dd data-fr="downs">0</dd><dt>Downs</dt></div>
        <div><dd data-fr="streak">0</dd><dt>Streak</dt></div>
      </dl>
    </section>
    <section class="fr-radar fr-plate" aria-label="Tactical map">
      <div class="fr-panel-heading">
        <span class="fr-panel-index" aria-hidden="true">03 /</span>
        <h2>Terrain scan</h2>
        <span class="fr-north" title="North up">${icon('north')} N</span>
      </div>
      <canvas class="fr-radar-canvas" aria-hidden="true"></canvas>
      <div class="fr-map-legend" aria-hidden="true">
        <span><i class="fr-you-dot"></i>You</span>
        <span><i class="fr-pilot-dot"></i>Pilot</span>
        <span><i class="fr-drone-dot"></i>Drone</span>
      </div>
    </section>
    <div class="fr-bottom">
      <div class="fr-notice" data-fr="notice" data-tone="cyan" hidden>
        <div class="fr-notice-icon" aria-hidden="true"></div>
        <div class="fr-notice-body"><strong data-fr="noticeTitle"></strong><span data-fr="noticeDetail"></span></div>
        <strong data-fr="noticeCount" class="fr-notice-count" aria-hidden="true"></strong>
      </div>
      <div class="fr-sr" data-fr="announce" role="status"></div>
      <div class="fr-hints" data-fr="hints" aria-hidden="true" hidden>
        <p class="fr-hints-desktop"><span>Drive <kbd>WASD</kbd><small> or </small><kbd>↑ ↓ ← →</kbd></span><span>Aim <kbd>Mouse</kbd></span><span>Fire <kbd>Click</kbd><small> or </small><kbd>Space</kbd></span></p>
        <p class="fr-hints-touch"><span><i>L</i> Drag to drive</span><span><i>R</i> Drag to aim + fire</span></p>
      </div>
    </div>
    <p class="fr-sr">Keyboard controls: W A S D or arrow keys to drive, mouse to aim, click or space to fire. Touch controls: drag on the left to drive, drag on the right to aim and fire.</p>
    <dialog class="fr-standings" aria-labelledby="fr-standings-title">
      <div class="fr-stand-head">
        <div><span class="fr-stand-kicker">Flux Ridge / Canyon circuit</span><h2 id="fr-standings-title">Live standings</h2></div>
        <button type="button" class="fr-tool fr-close" aria-label="Close standings" autofocus>${icon('cross')}</button>
      </div>
      <table>
        <thead><tr><th scope="col">Rank</th><th scope="col">Pilot</th><th scope="col">Tags</th><th scope="col">Downs</th><th scope="col">Streak</th></tr></thead>
        <tbody data-fr="standings"></tbody>
      </table>
      <p class="fr-empty" data-fr="emptyStandings">Awaiting pilot data</p>
    </dialog>
  </div>
  <div class="fr-peripheral"></div>`;

const put = (node, value) => {
  const text = String(value ?? '');
  if (node.textContent !== text) node.textContent = text;
};
const attribute = (node, name, value) => {
  const text = String(value);
  if (node.getAttribute(name) !== text) node.setAttribute(name, text);
};
const dataset = (node, name, value) => {
  if (node.dataset[name] !== value) node.dataset[name] = value;
};
const score = n => Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
const displayScore = n => score(n) > 99 ? '99+' : String(score(n));
const percent = (value, max) => Number.isFinite(value) && max > 0 ? Math.round(Math.max(0, Math.min(100, value / max * 100))) : 0;
const playerName = p => p?.name || (p?.bot ? 'Drone' : 'Pilot');

export function orderPilots(players) {
  return [...players].sort((a, b) => score(b.kills) - score(a.kills) || score(a.deaths) - score(b.deaths) ||
    score(b.streak) - score(a.streak) || String(a.id).localeCompare(String(b.id)));
}

function make(dom, tag, cls) {
  const node = dom.createElement(tag);
  if (cls) node.className = cls;
  return node;
}

function makeLeader(dom) {
  const el = make(dom, 'li', 'fr-leader');
  const rank = make(dom, 'span', 'fr-leader-rank');
  const dot = make(dom, 'i', 'fr-leader-dot');
  dot.setAttribute('aria-hidden', 'true');
  const name = make(dom, 'span', 'fr-leader-name');
  const points = make(dom, 'strong', 'fr-leader-points');
  el.append(rank, dot, name, points);
  return { el, rank, dot, name, points };
}

function makeStanding(dom) {
  const el = make(dom, 'tr');
  const fields = Array.from({ length: 5 }, () => make(dom, 'td'));
  el.append(...fields);
  return { el, fields };
}

function updateRows(container, rows, count, factory) {
  for (let i = rows.length; i < count; i++) {
    const row = factory(container.ownerDocument);
    rows.push(row);
    container.append(row.el);
  }
  for (let i = 0; i < rows.length; i++) rows[i].el.hidden = i >= count;
}

export function createHud(root, actions, { map, attachPanels }) {
  const dom = root.ownerDocument;
  const win = dom.defaultView;
  root.classList.add('fr-interface');
  root.innerHTML = markup;
  const one = sel => root.querySelector(sel);
  const ref = Object.fromEntries([...root.querySelectorAll('[data-fr]')].map(node => [node.dataset.fr, node]));
  const hud = one('.fr-hud');
  const link = one('.fr-link');
  const rig = one('.fr-rig');
  const meter = one('.fr-integrity');
  const health = one('.fr-health-fill');
  const hitEdge = one('.fr-hit-edge');
  const noticeIcon = one('.fr-notice-icon');
  const standings = one('.fr-standings');
  const buttons = one('.fr-tools');
  const account = one('[data-fr-open="account"]');
  const admin = one('[data-fr-open="admin"]');
  const radar = createRadar(one('.fr-radar-canvas'), map);
  if (map.name) {
    attribute(one('.fr-radar'), 'aria-label', `Tactical map: ${map.name}`);
    put(one('.fr-brand-sub'), map.name);
    one('.fr-brand-sub').prepend(make(dom, 'i'));
  }
  const panels = attachPanels(one('.fr-peripheral'), actions);
  const leaderRows = [], standingsRows = [];
  const knownNames = new Map();
  const feed = [];
  let rows = [], localId, state, standingsCaller, shownHints = false, hintsTimer, pulseTimer;
  let toast, lastIcon, feedTimer;

  const clock = () => win.performance.now();
  function standingsTable() {
    if (!standings.open) return;
    updateRows(ref.standings, standingsRows, rows.length, makeStanding);
    ref.emptyStandings.hidden = rows.length > 0;
    rows.forEach((p, i) => {
      const { el, fields } = standingsRows[i];
      dataset(el, 'self', p.id === localId ? 'true' : 'false');
      const marker = p.id === localId ? ' · You' : p.bot ? ' · Drone' : '';
      [i + 1, `${playerName(p)}${marker}`, score(p.kills), score(p.deaths), score(p.streak)].forEach((value, j) => put(fields[j], value));
    });
  }

  function openMenu(event) {
    const opener = event.target.closest('button[data-fr-open]');
    if (!opener || opener.hidden) return;
    const section = opener.dataset.frOpen;
    if (section === 'standings') {
      if (panels.blocked() || standings.open) return;
      standingsCaller = opener;
      standings.showModal();
      standingsTable();
    } else if (!standings.open) {
      // Safari does not always focus a clicked button; give the drawer a
      // dependable caller to restore on dismissal.
      opener.focus({ preventScroll: true });
      panels.open(section);
    }
  }
  function restoreStandingsFocus() {
    standingsCaller?.focus({ preventScroll: true });
    standingsCaller = null;
  }
  function closeStandings() { standings.close(); }
  buttons.addEventListener('click', openMenu);
  standings.addEventListener('close', restoreStandingsFocus);
  one('.fr-close').addEventListener('click', closeStandings);

  function setStatus(next) {
    if (!Object.hasOwn(CONNECTION, next) || state === next) return;
    state = next;
    dataset(link, 'link', next);
    dataset(hud, 'connection', next);
    put(ref.linkText, CONNECTION[next][0]);
    put(ref.linkDetail, CONNECTION[next][1]);
    ref.advisory.hidden = next === 'online' || next === 'connecting';
    if (next !== 'online') {
      put(ref.ping, '–');
      put(ref.humans, '–');
      put(ref.bots, '–');
      put(ref.pilotLabel, 'Pilots');
      put(ref.droneLabel, 'Drones');
      toast = undefined;
      showNotice();
      radar.update(null);
      put(ref.condition, next === 'connecting' ? 'Awaiting link' : 'Link lost');
    }
  }

  function refreshFeed() {
    const now = clock();
    while (feed.length && feed.at(-1).until <= now) feed.pop().node.remove();
    ref.feed.hidden = feed.length === 0;
    win.clearTimeout(feedTimer);
    if (feed.length) feedTimer = win.setTimeout(refreshFeed, Math.max(1, feed.at(-1).until - now));
  }

  function appendTag(killer, victim, self) {
    const node = make(dom, 'li', 'fr-feed-line');
    const a = make(dom, 'span', 'fr-feed-name'), b = make(dom, 'span', 'fr-feed-name');
    const scope = make(dom, 'span', 'fr-feed-icon');
    scope.innerHTML = icon('scope');
    scope.setAttribute('aria-label', ' tagged ');
    a.textContent = killer;
    b.textContent = victim;
    node.append(a, scope, b);
    dataset(node, 'self', self ? 'true' : 'false');
    ref.feed.prepend(node);
    feed.unshift({ node, until: clock() + 5700 });
    if (feed.length > 3) feed.pop().node.remove();
    refreshFeed();
  }

  function notify(title, detail, glyph, tone, priority, duration = 2400) {
    const now = clock();
    if (toast && toast.until > now && toast.priority > priority) return;
    toast = { title, detail, glyph, tone, priority, until: now + duration };
    put(ref.announce, `${title}. ${detail}`);
  }

  function showNotice(me) {
    let shown = toast && toast.until > clock() ? toast : null;
    if (state === 'online' && me?.respawn > 0) {
      shown = { title: 'Rig down', detail: toast?.tone === 'danger' ? toast.detail : 'Rebuilding your rig', glyph: 'rotate', tone: 'danger', count: `${Math.ceil(me.respawn / 1000)}s` };
    }
    ref.notice.hidden = !shown;
    if (!shown) return;
    dataset(ref.notice, 'tone', shown.tone);
    put(ref.noticeTitle, shown.title);
    put(ref.noticeDetail, shown.detail);
    put(ref.noticeCount, shown.count ?? '');
    ref.noticeCount.hidden = !shown.count;
    if (shown.glyph !== lastIcon) {
      noticeIcon.innerHTML = icon(shown.glyph);
      lastIcon = shown.glyph;
    }
  }

  function hitPulse() {
    // One subdued edge effect per burst, never a full-screen flash.
    if (pulseTimer) return;
    hitEdge.classList.add('fr-hit-active');
    pulseTimer = win.setTimeout(() => {
      hitEdge.classList.remove('fr-hit-active');
      pulseTimer = null;
    }, 360);
  }

  function dismissHints() {
    if (shownHints && ref.hints.hidden) return;
    shownHints = true;
    win.clearTimeout(hintsTimer);
    ref.hints.hidden = true;
  }

  function update(frame) {
    if (!frame) return;
    const players = frame.players ?? [];
    localId = frame.id;
    const me = frame.me ?? players.find(p => p.id === localId);
    const display = me ?? frame.profile;
    const hasSession = !!frame.session;
    account.classList.toggle('fr-signed-in', hasSession);
    attribute(account, 'aria-description', hasSession ? 'Signed in' : 'Guest');
    admin.hidden = !frame.session?.admin;
    panels.update(frame);

    if (state === 'online') {
      const humans = players.reduce((total, p) => total + (p.bot ? 0 : 1), 0);
      const drones = players.length - humans;
      put(ref.humans, humans);
      put(ref.pilotLabel, humans === 1 ? 'Pilot' : 'Pilots');
      put(ref.bots, drones);
      put(ref.droneLabel, drones === 1 ? 'Drone' : 'Drones');
      put(ref.ping, Number.isFinite(frame.ping) && frame.ping >= 0 ? score(frame.ping) : '–');
    }

    rows = orderPilots(players);
    const activeLeaders = Math.min(4, rows.length);
    updateRows(ref.leaders, leaderRows, activeLeaders, makeLeader);
    ref.emptyLeaders.hidden = activeLeaders > 0;
    for (let i = 0; i < activeLeaders; i++) {
      const p = rows[i];
      const row = leaderRows[i];
      const mine = p.id === localId;
      dataset(row.el, 'role', mine ? 'self' : p.bot ? 'drone' : 'pilot');
      put(row.rank, String(i + 1).padStart(2, '0'));
      put(row.name, playerName(p));
      attribute(row.name, 'aria-label', `${playerName(p)}${mine ? ', you' : p.bot ? ', training drone' : ''}`);
      put(row.points, displayScore(p.kills));
    }
    standingsTable();

    const hp = percent(me?.hp, me?.maxHp);
    const down = me?.respawn > 0;
    const condition = !me ? 'waiting' : down ? 'down' : hp <= 24 ? 'critical' : me.shield > 0 ? 'shield' : me.boost > 0 ? 'boost' : 'ready';
    const conditionText = { waiting: 'Awaiting link', down: 'Rebuilding', critical: 'Critical', shield: 'Shielded', boost: 'Overdrive', ready: 'Online' }[condition];
    put(ref.rigName, display?.name || 'Guest pilot');
    put(ref.condition, state === 'online' ? conditionText : state === 'connecting' ? 'Awaiting link' : 'Link lost');
    put(ref.hp, me ? hp : '–');
    put(ref.tags, displayScore(me?.kills));
    put(ref.downs, displayScore(me?.deaths));
    put(ref.streak, displayScore(me?.streak));
    dataset(rig, 'condition', condition);
    attribute(meter, 'aria-valuenow', hp);
    attribute(meter, 'aria-valuetext', me ? `${hp}% integrity` : 'Awaiting link');
    const healthValue = String(hp / 100);
    if (health.style.getPropertyValue('--fr-health') !== healthValue) health.style.setProperty('--fr-health', healthValue);

    if (!shownHints && state === 'online' && me) {
      shownHints = true;
      ref.hints.hidden = false;
      hintsTimer = win.setTimeout(dismissHints, 7400);
    }
    for (const p of players) knownNames.set(p.id, playerName(p));
    if (state === 'online' && !down && toast?.tone === 'danger') toast = undefined;
    if (state === 'online') for (const event of frame.events ?? []) {
      if (event.type === 'kill') {
        const killer = knownNames.get(event.killer) ?? 'Pilot';
        const victim = knownNames.get(event.victim) ?? 'Pilot';
        const didTag = event.killer === localId;
        const wasTagged = event.victim === localId;
        appendTag(killer, victim, didTag || wasTagged);
        if (!localId) continue;
        if (wasTagged) notify('Rig down', `Tagged by ${killer}`, 'rotate', 'danger', 3);
        else if (didTag) {
          const streak = score(event.streak ?? me?.streak);
          notify(streak >= 2 ? `${streak} tag streak` : 'Tag confirmed', victim, 'scope', streak >= 2 ? 'amber' : 'cyan', 2);
        }
      } else if (localId && event.id === localId && event.type === 'pickup') {
        if ((event.kind ?? event.pickup) === 'repair') notify('Rig repaired', 'Integrity recovered', 'check', 'cyan', 1);
        else notify('Overdrive', 'Flux boost active', 'bolt', 'amber', 1);
      } else if (localId && event.id === localId && event.type === 'spawn' && toast?.tone === 'danger') {
        toast = undefined;
      } else if (localId && event.id === localId && event.type === 'shot') {
        dismissHints();
      } else if (localId && event.id === localId && event.type === 'hit' && frame.profile?.preferences?.shake !== false) hitPulse();
    }
    // Keep one previous snapshot's names available for tag events involving a departing pilot.
    knownNames.clear();
    for (const p of players) knownNames.set(p.id, playerName(p));
    if (state === 'online') radar.update(frame);
    showNotice(me);
  }

  setStatus('connecting');
  return {
    update,
    status: setStatus,
    dismissHints,
    blocked: () => standings.open || panels.blocked(),
    dispose() {
      standings.removeEventListener('close', restoreStandingsFocus);
      if (standings.open) standings.close();
      buttons.removeEventListener('click', openMenu);
      win.clearTimeout(hintsTimer);
      win.clearTimeout(pulseTimer);
      win.clearTimeout(feedTimer);
      panels.dispose();
      radar.dispose();
      hud.remove();
      one('.fr-peripheral')?.remove();
      root.classList.remove('fr-interface');
    },
  };
}
