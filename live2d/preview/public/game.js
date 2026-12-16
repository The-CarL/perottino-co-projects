(() => {
  'use strict';

  const WIDTH = 800;
  const HEIGHT = 460;
  const SPEED = 245; // Scene units per second, independent of viewport size.
  const BOOST_MS = 6000;
  const REFILL_MS = 850;
  const START = { x: 400, y: 328 };
  const HOME = { x: 400, y: 230, radius: 39 };
  const byId = (id) => document.getElementById(id);
  const field = byId('playfield');
  const scene = field.querySelector('.scene');
  const player = byId('player');
  const score = byId('light-banked');
  const carrying = byId('carrying');
  const status = byId('game-status');
  const carrySprite = byId('carried-spark');
  const doubleSprite = byId('carried-double');
  const homeRing = field.querySelector('.home-ring');
  const patches = ['west', 'east'].map((id, index) => {
    const label = byId(`boost-${id}`);
    return {
      id, x: index === 0 ? 179 : 621, y: 230, radius: 32,
      name: index === 0 ? 'West patch' : 'East patch',
      art: byId(`patch-${id}`), label, countdown: label.querySelector('span'),
      refillAt: 0, boostUntil: 0
    };
  });
  const landmarks = Object.fromEntries(patches.map((patch) => [patch.id, patch]));
  landmarks.home = HOME;

  const directions = new Map([
    ['left', { x: -1, y: 0 }], ['up', { x: 0, y: -1 }],
    ['down', { x: 0, y: 1 }], ['right', { x: 1, y: 0 }]
  ]);
  const keys = new Map([
    ['arrowleft', 'left'], ['a', 'left'], ['arrowup', 'up'], ['w', 'up'],
    ['arrowdown', 'down'], ['s', 'down'], ['arrowright', 'right'], ['d', 'right']
  ]);
  const pad = [...document.querySelectorAll('[data-direction]')];
  const heldKeys = new Set();
  const heldPads = new Map();
  const position = { ...START };
  let cargo = null;
  let total = 0;
  let bankFlashUntil = 0;
  let boostPatch = null;
  let target = null;
  let dragId = null;
  let frame = null;
  let previousTime = 0;

  function announce(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function renderCargo() {
    const value = cargo?.value ?? 0;
    carrying.dataset.value = String(value);
    carrying.textContent = value === 2 ? '2× spark' : value === 1 ? '1-point spark' : 'None';
    carrySprite.setAttribute('visibility', value === 1 ? 'visible' : 'hidden');
    doubleSprite.setAttribute('visibility', value === 2 ? 'visible' : 'hidden');
    player.dataset.carry = String(value);
  }

  function renderPatches(now) {
    for (const patch of patches) {
      const ready = String(patch.refillAt === 0);
      const boosted = patch === boostPatch;
      if (patch.art.dataset.ready !== ready) patch.art.dataset.ready = ready;
      if (patch.label.hidden === boosted) patch.label.hidden = !boosted;
      if (patch.art.dataset.boosted !== String(boosted)) patch.art.dataset.boosted = String(boosted);
      if (boosted) {
        const text = `${Math.max(1, Math.ceil((patch.boostUntil - now) / 1000))}s`;
        if (patch.countdown.textContent !== text) patch.countdown.textContent = text;
      }
    }
  }

  function updateTimers(now) {
    for (const patch of patches) {
      if (patch.refillAt && now >= patch.refillAt) patch.refillAt = 0;
    }
    if (boostPatch && now >= boostPatch.boostUntil) {
      boostPatch.boostUntil = 0;
      boostPatch = null;
      if (!cargo) announce('Boost faded. Either patch can start your next relay.');
    }
    if (bankFlashUntil && now >= bankFlashUntil) {
      bankFlashUntil = 0;
      homeRing.classList.remove('is-banking');
    }
    renderPatches(now);
  }

  function isNear(landmark) {
    return Math.hypot(position.x - landmark.x, position.y - landmark.y) <= landmark.radius;
  }

  function checkContacts(now) {
    if (cargo && isNear(HOME)) {
      const { source, value } = cargo;
      cargo = null;
      total += value;
      score.textContent = String(total);
      if (boostPatch) boostPatch.boostUntil = 0;
      boostPatch = patches.find((patch) => patch !== source);
      boostPatch.boostUntil = now + BOOST_MS;
      bankFlashUntil = now + 480;
      homeRing.classList.add('is-banking');
      renderCargo();
      renderPatches(now);
      announce(`Banked +${value}. ${total} total. ${boostPatch.name} is doubled for 6 seconds.`);
      return true;
    }
    if (cargo) return false;

    const source = patches.find((patch) => patch.refillAt === 0 && isNear(patch));
    if (!source) return false;
    const value = source === boostPatch ? 2 : 1;
    cargo = { source, value };
    source.refillAt = now + REFILL_MS;
    renderCargo();
    renderPatches(now);
    announce(`Picked up a ${value === 2 ? 'double-value' : '1-point'} spark. Bring it to the home lantern.`);
    return true;
  }

  function refreshPlayer() {
    player.setAttribute('transform', `translate(${position.x.toFixed(2)} ${position.y.toFixed(2)})`);
  }

  const clamp = (value, lower, upper) => Math.max(lower, Math.min(upper, value));
  function step(x, y, distance) {
    position.x = clamp(position.x + x * distance, 18, WIDTH - 18);
    position.y = clamp(position.y + y * distance, 24, HEIGHT - 16);
    refreshPlayer();
  }

  function activeDirections() {
    const active = new Set(Array.from(heldKeys, (key) => keys.get(key)));
    for (const button of heldPads.values()) active.add(button.dataset.direction);
    return active;
  }

  function renderPad() {
    const active = activeDirections();
    for (const button of pad) button.dataset.active = String(active.has(button.dataset.direction));
  }

  function syncArrival(id) {
    if (id === 'home' && !cargo) announce('At the home lantern. Visit a patch to pick up a spark.');
    else if (id !== 'home' && cargo) announce(`At ${landmarks[id].name.toLowerCase()}. Carrying a ${cargo.value === 2 ? 'double-value' : '1-point'} spark; head to the home lantern.`);
    else if (id !== 'home') announce('This patch is refilling. Wait a moment or visit the other patch.');
  }

  function tick(now) {
    frame = null;
    // Bound travel per frame so recovering a backgrounded tab never jumps the board.
    const dt = clamp((now - previousTime) / 1000, 0, .05);
    updateTimers(now);
    const active = activeDirections();
    let arrival = null;
    if (active.size) {
      let x = 0;
      let y = 0;
      for (const direction of active) {
        const motion = directions.get(direction);
        x += motion.x;
        y += motion.y;
      }
      const length = Math.hypot(x, y);
      if (length) step(x / length, y / length, SPEED * dt);
    } else if (target) {
      const x = target.x - position.x;
      const y = target.y - position.y;
      const length = Math.hypot(x, y);
      const travel = SPEED * dt;
      if (length <= travel) {
        if (length) step(x / length, y / length, length);
        arrival = target.landmark;
        target = null;
      } else {
        step(x / length, y / length, travel);
      }
    }
    const interacted = checkContacts(now);
    if (arrival && !interacted) {
      // If contact occurred just before reaching the exact point, keep its more useful message.
      if (!arrival.contact) syncArrival(arrival.id);
    } else if (interacted && target?.landmark) {
      if (isNear(landmarks[target.landmark.id])) target.landmark.contact = true;
    }
    if (active.size || target || boostPatch || bankFlashUntil || patches.some((patch) => patch.refillAt)) {
      previousTime = now;
      frame = requestAnimationFrame(tick);
    }
  }

  function wake() {
    if (frame === null) {
      previousTime = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function releaseDrag() {
    if (dragId === null) return;
    const id = dragId;
    dragId = null;
    delete field.dataset.steering;
    if (field.hasPointerCapture(id)) field.releasePointerCapture(id);
  }

  function stopMotion() {
    heldKeys.clear();
    const pointers = [...heldPads];
    heldPads.clear();
    for (const [id, button] of pointers) {
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
    }
    releaseDrag();
    target = null;
    renderPad();
  }

  function setTarget(x, y, id) {
    target = {
      x: clamp(x, 18, WIDTH - 18), y: clamp(y, 24, HEIGHT - 16),
      landmark: id ? { id, contact: false } : null
    };
    wake();
  }

  function aimPointer(event) {
    const rect = scene.getBoundingClientRect();
    if (rect.width && rect.height) {
      setTarget((event.clientX - rect.left) * WIDTH / rect.width, (event.clientY - rect.top) * HEIGHT / rect.height);
    }
  }

  field.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || dragId !== null || heldPads.size) return;
    event.preventDefault();
    stopMotion();
    field.focus({ preventScroll: true });
    dragId = event.pointerId;
    field.setPointerCapture(dragId);
    field.dataset.steering = 'true';
    aimPointer(event);
  });
  field.addEventListener('pointermove', (event) => {
    if (event.pointerId === dragId) aimPointer(event);
  });
  field.addEventListener('pointerup', (event) => {
    if (event.pointerId !== dragId) return;
    aimPointer(event);
    releaseDrag();
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    field.addEventListener(type, (event) => {
      if (event.pointerId !== dragId) return;
      releaseDrag();
      target = null;
    });
  }

  function nudge(direction, distance) {
    const now = performance.now();
    const { x, y } = directions.get(direction);
    updateTimers(now);
    step(x, y, distance);
    checkContacts(now);
    wake();
  }

  const keyboardTarget = (element) => element === field || element === document.body || element === document.documentElement || pad.includes(element);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      stopMotion();
      return;
    }
    if (!keyboardTarget(event.target) || event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    const direction = keys.get(key);
    if (!direction) return;
    event.preventDefault();
    if (heldKeys.has(key)) return;
    releaseDrag();
    target = null;
    const wasMoving = activeDirections().size;
    heldKeys.add(key);
    renderPad();
    if (!wasMoving) nudge(direction, 7);
    else wake();
  });
  document.addEventListener('keyup', (event) => {
    if (heldKeys.delete(event.key.toLowerCase())) renderPad();
  });
  document.addEventListener('focusin', (event) => {
    if (!keyboardTarget(event.target)) {
      heldKeys.clear();
      renderPad();
    }
  });

  for (const button of pad) {
    const direction = button.dataset.direction;
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      target = null;
      releaseDrag();
      const wasMoving = activeDirections().size;
      heldPads.set(event.pointerId, button);
      button.setPointerCapture(event.pointerId);
      renderPad();
      if (!wasMoving) nudge(direction, 15);
      else wake();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(type, (event) => {
        if (heldPads.delete(event.pointerId)) renderPad();
      });
    }
    button.addEventListener('click', (event) => {
      if (event.detail !== 0) return; // Pointer down already handled the move.
      stopMotion();
      nudge(direction, 24);
    });
  }

  for (const button of document.querySelectorAll('[data-landmark]')) {
    button.addEventListener('click', () => {
      stopMotion();
      const id = button.dataset.landmark;
      const landmark = landmarks[id];
      setTarget(landmark.x, landmark.y, id);
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopMotion();
    else wake();
  });
  window.addEventListener('blur', stopMotion);

  byId('restart').addEventListener('click', () => {
    stopMotion();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    cargo = null;
    total = 0;
    boostPatch = null;
    bankFlashUntil = 0;
    for (const patch of patches) {
      patch.refillAt = 0;
      patch.boostUntil = 0;
    }
    Object.assign(position, START);
    homeRing.classList.remove('is-banking');
    score.textContent = '0';
    refreshPlayer();
    renderCargo();
    renderPatches(performance.now());
    field.focus();
    announce('Run restarted. Pick a patch to collect your first spark.');
  });

  renderCargo();
  renderPatches(performance.now());
})();
