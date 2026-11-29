/**
 * Race car audio, synthesised — no sample files.
 *
 * The whole rig is built from oscillators and cached noise buffers, because a
 * browser sim should not depend on a 40 MB asset download before the first
 * corner. Everything is driven by the same telemetry the dashboard shows:
 * engine speed, throttle, gear, road speed, slip ratio, steering and surface.
 *
 * What is modelled, and why it sounds the way it does:
 *
 *  - engine      a firing-order harmonic stack. A 4-stroke V8 fires four times
 *                per crank revolution, so the exhaust fundamental sits at
 *                rpm/60 * 4 (flat-plane V8) — one octave up for a V6-style
 *                turbo unit — with uneven harmonic amplitudes for the growl,
 *                plus a slight sawtooth character from the pulse train.
 *  - load        throttle opens a low-pass and pushes level: on the overrun the
 *                engine goes dull and quiet instead of disappearing.
 *  - rev limit   a fast amplitude chop while the limiter cuts fuel.
 *  - geabox      a short mechanical clunk on every shift, plus a patch of
 *                straight-cut whine that follows road speed in each gear.
 *  - tyres       a *really* unpleasant squeal: narrow-band noise around
 *                0.9–1.6 kHz with a slight downward glide as the slide
 *                develops, amplitude-modulated by the stick-slip cycle that
 *                makes a real tyre scream (8–14 Hz). Two close tones beat
 *                against each other so it wails instead of hissing. This is
 *                the sound everybody hates, so it is not softened.
 *  - surface     gravel is broadband sandpaper crackle, kerbs / flat-spots
 *                rumble in time with distance travelled, grass is a dull swish.
 *  - wind        noise rising with the square of speed.
 *  - pit lane    a sharp speed-limiter beep when the limiter is engaged.
 *
 * The class never touches the DOM at import time, so Node tests can inspect the
 * graph with a stub AudioContext.
 */

/** Smallest subset of WebAudio the rig uses; keeps the Node stub simple. */
export interface AudioLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: unknown;
  createGain(): GainNodeLike;
  createBiquadFilter(): FilterNodeLike;
  createOscillator(): OscillatorLike;
  createBufferSource(): BufferSourceLike;
  createBuffer(channels: number, length: number, sampleRate: number): BufferLike;
  createDynamicsCompressor(): CompressorLike;
}

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, time: number): void;
  setTargetAtTime(value: number, time: number, timeConstant: number): void;
  linearRampToValueAtTime(value: number, time: number): void;
  cancelScheduledValues(time: number): void;
}

export interface NodeLike {
  connect(target: unknown): unknown;
  disconnect(): void;
}

export interface GainNodeLike extends NodeLike {
  readonly gain: AudioParamLike;
}

export interface FilterNodeLike extends NodeLike {
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
  type: string;
}

export interface OscillatorLike extends NodeLike {
  type: string;
  readonly frequency: AudioParamLike;
  readonly detune: AudioParamLike;
  start(time: number): void;
  stop(time?: number): void;
}

export interface BufferSourceLike extends NodeLike {
  buffer: unknown;
  loop: boolean;
  readonly playbackRate: AudioParamLike;
  start(time: number): void;
  stop(time?: number): void;
}

export interface BufferLike {
  getChannelData(channel: number): Float32Array;
}

export interface CompressorLike extends NodeLike {
  readonly threshold: AudioParamLike;
  readonly ratio: AudioParamLike;
  readonly attack: AudioParamLike;
  readonly release: AudioParamLike;
}

/** Per-frame driving state the mixer needs. */
export interface DrivingAudioState {
  rpm: number;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  speedMs: number;
  gear: number;
  /**
   * Average driven-wheel slip ratio, positive under power, negative locked.
   * Superseded by `patchSlip` for the squeal, but kept: the transmission whine
   * and the diff clunk still read it.
   */
  slipRatio: number;
  /**
   * Contact-patch sliding speed, m/s — how fast the rubber is being dragged
   * across the road. This is what makes a tyre squeal, not the slip ratio:
   * a car sideways at 80 km/h has almost no slip *ratio* on the front wheels
   * and a patch travelling several metres a second.
   */
  patchSlipMs?: number;
  /** Tread surface temperature, °C. A hot tyre squeals higher and louder. */
  treadTempC?: number;
  /** Steering input, -1..1 (left positive). */
  steer: number;
  /** Lateral position on the track, metres. */
  lateralM: number;
  halfWidthM: number;
  offTrack: boolean;
  /** Distance travelled this frame, metres. */
  travelledM: number;
  limiter: boolean;
  onKerb: boolean;
}

export type TyreSurface = 'asphalt' | 'kerb' | 'gravel' | 'grass';

export interface VolumeSettings {
  /** 0..100, as stored in the app settings. */
  master: number;
  engine: number;
  tyres: number;
}

const HARMONICS = [1, 2, 3, 4, 5, 6, 7, 8];
/** Pulse-train amplitudes: a V8 exhaust is bright and slightly ragged. */
const HARMONIC_GAIN = [1, 0.62, 0.74, 0.4, 0.42, 0.2, 0.22, 0.12];
const FIRING_ORDER = 4; // firings per crank revolution

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Deterministic white noise; the rig must sound the same every session. */
function fillNoise(data: Float32Array, seed = 0x1f3a5c7): void {
  let state = seed >>> 0;
  for (let i = 0; i < data.length; i += 1) {
    // xorshift32 — cheap, deterministic, flat enough for noise beds.
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    data[i] = (state / 0xffffffff) * 2 - 1;
  }
}

/** Brown-ish noise: integrated white noise, gives wind and gravel body. */
function fillBrownNoise(data: Float32Array, seed = 0x2c9d4b): void {
  let state = seed >>> 0;
  let last = 0;
  for (let i = 0; i < data.length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    const white = (state / 0xffffffff) * 2 - 1;
    last = (last + 0.03 * white) / 1.03;
    data[i] = last * 3.2;
  }
}

export class EngineAudio {
  private readonly ctx: AudioLike;
  private readonly startedAt: number;

  private readonly master: GainNodeLike;
  private readonly engineBus: GainNodeLike;
  private readonly tyreBus: GainNodeLike;
  private readonly surfaceBus: GainNodeLike;
  private readonly fxBus: GainNodeLike;

  /** One oscillator per exhaust harmonic, plus a sub and a valve-train buzz. */
  private readonly harmonics: OscillatorLike[] = [];
  private readonly harmonicGains: GainNodeLike[] = [];
  private readonly engineTone: FilterNodeLike;
  private readonly engineGain: GainNodeLike;
  private readonly limiterChop: GainNodeLike;

  private readonly gearWhine: OscillatorLike;
  private readonly gearWhineGain: GainNodeLike;

  private readonly tyreNoise: BufferSourceLike;
  private readonly tyreBand: FilterNodeLike;
  private readonly tyreBand2: FilterNodeLike;
  private readonly tyreGain: GainNodeLike;
  private readonly tyreTone: OscillatorLike;
  private readonly tyreToneGain: GainNodeLike;
  private readonly screamLfo: OscillatorLike;
  private readonly screamLfoGain: GainNodeLike;

  private readonly gravelNoise: BufferSourceLike;
  private readonly gravelFilter: FilterNodeLike;
  private readonly gravelGain: GainNodeLike;

  private readonly rumbleNoise: BufferSourceLike;
  private readonly rumbleGain: GainNodeLike;

  private readonly windNoise: BufferSourceLike;
  private readonly windFilter: FilterNodeLike;
  private readonly windGain: GainNodeLike;

  private lastGear = 1;
  private lastSurface: TyreSurface = 'asphalt';
  private squeal = 0;
  private rumblePhase = 0;
  private limiterUntil = 0;
  private readonly beepGain: GainNodeLike;

  private scrapeSource: BufferSourceLike | null = null;
  private scrapeFilter: FilterNodeLike | null = null;
  private scrapeGain: GainNodeLike | null = null;
  private scrapeUntil = 0;

  constructor(ctx: AudioLike, now = 0) {
    this.ctx = ctx;
    this.startedAt = now;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.ratio.value = 3.5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.18;
    compressor.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    this.master.connect(compressor);

    const bus = (value: number) => {
      const gain = ctx.createGain();
      gain.gain.value = value;
      gain.connect(this.master);
      return gain;
    };
    this.engineBus = bus(1);
    this.tyreBus = bus(1);
    this.surfaceBus = bus(1);
    this.fxBus = bus(1);

    /* ------------------------------------------------------------ engine -- */
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineTone = ctx.createBiquadFilter();
    this.engineTone.type = 'lowpass';
    this.engineTone.frequency.value = 900;
    this.engineTone.Q.value = 0.9;
    this.limiterChop = ctx.createGain();
    this.limiterChop.gain.value = 1;
    this.engineGain.connect(this.engineTone);
    this.engineTone.connect(this.limiterChop);
    this.limiterChop.connect(this.engineBus);

    for (let i = 0; i < HARMONICS.length; i += 1) {
      const gain = ctx.createGain();
      gain.gain.value = HARMONIC_GAIN[i]! * 0.11;
      gain.connect(this.engineGain);
      const osc = ctx.createOscillator();
      // Slightly detuned second stack would be nicer, but one stack plus the
      // sawtooth-ish low-pass keeps the CPU budget for physics.
      osc.type = i < 2 ? 'sawtooth' : 'sine';
      osc.frequency.value = 40 * HARMONICS[i]!;
      osc.start(now);
      osc.connect(gain);
      this.harmonics.push(osc);
      this.harmonicGains.push(gain);
    }

    /* -------------------------------------------------------- gear whine -- */
    this.gearWhine = ctx.createOscillator();
    this.gearWhine.type = 'triangle';
    this.gearWhine.frequency.value = 220;
    this.gearWhineGain = ctx.createGain();
    this.gearWhineGain.gain.value = 0;
    this.gearWhine.connect(this.gearWhineGain);
    this.gearWhineGain.connect(this.engineBus);
    this.gearWhine.start(now);

    /* -------------------------------------------------------------- tyres -- */
    this.tyreNoise = this.noiseSource(0x51a2, true);
    this.tyreBand = ctx.createBiquadFilter();
    this.tyreBand.type = 'bandpass';
    this.tyreBand.frequency.value = 1150;
    this.tyreBand.Q.value = 6.5;
    this.tyreBand2 = ctx.createBiquadFilter();
    this.tyreBand2.type = 'bandpass';
    // A second, mistuned band makes the squeal beat and wail.
    this.tyreBand2.frequency.value = 1460;
    this.tyreBand2.Q.value = 9;
    this.tyreGain = ctx.createGain();
    this.tyreGain.gain.value = 0;
    this.tyreNoise.connect(this.tyreBand);
    this.tyreNoise.connect(this.tyreBand2);
    this.tyreBand.connect(this.tyreGain);
    this.tyreBand2.connect(this.tyreGain);

    this.tyreTone = ctx.createOscillator();
    this.tyreTone.type = 'square';
    this.tyreTone.frequency.value = 1180;
    this.tyreToneGain = ctx.createGain();
    this.tyreToneGain.gain.value = 0;
    this.tyreTone.connect(this.tyreToneGain);
    this.tyreToneGain.connect(this.tyreBus);
    this.tyreTone.start(now);

    // Stick-slip: the tyre grabs, releases and grabs again at ~10 Hz, which is
    // what turns a hiss into the scream people hate.
    this.screamLfo = ctx.createOscillator();
    this.screamLfo.type = 'sine';
    this.screamLfo.frequency.value = 10.5;
    this.screamLfoGain = ctx.createGain();
    this.screamLfoGain.gain.value = 0.45;
    this.screamLfo.connect(this.screamLfoGain);
    this.screamLfoGain.connect(this.tyreGain.gain);
    this.screamLfo.start(now);

    this.tyreGain.connect(this.tyreBus);

    /* ------------------------------------------------------------ surface -- */
    this.gravelNoise = this.noiseSource(0x9c31, true, true);
    this.gravelFilter = ctx.createBiquadFilter();
    this.gravelFilter.type = 'highpass';
    this.gravelFilter.frequency.value = 1400;
    this.gravelFilter.Q.value = 0.6;
    this.gravelGain = ctx.createGain();
    this.gravelGain.gain.value = 0;
    this.gravelNoise.connect(this.gravelFilter);
    this.gravelFilter.connect(this.gravelGain);
    this.gravelGain.connect(this.surfaceBus);

    this.rumbleNoise = this.noiseSource(0x77b3, true, true);
    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = 0;
    this.rumbleNoise.connect(this.rumbleGain);
    this.rumbleGain.connect(this.surfaceBus);

    /* --------------------------------------------------------------- wind -- */
    this.windNoise = this.noiseSource(0x3a11, true, true);
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 700;
    this.windFilter.Q.value = 0.5;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    this.windNoise.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.surfaceBus);

    /* ------------------------------------------------------- pit limiter -- */
    this.beepGain = ctx.createGain();
    this.beepGain.gain.value = 0;
    this.beepGain.connect(this.fxBus);
  }

  /** Cached, looping noise buffer turned into a running source. */
  private noiseSource(seed: number, loop: boolean, brown = false): BufferSourceLike {
    const length = Math.floor(this.ctx.sampleRate * 2);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    if (brown) fillBrownNoise(data, seed);
    else fillNoise(data, seed);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    source.start(this.startedAt);
    return source;
  }

  get context(): AudioLike {
    return this.ctx;
  }

  setVolumes(volumes: VolumeSettings): void {
    const time = this.ctx.currentTime;
    // Settings sliders are 0..100; 80 must stay audible rather than whisper it.
    this.master.gain.setTargetAtTime(clamp(volumes.master / 100, 0, 1) ** 1.4, time, 0.05);
    this.engineBus.gain.setTargetAtTime(clamp(volumes.engine / 100, 0, 1), time, 0.05);
    this.tyreBus.gain.setTargetAtTime(clamp(volumes.tyres / 100, 0, 1), time, 0.05);
  }

  /** True while the limiter beep is ringing; handy for tests and HUD. */
  get squealLevel(): number {
    return this.squeal;
  }

  /**
   * Push one frame of driving state. Should be called at the render rate; the
   * parameters are smoothed internally so a stuttering frame does not click.
   */
  update(state: DrivingAudioState, dt: number): void {
    const time = this.ctx.currentTime;
    this.tickEffects();
    const rpm = clamp(state.rpm, 500, 20000);
    const speed = Math.abs(state.speedMs);
    const throttle = clamp(state.throttle, 0, 1);

    /* engine ------------------------------------------------------------- */
    const base = (rpm / 60) * FIRING_ORDER;
    for (let i = 0; i < HARMONICS.length; i += 1) {
      this.harmonics[i]!.frequency.setTargetAtTime(base * HARMONICS[i]!, time, 0.012);
    }
    const load = 0.55 + 0.45 * throttle;
    const engineLevel = (0.16 + 0.24 * load) * (0.85 + 0.15 * (rpm / 8500));
    this.engineGain.gain.setTargetAtTime(engineLevel, time, 0.04);
    // Open the filter with load and revs: on the overrun it goes dull.
    this.engineTone.frequency.setTargetAtTime(
      380 + 2600 * throttle + 0.35 * (rpm - 900),
      time,
      0.06,
    );

    // Rev limiter: fuel cut at ~14 Hz, a hard chop on the whole engine bus.
    const limiterNow = state.limiter;
    this.limiterChop.gain.setTargetAtTime(
      limiterNow ? 0.45 + 0.55 * Math.abs(Math.sin(time * Math.PI * 14)) : 1,
      time,
      0.008,
    );

    /* gearbox ------------------------------------------------------------ */
    if (state.gear !== this.lastGear) {
      this.lastGear = state.gear;
      this.shiftClunk(time);
    }
    const roadBase = 6 + speed * 3.6 * 0.09;
    // Straight-cut whine gets louder in the low gears and with revs.
    const whineLevel = clamp(speed / 60, 0, 1) * clamp(1.6 - state.gear * 0.18, 0.05, 1) * 0.03;
    this.gearWhine.frequency.setTargetAtTime(roadBase * 30 + base * 0.6, time, 0.02);
    this.gearWhineGain.gain.setTargetAtTime(whineLevel, time, 0.05);

    /* tyres -------------------------------------------------------------- */
    const surface = this.surfaceOf(state);
    const slide = this.slideAmount(state, surface);
    // Squeal builds fast but dies slowly: real tyres keep howling as they recover.
    // Exponential approach, so 30 fps and 144 fps sound identical.
    const attack = 1 - Math.exp(-dt * (slide > this.squeal ? 14 : 4.5));
    this.squeal += (slide - this.squeal) * clamp(attack, 0, 1);
    this.squeal = clamp(this.squeal, 0, 1);

    const squealLevel = this.squeal * (surface === 'grass' ? 0.25 : 1);
    // Unpleasant on purpose: gain is generous and the bands are narrow.
    this.tyreGain.gain.setTargetAtTime(squealLevel * 0.5, time, 0.03);
    this.tyreToneGain.gain.setTargetAtTime(squealLevel * squealLevel * 0.12, time, 0.03);
    // Dropping the band as the slide grows gives the classic dying-siren wail.
    this.tyreBand.frequency.setTargetAtTime(1500 - 420 * this.squeal, time, 0.08);
    this.tyreBand2.frequency.setTargetAtTime(1880 - 520 * this.squeal, time, 0.08);
    this.tyreTone.frequency.setTargetAtTime(1240 - 300 * this.squeal, time, 0.08);
    this.screamLfo.frequency.setTargetAtTime(8.5 + 6 * this.squeal, time, 0.1);
    this.tyreNoise.playbackRate.setTargetAtTime(1 + 0.25 * this.squeal, time, 0.1);

    /* surface noise ------------------------------------------------------ */
    const gravel = surface === 'gravel' ? clamp(speed / 25, 0, 1) : 0;
    this.gravelGain.gain.setTargetAtTime(gravel * 0.22, time, 0.05);
    this.gravelFilter.frequency.setTargetAtTime(surface === 'grass' ? 400 : 1200 + speed * 18, time, 0.08);
    this.gravelNoise.playbackRate.setTargetAtTime(0.8 + clamp(speed / 40, 0, 1) * 0.8, time, 0.1);

    // Kerbs and flat-spots rumble at the distance-travelled frequency.
    const rumbleSurface = surface === 'kerb' ? 1 : surface === 'grass' ? 0.35 : 0;
    this.rumblePhase = (this.rumblePhase + state.travelledM * 9) % 1;
    const rumbleChop = rumbleSurface * (0.35 + 0.65 * Math.abs(Math.sin(this.rumblePhase * Math.PI)));
    this.rumbleGain.gain.setTargetAtTime(rumbleChop * 0.18 * clamp(speed / 18, 0, 1), time, 0.02);

    /* wind --------------------------------------------------------------- */
    const wind = clamp((speed / 90) ** 2, 0, 1);
    this.windGain.gain.setTargetAtTime(wind * 0.18, time, 0.08);
    this.windFilter.frequency.setTargetAtTime(350 + 1400 * wind, time, 0.1);
    this.windNoise.playbackRate.setTargetAtTime(0.9 + 0.4 * wind, time, 0.1);

    if (surface !== this.lastSurface) {
      if (surface === 'gravel' && speed > 4) this.impact(time, 0.5);
      this.lastSurface = surface;
    }

    /* pit limiter -------------------------------------------------------- */
    if (state.limiter && time > this.limiterUntil) {
      this.limiterUntil = time + 0.5;
      this.limiterBeep(time);
    }
  }

  private surfaceOf(state: DrivingAudioState): TyreSurface {
    if (state.offTrack) {
      // Beyond the asphalt there is either gravel or grass; use the distance
      // from the edge so the transition is not a hard step.
      return Math.abs(state.lateralM) > state.halfWidthM + 8 ? 'grass' : 'gravel';
    }
    if (state.onKerb) return 'kerb';
    return 'asphalt';
  }

  /**
   * How hard the tyre is being dragged across the surface (0..1).
   *
   * Driven by the contact patch, not by the steering wheel. The old version
   * added `|steer| · v` as a lateral term, which meant the tyres screamed at
   * full lock even when the car was crawling, and said nothing at all about a
   * car that was sideways with its wheels still turning — the one case where a
   * slick really does howl. `patchSlipMs` comes from the tyre model, where it
   * is the velocity of the rubber over the road; 10 m/s of patch slide is a
   * full-scale scream, and a hot tyre is louder than a cold one.
   */
  private slideAmount(state: DrivingAudioState, surface: TyreSurface): number {
    const patch = state.patchSlipMs;
    const patchSlide =
      patch !== undefined
        ? clamp((patch - 1.2) / 8.5, 0, 1)
        : clamp((Math.abs(state.slipRatio) - 0.06) * 4.5, 0, 1) * 0.75;
    // A hot tyre is softer and screams more readily; a cold one mostly scuffs.
    const temperature = state.treadTempC === undefined ? 1 : clamp(0.55 + (state.treadTempC - 40) / 110, 0.55, 1.25);
    const locked = state.brake > 0.9 && Math.abs(state.speedMs) > 5 ? 0.35 : 0;
    let slide = patchSlide * temperature + locked;
    if (surface === 'gravel' || surface === 'grass') slide *= 0.15; // it grinds, it does not squeal
    return clamp(slide, 0, 1);
  }

  private shiftClunk(time: number): void {
    this.impact(time, 0.35);
  }

  /** Short noise burst through a band — gearbox clunk, gravel thump. */
  private impact(time: number, level: number): void {
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(level, time + 0.006);
    gain.gain.setTargetAtTime(0.0001, time + 0.02, 0.05);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 140;
    filter.Q.value = 1.4;
    const source = this.ctx.createBufferSource();
    const buffer = this.ctx.createBuffer(1, 2048, this.ctx.sampleRate) as BufferLike;
    source.buffer = buffer;
    fillNoise(buffer.getChannelData(0), 0x5bd1);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.fxBus);
    source.start(time);
    source.stop(time + 0.2);
  }

  /**
   * A crash is three things at once: a low thump (structure), a broadband crunch
   * (carbon and glass) and, when it is big enough, a ringing panel. Made from a
   * noise burst plus two detuned low sines so it never sounds like a drum sample.
   */
  crash(intensity: number): void {
    const time = this.ctx.currentTime;
    const level = clamp(intensity, 0, 1);
    this.impact(time, 0.25 + 0.6 * level);

    const thump = this.ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(90 + 60 * (1 - level), time);
    thump.frequency.setTargetAtTime(38, time, 0.12);
    const thumpGain = this.ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, time);
    thumpGain.gain.linearRampToValueAtTime(0.35 * level + 0.05, time + 0.008);
    thumpGain.gain.setTargetAtTime(0.0001, time + 0.03, 0.16);
    thump.connect(thumpGain);
    thumpGain.connect(this.fxBus);
    thump.start(time);
    thump.stop(time + 0.9);

    // Crunch: a wide noise burst through a high band, short and ugly.
    const crunchGain = this.ctx.createGain();
    const crunchFilter = this.ctx.createBiquadFilter();
    crunchFilter.type = 'bandpass';
    crunchFilter.frequency.value = 1600 + 1600 * level;
    crunchFilter.Q.value = 0.8;
    const buffer = this.ctx.createBuffer(1, 4096, this.ctx.sampleRate) as BufferLike;
    fillNoise(buffer.getChannelData(0), 0x2f11);
    const crunch = this.ctx.createBufferSource();
    crunch.buffer = buffer;
    crunchGain.gain.setValueAtTime(0.0001, time);
    crunchGain.gain.linearRampToValueAtTime(0.3 * level, time + 0.004);
    crunchGain.gain.setTargetAtTime(0.0001, time + 0.02, 0.12);
    crunch.connect(crunchFilter);
    crunchFilter.connect(crunchGain);
    crunchGain.connect(this.fxBus);
    crunch.start(time);
    crunch.stop(time + 0.6);

    this.scrape(level);
  }

  /** Metal on metal: filtered noise with a fast tremolo, the "shhhh" of a barrier. */
  scrape(level: number): void {
    const time = this.ctx.currentTime;
    const amount = clamp(level, 0, 1);
    if (!this.scrapeSource) {
      this.scrapeSource = this.noiseSource(0x6b21, true, true);
      this.scrapeFilter = this.ctx.createBiquadFilter();
      this.scrapeFilter.type = 'bandpass';
      this.scrapeFilter.frequency.value = 2600;
      this.scrapeFilter.Q.value = 1.4;
      this.scrapeGain = this.ctx.createGain();
      this.scrapeGain.gain.value = 0;
      this.scrapeSource.connect(this.scrapeFilter);
      this.scrapeFilter.connect(this.scrapeGain);
      this.scrapeGain.connect(this.fxBus);
    }
    const gain = this.scrapeGain!;
    const filter = this.scrapeFilter!;
    gain.gain.setTargetAtTime(amount * 0.35, time, 0.03);
    filter.frequency.setTargetAtTime(1800 + 2200 * amount, time, 0.05);
    // Fade out on its own if the car is no longer touching anything.
    this.scrapeUntil = time + 0.15;
  }

  /** Called once a frame; lets the scrape die when the contact stops. */
  tickEffects(): void {
    if (!this.scrapeGain) return;
    if (this.ctx.currentTime > this.scrapeUntil) {
      this.scrapeGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.06);
    }
  }

  /** Short mechanical tick for menu buttons, tabs and steppers. */
  uiClick(kind: 'click' | 'hover' = 'click'): void {
    const time = this.ctx.currentTime;
    const level = kind === 'click' ? 0.1 : 0.035;
    this.impact(time, level);
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(kind === 'click' ? 620 : 880, time);
    osc.frequency.setTargetAtTime(kind === 'click' ? 320 : 700, time, 0.02);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(level, time + 0.004);
    gain.gain.setTargetAtTime(0.0001, time + 0.02, 0.03);
    osc.connect(gain);
    gain.connect(this.fxBus);
    osc.start(time);
    osc.stop(time + 0.15);
  }

  private limiterBeep(time: number): void {
    this.impact(time, 0.25);
    const osc = this.ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = 880;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.18, time + 0.01);
    gain.gain.setTargetAtTime(0.0001, time + 0.06, 0.04);
    osc.connect(gain);
    gain.connect(this.fxBus);
    osc.start(time);
    osc.stop(time + 0.3);
  }

  dispose(): void {
    for (const osc of [...this.harmonics, this.tyreTone, this.screamLfo, this.gearWhine]) {
      try {
        osc.stop();
      } catch {
        // already stopped
      }
    }
    try {
      this.scrapeSource?.stop();
    } catch {
      // already stopped
    }
    this.master.disconnect();
  }
}

/**
 * Lazily created singleton. Browsers refuse to start an AudioContext before a
 * user gesture, so the first call must come from a click or key press.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private rig: EngineAudio | null = null;
  private muted = false;
  private volumes: VolumeSettings = { master: 80, engine: 85, tyres: 70 };
  private unavailable = false;

  get running(): boolean {
    return this.rig !== null;
  }

  get supported(): boolean {
    return !this.unavailable;
  }

  /** Call from a real user gesture. Safe to call repeatedly. */
  async ensure(): Promise<boolean> {
    if (this.rig) {
      if (this.ctx?.state === 'suspended') await this.ctx.resume();
      return true;
    }
    if (this.unavailable) return false;
    const Ctor =
      typeof window === 'undefined'
        ? undefined
        : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
    if (!Ctor) {
      this.unavailable = true;
      return false;
    }
    try {
      const ctx = new Ctor({ latencyHint: 'interactive' });
      await ctx.resume();
      this.ctx = ctx;
      this.rig = new EngineAudio(ctx as unknown as AudioLike, ctx.currentTime);
      this.rig.setVolumes(this.volumes);
      return true;
    } catch {
      this.unavailable = true;
      return false;
    }
  }

  setVolumes(volumes: VolumeSettings): void {
    this.volumes = volumes;
    this.rig?.setVolumes(volumes);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx) {
      // Pausing the context is cheaper than zeroing every gain, and it also
      // stops oscillators accumulating scheduler work while parked in a menu.
      if (muted) void this.ctx.suspend();
      else void this.ctx.resume();
    }
  }

  get isMuted(): boolean {
    return this.muted;
  }

  update(state: DrivingAudioState, dt: number): void {
    if (!this.rig || this.muted) return;
    this.rig.update(state, dt);
  }

  get squeal(): number {
    return this.rig?.squealLevel ?? 0;
  }

  /** A crash. `intensity` 0…1: a tap on the wall or the end of the world. */
  crash(intensity: number): void {
    if (!this.rig || this.muted) return;
    this.rig.crash(clamp(intensity, 0, 1));
  }

  /** Sheet metal dragging along a barrier. */
  scrape(level: number): void {
    if (!this.rig || this.muted) return;
    this.rig.scrape(clamp(level, 0, 1));
  }

  /** Menu feedback. No context yet means no sound — never throw at the user. */
  uiClick(kind: 'click' | 'hover' = 'click'): void {
    if (!this.rig || this.muted) return;
    this.rig.uiClick(kind);
  }

  /** Stop and release everything (leaving the driving screen). */
  dispose(): void {
    this.rig?.dispose();
    this.rig = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) void ctx.close();
  }
}

export const engineAudio = new AudioEngine();
