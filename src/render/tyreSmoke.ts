/**
 * Tyre smoke and the state that feeds it.
 *
 * The rule for this file is simple and non-negotiable: **the smoke comes out of
 * the physics, not out of a speed threshold.** A tyre smokes when the rubber at
 * its contact patch is hot *and* being dragged across the road; it does not
 * smoke because the car happens to be doing 120 km/h, and a cold tyre that is
 * sliding does not smoke either — it just leaves a mark and hones the surface.
 *
 * The numbers therefore come straight from `TyreState`:
 *
 *   `slideSpeedMs`  how fast the patch is being dragged (m/s)
 *   `surfaceTempC`  tread temperature, °C
 *   `loadN`         vertical load, N — a light wheel smokes less
 *   `forceN`        force actually going through the patch, N
 *
 * Sliding friction converts mechanical power into heat, so sliding a *hot* tyre
 * evaporates the rubber more aggressively than sliding a cold one. That is the
 * physically honest coupling and it makes the smoke appear where the drive
 * model says the tyre is being abused: locked fronts into a hairpin, spinning
 * rears out of a slow corner, and a long drift that cooks a rear cover.
 *
 * This module is deliberately pure (no Three.js, no DOM) so the tests can assert
 * on the numbers and the renderer only has to draw them.
 */

/** What the physics says about one tyre this frame. */
export interface TyreWearState {
  /** Contact-patch sliding speed, m/s. */
  slideSpeedMs: number;
  /** Tread surface temperature, °C. */
  surfaceTempC: number;
  /** Vertical load, N. */
  loadN: number;
  /** Vertical force through the patch last step, N. */
  forceN: number;
  /** True when the tyre is past its friction peak. */
  sliding: boolean;
  /** Wheel locked under braking. */
  locked: boolean;
  /** Wheel spinning under power. */
  spinning: boolean;
}

export interface SmokeSource {
  /** Which wheel, 0…3 (FL, FR, RL, RR). */
  wheel: number;
  /** 0…1: how much smoke this tyre is making right now. */
  intensity: number;
  /** 0…1: how dark the smoke is — hot rubber and locked brakes make black smoke. */
  darkness: number;
  /** Rubble/grass make dust, not smoke, and it hangs differently. */
  kind: 'rubber' | 'dust';
}

/**
 * Tread temperature at which rubber starts to smoke when it is dragged, °C.
 *
 * The car's slick has an operating window of 75–110 °C: at 110 it is at the
 * top of the window and still perfectly happy, and it only begins to actually
 * smoke — as opposed to simply squealing — when it is pushed past that. The
 * numbers are pinned to what this tyre model really does rather than to a
 * guess: a long power slide settles around 140–150 °C, and a locked-wheel stop
 * from 200 km/h on a hot tyre goes past 160 °C. If the onset were set where a
 * road tyre smokes (about 200 °C) nothing here would ever smoke, and if it were
 * set at the start of the window every corner would fog the circuit.
 */
const SMOKE_ONSET_C = 105;
const SMOKE_FULL_C = 170;

/**
 * Minimum patch sliding speed before any visible smoke appears, m/s.
 *
 * Below about 1 m/s the rubber is deforming elastically and making noise, not
 * being abraded. 2.5 m/s is a firm slide — roughly a 30° slip angle at 18 km/h.
 */
const SMOKE_MIN_SLIDE_MS = 2.5;

/** Patch speed at which the rubber is being dragged hard enough to smoke fully. */
const SMOKE_FULL_SLIDE_MS = 14;

/**
 * Load at which a tyre makes full smoke. Below it the smoke thins out
 * quadratically — a wheel that is barely touching the road drags very little
 * rubber across it — and there is a hard floor at a handful of newtons, where
 * an unloaded wheel inside a corner is simply off the ground.
 */
const FULL_SMOKE_LOAD_N = 2200;
const MIN_LOAD_N = 120;

export interface SurfaceKind {
  /** Asphalt smokes rubber; gravel and grass raise dust. */
  surface: 'asphalt' | 'kerb' | 'gravel' | 'grass';
  /** Ambient track temperature — a hot track dries the air, so smoke clears slower. */
  trackTempC: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * How much smoke one tyre is making.
 *
 * Returns 0 for a tyre that is simply rolling fast, and 1 for a tyre that is
 * being dragged at speed while far outside its temperature window — the state a
 * driver reaches by holding a handbrake turn or by locking the fronts for two
 * seconds from 200 km/h.
 */
export function smokeFrom(state: TyreWearState, surface: SurfaceKind): SmokeSource {
  const slide = Math.max(0, Number.isFinite(state.slideSpeedMs) ? state.slideSpeedMs : 0);
  const temp = Number.isFinite(state.surfaceTempC) ? state.surfaceTempC : 0;
  const load = Math.max(0, Number.isFinite(state.loadN) ? state.loadN : 0);

  // Sliding has to be real before anything is abraded: a light scrub at walking
  // pace hones the surface, it does not smoke.
  const slideFactor = clamp01((slide - (surface.surface === 'asphalt' ? SMOKE_MIN_SLIDE_MS : 1.2)) / (SMOKE_FULL_SLIDE_MS - SMOKE_MIN_SLIDE_MS));

  // …and the rubber has to be hot. A cold tyre that is sliding squeals and
  // leaves a mark; it does not burn. This is the term that makes the smoke a
  // *thermal* effect rather than a sliding effect. The curve is eased rather
  // than linear: rubber starts to volatilise as soon as it is past its window,
  // and the rate climbs steeply from there, so a tyre at the top of the window
  // already gives a thin haze instead of nothing at all.
  const heat = clamp01((temp - SMOKE_ONSET_C) / (SMOKE_FULL_C - SMOKE_ONSET_C));
  const heatFactor = Math.sqrt(heat);

  // A wheel that is barely loaded cannot make meaningful smoke: there is not
  // enough rubber on the road. Gravel and grass raise dust instead, which is
  // handled by the `kind` below rather than by pretending they smoke.
  const loadFactor = load < MIN_LOAD_N ? 0 : clamp01(load / FULL_SMOKE_LOAD_N) ** 2;

  const surfaceFactor = surface.surface === 'asphalt' ? 1 : surface.surface === 'kerb' ? 0.85 : 0.55;

  const intensity = clamp01(slideFactor * heatFactor * loadFactor * surfaceFactor);

  /*
   * Darkness: locked and spinning tyres abrade flat spots and burn the binder
   * out of the asphalt, which is blacker smoke than the grey haze of a hot
   * tyre simply being worked. A tyre that is only sliding — a drift — is in
   * between.
   */
  const abuse = state.locked ? 1 : state.spinning ? 0.75 : state.sliding ? 0.45 : 0.25;
  const darkness = clamp01(0.25 + abuse * 0.6 + clamp01((temp - 150) / 120) * 0.3);

  return {
    wheel: 0,
    intensity,
    darkness,
    kind: surface.surface === 'asphalt' || surface.surface === 'kerb' ? 'rubber' : 'dust',
  };
}

/** All four tyres at once; `index` is filled in so the renderer can place them. */
export function smokeSources(
  wheels: readonly TyreWearState[],
  surface: SurfaceKind,
): SmokeSource[] {
  return wheels.map((state, wheel) => ({ ...smokeFrom(state, surface), wheel }));
}

/**
 * Total smoke produced by the car this frame, 0…1.
 *
 * Used by the HUD (the "tyres are gone" warning) and by the audio mix: the same
 * number drives the visual and the sound so the two cannot disagree.
 */
export function smokeLevel(sources: readonly SmokeSource[]): number {
  let total = 0;
  for (const source of sources) total += source.intensity;
  return clamp01(total / 2);
}

/**
 * Convection: how quickly a smoke puff thins out, in seconds.
 *
 * Smoke off a moving car is torn apart by the airflow; a stationary car's smoke
 * hangs. `speedMs` is the car's speed, so this is the one place where speed
 * matters — not for *whether* there is smoke, but for how long it survives.
 */
export function smokeLifeS(speedMs: number, trackTempC: number): number {
  const speed = Math.abs(Number.isFinite(speedMs) ? speedMs : 0);
  const base = 3.4 / (1 + speed / 9);
  // A hot track keeps the air dry and the puffs tight; a cold morning is damper.
  const temperatureFactor = 1.15 - clamp01((trackTempC - 10) / 40) * 0.3;
  return Math.max(0.35, base * temperatureFactor);
}

/**
 * Where a puff starts: at the contact patch, slightly behind and below the hub.
 * Returns an offset in the car's own frame (x forward, y up, z left).
 */
export function smokeOrigin(wheel: number, wheelbaseM: number, frontFraction: number, trackWidthM: number, radiusM: number): {
  x: number;
  y: number;
  z: number;
} {
  const front = wheel < 2;
  const left = wheel % 2 === 0;
  const x = front ? wheelbaseM * frontFraction : -wheelbaseM * (1 - frontFraction);
  const z = (left ? 1 : -1) * (trackWidthM / 2);
  // Behind the patch (tyre smoke is thrown backwards by the wheel) and just
  // above the road, because that is where it is visible and lit.
  return { x: x - radiusM * 0.9, y: radiusM * 0.35, z };
}

/* -------------------------------------------------------------- particles -- */

/**
 * One smoke puff. Positions are in the *render* frame — x east, y up, z
 * the renderer's z — because that is where they are drawn; the only place the
 * car's own frame appears is `smokeOrigin`, which is easier to reason about.
 */
export interface SmokePuff {
  wheel: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ageS: number;
  lifeS: number;
  /** Radius in metres at birth. */
  sizeM: number;
  /** Multiplier on size at the end of life. */
  growth: number;
  /** 0…1: black smoke off a locked tyre, pale haze off a hot one. */
  darkness: number;
  alive: boolean;
}

export interface SmokeSystemOptions {
  /** Puffs per wheel in the pool. Eight looks continuous at chase distance. */
  perWheel?: number;
  /** Puffs per second per wheel at full intensity. */
  ratePerSecond?: number;
}

/**
 * The particle system, kept out of the renderer so it can be reasoned about and
 * tested without a WebGL context. It owns no Three.js objects: `DriveScene`
 * writes the result into an InstancedMesh, the tests read it directly.
 */
/** How much of the physical fade reaches the screen. Smoke is not a haze. */
export const SMOKE_DENSITY = 0.92;

export class SmokeSystem {
  readonly puffs: SmokePuff[] = [];
  /** Latest per-wheel intensity, 0…1. */
  readonly intensity = [0, 0, 0, 0];
  private accumulators = [0, 0, 0, 0];
  private cursor = 0;
  private readonly ratePerSecond: number;

  constructor(options: SmokeSystemOptions = {}) {
    // A smoking slick is dense, not a haze: at 14/s the plume reads as a thin
    // smear even at full intensity, which is not what a locked tyre looks like.
    this.ratePerSecond = options.ratePerSecond ?? 22;
    // The pool has to hold a whole plume, or emission recycles a puff that is
    // still faintly visible: ~14/s per wheel for the ~3.2 s a puff lives. The
    // old default of 8 per wheel held a third of that and dropped the name's
    // tail, which is most of what makes smoke read as smoke.
    const perWheel = Math.max(1, Math.floor(options.perWheel ?? Math.ceil(this.ratePerSecond * 3.2)));
    for (let i = 0; i < perWheel * 4; i += 1) {
      this.puffs.push({
        wheel: i % 4,
        x: 0, y: -5000, z: 0,
        vx: 0, vy: 0, vz: 0,
        ageS: 1, lifeS: 1, sizeM: 0, growth: 1, darkness: 0.5, alive: false,
      });
    }
  }

  /** How many puffs are currently alive — used by the tests and the HUD. */
  get liveCount(): number {
    let count = 0;
    for (const puff of this.puffs) if (puff.alive) count += 1;
    return count;
  }

  /**
   * Advance one frame: emit from `sources`, then move and age everything.
   *
   * `car` is in the renderer's frame. `random` is injectable so the tests can
   * make a run repeatable — the game passes `Math.random`.
   */
  update(
    sources: readonly SmokeSource[],
    car: { x: number; y: number; z: number; yaw: number; speedMs: number },
    geometry: { wheelbaseM: number; frontFraction: number; trackWidthM: number; radiusM: number },
    trackTempC: number,
    dt: number,
    random: () => number = Math.random,
  ): void {
    const life = smokeLifeS(car.speedMs, trackTempC);
    const cos = Math.cos(car.yaw);
    const sin = Math.sin(car.yaw);

    for (const source of sources) {
      const wheel = source.wheel;
      if (wheel < 0 || wheel > 3) continue;
      this.intensity[wheel] = source.intensity;
      if (source.intensity <= 0.02) continue;
      this.accumulators[wheel] = (this.accumulators[wheel] ?? 0) + this.ratePerSecond * source.intensity * dt;
      while (this.accumulators[wheel]! >= 1) {
        this.accumulators[wheel]! -= 1;
        this.emit(source, car, geometry, life, cos, sin, random);
      }
    }

    for (const puff of this.puffs) {
      if (!puff.alive) continue;
      puff.ageS += dt;
      if (puff.ageS >= puff.lifeS) {
        puff.alive = false;
        continue;
      }
      // Airflow drag tears a puff apart and slows it; warm smoke rises.
      const drag = Math.exp(-dt * 2.4);
      puff.vx *= drag;
      puff.vz *= drag;
      puff.vy = puff.vy * drag + 0.22 * dt;
      puff.x += puff.vx * dt;
      puff.y += puff.vy * dt;
      puff.z += puff.vz * dt;
    }
  }

  /** Radius and opacity at the current age, for the renderer. */
  static sizeAt(puff: SmokePuff): number {
    const t = Math.min(1, puff.ageS / Math.max(puff.lifeS, 1e-3));
    return puff.sizeM * (1 + puff.growth * t);
  }

  /** 1 at birth, 0 at the end of life. Quadratic, because smoke thins fast. */
  static opacityAt(puff: SmokePuff): number {
    const t = Math.min(1, puff.ageS / Math.max(puff.lifeS, 1e-3));
    return (1 - t) * (1 - t);
  }

  /**
   * Opacity handed to the shader for one instance, 0…1.
   *
   * A dead puff must contribute nothing at all: the pool parks them out of
   * sight, but a stale alpha would still tint whatever the quad covers.
   * `SMOKE_DENSITY` is the only presentational constant here — a smoking
   * slick is dense, so the physical fade is scaled nearly to full.
   */
  static instanceAlpha(puff: SmokePuff): number {
    return puff.alive ? SmokeSystem.opacityAt(puff) * SMOKE_DENSITY : 0;
  }

  private emit(
    source: SmokeSource,
    car: { x: number; y: number; z: number; yaw: number; speedMs: number },
    geometry: { wheelbaseM: number; frontFraction: number; trackWidthM: number; radiusM: number },
    life: number,
    cos: number,
    sin: number,
    random: () => number,
  ): void {
    const puff = this.puffs[this.cursor % this.puffs.length]!;
    this.cursor += 1;
    const local = smokeOrigin(source.wheel, geometry.wheelbaseM, geometry.frontFraction, geometry.trackWidthM, geometry.radiusM);
    // Car frame → world: +x along the heading, +z to the left of the car.
    const worldZ = car.z + local.x * sin + local.z * cos;
    puff.wheel = source.wheel;
    puff.x = car.x + local.x * cos - local.z * sin;
    puff.y = car.y + local.y + 0.05;
    puff.z = worldZ;
    // Smoke leaves the wheel with the car's slipstream and is then left behind.
    const trail = Math.min(9, Math.abs(car.speedMs) * 0.16);
    puff.vx = -Math.cos(car.yaw) * trail + (random() - 0.5) * 1.1;
    puff.vz = Math.sin(car.yaw) * trail + (random() - 0.5) * 2.2;
    puff.vy = 0.5 + random() * 0.8;
    puff.ageS = 0;
    puff.lifeS = life * (0.6 + random() * 0.7);
    // A tyre's plume is roughly the size of the car by the time it has drifted
    // a couple of metres: a 0.5 m puff is a few pixels from a chase camera,
    // which reads as grit rather than smoke. Size is a radius, so a puff is
    // 1.4–3 m across at birth and ~6–9 m as it dies.
    puff.sizeM = (0.7 + random() * 0.45) * (0.85 + source.intensity * 0.6);
    puff.growth = 2.2 + random() * 1.4;
    puff.darkness = source.darkness;
    puff.alive = true;
  }
}
