// Iron Meridian — procedural Web Audio, with no work at import time.
const LEVEL = 0.78;
const FLOOR = 0.0001;
const CUES = new Set(["fire", "impact", "ready", "ko", "win", "loss"]);

function unit(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function smooth(param, value, at, timeConstant) {
  param.cancelScheduledValues(at);
  param.setTargetAtTime(value, at, timeConstant);
}

/**
 * Call unlock() directly from a trusted click, touchend or keydown handler. It
 * resolves to true when ready, or false if unavailable/interrupted. Another
 * gesture can retry after a browser interruption. No cues are queued.
 *
 * cue(name, strength = 1): 0 is silent, 1 is full strength (e.g. local fire);
 * pass ~0.2–0.55 for remote fire. Quieter fire/impacts are also darker.
 * motor(throttle): normalized magnitude [0, 1], with 0 meaning stopped.
 * setMuted(bool) works before unlock; it never creates or resumes audio.
 * dispose() is permanent; create a new instance if mounting the game again.
 */
export function createAudio() {
  let context;
  let output;
  let mix;
  let noise;
  let bedStarted = false;
  let available = true;
  let disposed = false;
  let muted = false;
  let throttle = 0;
  let appliedThrottle = 0;
  let motorPitch;
  let motorLevel;
  const permanent = [];
  const bedSources = [];
  const voices = new Set();
  const lastCue = new Map();

  function track(nodes, node) {
    nodes.push(node);
    return node;
  }

  function filter(nodes, type, frequency, q = 0.707) {
    const node = track(nodes, context.createBiquadFilter());
    node.type = type;
    node.frequency.value = Math.min(frequency, context.sampleRate * 0.45);
    node.Q.value = q;
    return node;
  }

  function initialize() {
    output = track(permanent, context.createGain());
    output.gain.value = muted ? 0 : LEVEL;
    const compressor = track(permanent, context.createDynamicsCompressor());
    compressor.threshold.value = -15;
    compressor.knee.value = 12;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.14;
    compressor.connect(output);
    output.connect(context.destination);

    // One shared mono buffer, ~0.6 MB at 48 kHz. White noise wraps without a
    // discernible seam; the filters and slow gusts give it its character.
    const frames = Math.ceil(context.sampleRate * 3);
    noise = context.createBuffer(1, frames, context.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < frames; i++) samples[i] = Math.random() * 2 - 1;
    return compressor;
  }

  function applyMotor(at) {
    const speed = muted ? 0 : throttle;
    if (speed === appliedThrottle ||
        (speed > 0 && appliedThrottle > 0 && Math.abs(speed - appliedThrottle) < 0.015)) return;
    appliedThrottle = speed;
    smooth(motorPitch, 35 + 41 * speed, at, 0.075);
    smooth(motorLevel, 0.022 * speed ** 0.75, at, 0.055);
  }

  function startBed() {
    const at = context.currentTime;
    const wind = track(permanent, context.createBufferSource());
    wind.buffer = noise;
    wind.loop = true;
    const windHigh = filter(permanent, "highpass", 115);
    const windLow = filter(permanent, "lowpass", 700);
    const windLevel = track(permanent, context.createGain());
    windLevel.gain.value = 0.074;
    wind.connect(windHigh);
    windHigh.connect(windLow);
    windLow.connect(windLevel);
    windLevel.connect(mix);

    const gust = track(permanent, context.createOscillator());
    gust.frequency.value = 0.17;
    const gustDepth = track(permanent, context.createGain());
    gustDepth.gain.value = 0.031;
    gust.connect(gustDepth);
    gustDepth.connect(windLevel.gain);

    const engine = track(permanent, context.createOscillator());
    engine.type = "triangle";
    engine.frequency.value = 35;
    motorPitch = engine.frequency;
    const engineLow = filter(permanent, "lowpass", 235);
    const engineGain = track(permanent, context.createGain());
    motorLevel = engineGain.gain;
    motorLevel.value = 0;
    engine.connect(engineLow);
    engineLow.connect(engineGain);
    engineGain.connect(mix);

    for (const source of [wind, gust, engine]) {
      source.start(at);
      bedSources.push(source);
    }
    bedStarted = true;
    applyMotor(at);
  }

  function running() {
    return !disposed && bedStarted && context?.state === "running";
  }

  async function unlock() {
    if (disposed || !available) return false;
    // Also guard against accidental calls during boot in browsers where
    // autoplay is allowed. Older browsers rely on the caller and resume().
    if (!bedStarted && globalThis.navigator?.userActivation?.hasBeenActive === false) return false;
    if (!context) {
      const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (typeof Audio !== "function") return false;
      try {
        context = new Audio();
        mix = initialize();
      } catch {
        available = false;
        release();
        return false;
      }
    }
    const current = context;
    try {
      // Invoke resume synchronously in the originating gesture, not after a
      // timer or another promise. Do not rely on a previous resume request.
      if (current.state !== "running") await current.resume();
    } catch {
      return false;
    }
    if (disposed || context !== current || current.state !== "running") return false;
    try {
      if (!bedStarted) startBed();
      return true;
    } catch {
      available = false;
      release();
      return false;
    }
  }

  function makeVoice(volume) {
    const voice = { nodes: [], layers: new Map(), bus: null };
    voice.bus = track(voice.nodes, context.createGain());
    voice.bus.gain.value = volume;
    voice.bus.connect(mix);
    voices.add(voice);
    return voice;
  }

  function removeVoice(voice, stop = false) {
    for (const source of voice.layers.keys()) {
      source.onended = null;
      if (stop) stopSource(source);
    }
    voice.layers.clear();
    for (const node of voice.nodes) node.disconnect();
    voices.delete(voice);
  }

  function stopSource(source, at) {
    try { source.stop(at); } catch { /* already stopped or context closed */ }
  }

  function layer(voice, source, input, at, duration, level, attack) {
    const end = at + duration;
    const envelope = track(voice.nodes, context.createGain());
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(level, at + attack);
    envelope.gain.exponentialRampToValueAtTime(FLOOR, end - 0.006);
    envelope.gain.linearRampToValueAtTime(0, end);
    input.connect(envelope);
    envelope.connect(voice.bus);
    voice.layers.set(source, end);
    source.onended = () => {
      source.onended = null;
      voice.layers.delete(source);
      if (!voice.layers.size) removeVoice(voice);
    };
    if (source.buffer) source.start(at, Math.random() * (noise.duration - duration));
    else source.start(at);
    source.stop(end);
  }

  function grit(voice, at, duration, level, type, hz, q = 0.707, attack = 0.003) {
    const source = track(voice.nodes, context.createBufferSource());
    source.buffer = noise;
    const shaping = filter(voice.nodes, type, hz, q);
    source.connect(shaping);
    layer(voice, source, shaping, at, duration, level, attack);
  }

  function tone(voice, at, duration, level, type, from, to = from, attack = 0.005) {
    const source = track(voice.nodes, context.createOscillator());
    source.type = type;
    source.frequency.setValueAtTime(from, at);
    if (from !== to) source.frequency.exponentialRampToValueAtTime(to, at + duration * 0.75);
    layer(voice, source, source, at, duration, level, attack);
  }

  function render(voice, name, at, strength) {
    switch (name) {
      case "fire":
        // Breech crack, pressure drop, then a short dark report. Distance
        // removes upper frequencies in addition to reducing the gain.
        grit(voice, at, 0.105, 0.85, "lowpass", 650 + 5450 * strength ** 2, 0.83, 0.002);
        tone(voice, at + 0.003, 0.24, 0.47, "sine", 115, 43);
        grit(voice, at + 0.018, 0.43, 0.44, "bandpass", 205 + 250 * strength, 0.63, 0.018);
        break;
      case "impact":
        grit(voice, at, 0.15, 0.62, "bandpass", 480 + 1740 * strength, 0.91, 0.002);
        tone(voice, at, 0.17, 0.28, "triangle", 132, 60);
        grit(voice, at + 0.015, 0.255, 0.33, "bandpass", 960 + 2350 * strength, 0.62, 0.01);
        break;
      case "ready":
        tone(voice, at, 0.12, 0.12, "triangle", 420);
        tone(voice, at + 0.079, 0.19, 0.15, "sine", 630);
        break;
      case "ko":
        grit(voice, at, 0.28, 0.39, "bandpass", 740, 1.1);
        tone(voice, at, 0.33, 0.23, "triangle", 223, 48, 0.009);
        tone(voice, at + 0.052, 0.26, 0.12, "sine", 118, 52);
        break;
      case "win":
        tone(voice, at, 0.23, 0.15, "triangle", 294);
        tone(voice, at + 0.104, 0.25, 0.13, "sine", 370);
        tone(voice, at + 0.213, 0.46, 0.15, "triangle", 440, 440, 0.012);
        tone(voice, at + 0.213, 0.4, 0.075, "sine", 587);
        break;
      case "loss":
        tone(voice, at, 0.28, 0.18, "triangle", 311);
        tone(voice, at + 0.135, 0.46, 0.16, "triangle", 233, 233, 0.018);
        tone(voice, at + 0.15, 0.41, 0.092, "sine", 116.5);
        break;
    }
  }

  function cue(name, strength = 1) {
    strength = unit(strength);
    if (muted || !running() || !CUES.has(name) || strength === 0) return;
    const at = context.currentTime;
    const distant = name === "fire" && strength < 0.65;
    const result = name === "win" || name === "loss";
    const key = distant ? "remote" : result ? "result" : name;
    // Leave room for local shots, HUD cues and round results in busy fights.
    // The hard ceiling is ten voices, each with at most four sources.
    const limit = name === "impact" ? 4 : distant ? 5 : name === "fire" ? 7 : result ? 10 : 9;
    const gap = name === "impact" || distant ? 0.045 : name === "fire" ? 0.062 : result ? 0.3 : 0.15;
    if (voices.size >= limit || at - (lastCue.get(key) ?? -Infinity) < gap) return;

    let voice;
    try {
      voice = makeVoice(strength ** 1.17);
      render(voice, name, at, strength);
      lastCue.set(key, at);
    } catch {
      if (voice) removeVoice(voice, true);
    }
  }

  function setMuted(value) {
    const next = Boolean(value);
    if (disposed || next === muted) return;
    muted = next;
    if (!output) return;
    const at = context.currentTime;
    if (context.state === "running") {
      smooth(output.gain, muted ? 0 : LEVEL, at, 0.006);
      if (muted) output.gain.setValueAtTime(0, at + 0.065);
    } else {
      output.gain.cancelScheduledValues(at);
      output.gain.setValueAtTime(muted ? 0 : LEVEL, at);
    }
    if (muted) {
      for (const voice of voices) {
        smooth(voice.bus.gain, 0, at, 0.004);
        voice.bus.gain.setValueAtTime(0, at + 0.022);
        for (const [source, end] of voice.layers) {
          if (end > at + 0.022) {
            stopSource(source, at + 0.022);
            voice.layers.set(source, at + 0.022);
          }
        }
      }
      lastCue.clear();
    }
    if (bedStarted) applyMotor(at);
  }

  function motor(value) {
    if (disposed) return;
    const speed = unit(value);
    throttle = speed < 0.02 ? 0 : speed;
    if (!muted && bedStarted) applyMotor(context.currentTime);
  }

  function release() {
    for (const voice of voices) removeVoice(voice, true);
    for (const source of bedSources) stopSource(source);
    for (const node of permanent) node.disconnect();
    permanent.length = bedSources.length = 0;
    lastCue.clear();
    const current = context;
    context = output = mix = noise = motorPitch = motorLevel = undefined;
    bedStarted = false;
    if (current && current.state !== "closed") {
      try { current.close().catch(() => {}); } catch { /* unavailable */ }
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    release();
  }

  return { unlock, setMuted, cue, motor, dispose };
}
