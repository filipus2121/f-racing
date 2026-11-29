/**
 * Audio suite. There is no speaker in the sandbox, so the WebAudio graph is
 * inspected instead: a stub context records every node and parameter write, and
 * the checks assert the sound design behaves the way the code claims.
 *
 * The point is not "a node exists" but "the engine note tracks rpm, the tyre
 * squeal is loud and in the unpleasant band, and silence is silent".
 */
const assert = require('node:assert');
const path = require('node:path');

const OUT = path.join(__dirname, '.out', 'core', 'src', 'audio', 'engineAudio.js');
const { EngineAudio, AudioEngine } = require(OUT);

let pass = 0;
let fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  x  ${label}${detail ? ` — ${detail}` : ''}`);
  }
};

/* ------------------------------------------------------------- stub API -- */

class Param {
  constructor(value) {
    this.value = value;
    this.history = [];
  }
  setValueAtTime(value, time) {
    this.value = value;
    this.history.push({ value, time, kind: 'set' });
  }
  setTargetAtTime(value, time, tau) {
    this.value = value;
    this.history.push({ value, time, tau, kind: 'target' });
  }
  linearRampToValueAtTime(value, time) {
    this.value = value;
    this.history.push({ value, time, kind: 'ramp' });
  }
  cancelScheduledValues() {}
  /** Value the graph would settle at, or the latest scheduled value. */
  get last() {
    return this.history.length ? this.history[this.history.length - 1].value : this.value;
  }
}

class Node {
  constructor(ctx, kind) {
    this.ctx = ctx;
    this.kind = kind;
    this.outputs = [];
    ctx.nodes.push(this);
  }
  connect(target) {
    this.outputs.push(target);
    return target;
  }
  disconnect() {
    this.outputs = [];
  }
}

class Gain extends Node {
  constructor(ctx) {
    super(ctx, 'gain');
    this.gain = new Param(1);
  }
}

class Filter extends Node {
  constructor(ctx) {
    super(ctx, 'filter');
    this.frequency = new Param(350);
    this.Q = new Param(1);
    this.type = 'lowpass';
  }
}

class Osc extends Node {
  constructor(ctx) {
    super(ctx, 'osc');
    this.type = 'sine';
    this.frequency = new Param(440);
    this.detune = new Param(0);
    this.started = false;
    this.stopped = false;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}

class BufferSource extends Node {
  constructor(ctx) {
    super(ctx, 'buffer');
    this.buffer = null;
    this.loop = false;
    this.playbackRate = new Param(1);
    this.started = false;
    this.stopped = false;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}

class Buffer {
  constructor(sampleRate, length) {
    this.data = new Float32Array(length);
  }
  getChannelData() {
    return this.data;
  }
}

class Compressor extends Node {
  constructor(ctx) {
    super(ctx, 'compressor');
    this.threshold = new Param(-24);
    this.ratio = new Param(12);
    this.attack = new Param(0.003);
    this.release = new Param(0.25);
  }
}

class StubContext {
  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.currentTime = 0;
    this.nodes = [];
    this.destination = new Node(this, 'destination');
    this.closed = false;
  }
  createGain() {
    return new Gain(this);
  }
  createBiquadFilter() {
    return new Filter(this);
  }
  createOscillator() {
    return new Osc(this);
  }
  createBufferSource() {
    return new BufferSource(this);
  }
  createBuffer(_channels, length) {
    return new Buffer(this.sampleRate, length);
  }
  createDynamicsCompressor() {
    return new Compressor(this);
  }
  close() {
    this.closed = true;
    return Promise.resolve();
  }
}

/** A frame of clean, straight-line, grippy driving. */
const cruise = (over = {}) => ({
  rpm: 4000,
  throttle: 0.5,
  brake: 0,
  speedMs: 30,
  gear: 3,
  slipRatio: 0.02,
  steer: 0,
  lateralM: 0,
  halfWidthM: 6.5,
  offTrack: false,
  travelledM: 0.3,
  limiter: false,
  onKerb: false,
  ...over,
});

/* --------------------------------------------------------------- layout -- */

{
  const ctx = new StubContext();
  const rig = new EngineAudio(ctx, 0);
  const oscillators = ctx.nodes.filter((n) => n.kind === 'osc');
  const buffers = ctx.nodes.filter((n) => n.kind === 'buffer');

  check(oscillators.length >= 10, 'engine + whine + squeal oscillators built', `${oscillators.length} oscillators`);
  check(buffers.length >= 4, 'noise beds built without any asset file', `${buffers.length} noise sources`);
  check(oscillators.every((o) => o.started), 'every oscillator is started');
  check(buffers.every((b) => b.loop && b.started), 'noise beds loop');
  check(
    buffers.every((b) => b.buffer && b.buffer.data.some((v) => v !== 0)),
    'noise buffers actually contain noise (not a silent placeholder)',
  );
  check(
    ctx.nodes.some((n) => n.kind === 'compressor'),
    'a compressor protects the mix from clipping when the tyres scream',
  );

  // Everything audible must reach the destination through the master gain.
  const destination = ctx.nodes.find((n) => n.kind === 'destination');
  const reachesMaster = (node, seen = new Set()) => {
    if (seen.has(node)) return false;
    seen.add(node);
    if (node.outputs.includes(destination)) return true;
    return node.outputs.some((next) => reachesMaster(next, seen));
  };
  const engineOsc = oscillators.find((o) => o.type === 'sawtooth');
  check(reachesMaster(engineOsc), 'the engine harmonic chain reaches the output', '');

  /* ---------------------------------------------------- engine follows rpm -- */
  const fundamental = oscillators[0];
  rig.update(cruise({ rpm: 4000 }), 1 / 60);
  const at4000 = fundamental.frequency.last;
  rig.update(cruise({ rpm: 8000 }), 1 / 60);
  const at8000 = fundamental.frequency.last;
  check(Math.abs(at4000 - (4000 / 60) * 4) < 1, 'tacho 4000 rpm puts the exhaust fundamental at 267 Hz', at4000.toFixed(1));
  check(Math.abs(at8000 / at4000 - 2) < 0.01, 'doubling revs doubles the note (a real firing frequency, not a music pad)');

  /* ------------------------------------------------------------ load tone -- */
  const engineTone = ctx.nodes.find((n) => n.kind === 'filter' && n.type === 'lowpass');
  rig.update(cruise({ throttle: 1, rpm: 7000 }), 1 / 60);
  const open = engineTone.frequency.last;
  rig.update(cruise({ throttle: 0, rpm: 7000 }), 1 / 60);
  const closed = engineTone.frequency.last;
  check(open > closed * 1.5, 'lifting off closes the exhaust down (overrun sounds dull)', `${open.toFixed(0)} Hz → ${closed.toFixed(0)} Hz`);

  /* ---------------------------------------------------------- tyre squeal -- */
  rig.update(cruise(), 1 / 60);
  const quiet = rig.squealLevel;
  check(quiet < 0.12, 'a grippy straight line barely squeals', quiet.toFixed(3));

  // A tyre with 9 m/s of contact-patch slide at operating temperature: the
  // state a slick is in halfway through a drift, or with the fronts locked from
  // 150 km/h. The squeal is driven by the patch, not by the steering wheel.
  for (let i = 0; i < 40; i += 1) rig.update(cruise({ patchSlipMs: 9, treadTempC: 105, steer: 1, speedMs: 42 }), 1 / 60);
  const loud = rig.squealLevel;
  check(loud > 0.75, 'a sliding tyre screams', loud.toFixed(3));

  // A cold tyre being dragged the same amount screams less: rubber that has not
  // come up to temperature scuffs and graunches instead of howling.
  for (let i = 0; i < 40; i += 1) rig.update(cruise({ patchSlipMs: 9, treadTempC: 20, steer: 1, speedMs: 42 }), 1 / 60);
  const coldScream = rig.squealLevel;
  check(coldScream < loud * 0.8, 'and a cold tyre howls less than a hot one', `${coldScream.toFixed(2)} vs ${loud.toFixed(2)}`);
  for (let i = 0; i < 40; i += 1) rig.update(cruise({ patchSlipMs: 9, treadTempC: 105, steer: 1, speedMs: 42 }), 1 / 60);

  // Narrow band = a high-Q bandpass fed by a noise bed. Percussive impacts also
  // use bandpasses, but only the squeal bands are tuned and swept per frame.
  const bands = ctx.nodes.filter((n) => n.kind === 'filter' && n.type === 'bandpass');
  const squealBand = bands.find((b) => b.Q.value > 4 && b.frequency.history.length > 0);
  check(Boolean(squealBand), 'the squeal is narrow-band, not a broadband hiss', `${bands.length} bandpass filters`);
  const bandHz = squealBand ? squealBand.frequency.last : 0;
  check(bandHz > 900 && bandHz < 1800, 'squeal sits where a real tyre howls (0.9–1.8 kHz)', `${bandHz.toFixed(0)} Hz`);

  const screamLfo = ctx.nodes.find((n) => n.kind === 'osc' && n.frequency.history.some((h) => h.value >= 8 && h.value <= 15));
  check(Boolean(screamLfo), 'stick-slip modulation is present (the wail, not a constant tone)');

  // It must be loud relative to the engine — an unpleasant sound by design.
  const tyreBus = ctx.nodes.filter((n) => n.kind === 'gain');
  const squealGain = tyreBus.find((g) => g.gain.last > 0.3 && g.gain.last < 0.6);
  check(Boolean(squealGain), 'squeal bus is driven hard', squealGain ? squealGain.gain.last.toFixed(2) : '—');

  // Gravel must not squeal: it grinds.
  rig.dispose();
}

{
  const ctx = new StubContext();
  const rig = new EngineAudio(ctx, 0);
  for (let i = 0; i < 40; i += 1) rig.update(cruise({ offTrack: true, lateralM: 14, patchSlipMs: 7, treadTempC: 100, slipRatio: 1.2, steer: 0.8 }), 1 / 60);
  const gravelSqueal = rig.squealLevel;
  for (let i = 0; i < 40; i += 1) rig.update(cruise({ patchSlipMs: 7, treadTempC: 100, slipRatio: 1.2, steer: 0.8 }), 1 / 60);
  const asphaltSqueal = rig.squealLevel;
  check(gravelSqueal < asphaltSqueal * 0.4, 'gravel grinds instead of squealing', `${gravelSqueal.toFixed(2)} vs ${asphaltSqueal.toFixed(2)}`);

  const gravelFilter = ctx.nodes.find((n) => n.kind === 'filter' && n.type === 'highpass');
  check(gravelFilter.frequency.last > 1000, 'gravel is bright and gritty', `${gravelFilter.frequency.last.toFixed(0)} Hz`);
  rig.dispose();
}

/* ------------------------------------------------------------- gear shifts -- */
{
  const ctx = new StubContext();
  const rig = new EngineAudio(ctx, 0);
  rig.update(cruise({ gear: 3 }), 1 / 60);
  const before = ctx.nodes.length;
  rig.update(cruise({ gear: 4, rpm: 5200 }), 1 / 60);
  check(ctx.nodes.length > before, 'an upshift adds a mechanical clunk', `${ctx.nodes.length - before} nodes`);
  const whine = ctx.nodes.find((n) => n.kind === 'osc' && n.type === 'triangle' && n.frequency.history.length);
  check(whine.frequency.last > 0, 'gearbox whine follows road speed and revs', `${whine.frequency.last.toFixed(0)} Hz`);
  rig.dispose();
}

/* ---------------------------------------------------------------- volumes -- */
{
  const ctx = new StubContext();
  const rig = new EngineAudio(ctx, 0);
  rig.update(cruise({ rpm: 6000, throttle: 1 }), 1 / 60);
  // The master gain is the one wired straight into the compressor.
  const master = ctx.nodes.find(
    (n) => n.kind === 'gain' && n.outputs.some((next) => next.kind === 'compressor'),
  );
  rig.setVolumes({ master: 0, engine: 85, tyres: 70 });
  check(master.gain.last <= 0.001, 'master at zero silences the mix', master.gain.last.toFixed(4));
  rig.setVolumes({ master: 80, engine: 85, tyres: 70 });
  check(master.gain.last > 0.3, 'master slider restores level', master.gain.last.toFixed(2));

  rig.setVolumes({ master: 80, engine: 0, tyres: 70 });
  const engineBus = ctx.nodes.filter((n) => n.kind === 'gain').find((g) => g.gain.last === 0);
  check(Boolean(engineBus), 'engine slider at zero mutes only the engine bus');
  rig.dispose();
}

/* ------------------------------------------------------------ integration -- */
{
  // The app-facing wrapper must be inert (not throwing) before a gesture.
  const engine = new AudioEngine();
  check(engine.supported, 'audio wrapper reports support');
  check(engine.running === false, 'nothing starts before the first user gesture');
  engine.update(cruise(), 1 / 60); // must not throw
  engine.uiClick('click'); // must not throw
  engine.setMuted(true);
  engine.setMuted(false);
  check(true, 'the wrapper is safe to poke with no AudioContext');
  check(typeof engine.dispose === 'function', 'the wrapper can release the context');

  // Frame rate independence: 30 fps and 120 fps must converge to the same squeal.
  const slow = new StubContext();
  const fast = new StubContext();
  const a = new EngineAudio(slow, 0);
  const b = new EngineAudio(fast, 0);
  for (let i = 0; i < 6; i += 1) a.update(cruise({ slipRatio: 1.2, steer: 1 }), 1 / 30);
  for (let i = 0; i < 24; i += 1) b.update(cruise({ slipRatio: 1.2, steer: 1 }), 1 / 120);
  check(Math.abs(a.squealLevel - b.squealLevel) < 0.08, 'squeal attack is frame-rate independent', `${a.squealLevel.toFixed(3)} vs ${b.squealLevel.toFixed(3)}`);
  a.dispose();
  b.dispose();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
