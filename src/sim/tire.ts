import type { CarSetup, CarSpec, TyreCompoundId } from '../core/types';

/**
 * Tyre model.
 *
 * A Magic Formula (Pacejka) tyre with combined-slip handling, load sensitivity,
 * thermal state, pressure and wear. Pure functions and a small state object, so
 * it runs inside the 1000 Hz loop without allocating.
 *
 * Conventions
 *   • slip angle α in radians, positive when the contact patch slides to the
 *     left of the wheel's heading;
 *   • slip ratio κ dimensionless, positive when the wheel spins faster than the
 *     road (wheelspin), negative when it is locked;
 *   • forces are returned in the wheel frame: +Fx forward, +Fy to the left;
 *   • all temperatures in °C.
 *
 * The peak of the curve is pinned to the car's declared peak μ and peak slip
 * angle, so the model cannot silently drift away from the spec sheet.
 */

export interface TyreGeometry {
  /** Free radius, metres. */
  radiusM: number;
  /** Section width, metres. */
  widthM: number;
  rimIn: number;
}

export interface TyreState {
  /** Surface (tread) temperature, °C. */
  surfaceTempC: number;
  /** Carcass / bulk temperature, °C. */
  bulkTempC: number;
  /** Inflation pressure at the current temperature, kPa. */
  pressureKpa: number;
  /** Remaining rubber, 1 = new, 0 = canvas. */
  wear: number;
  /** Vertical load actually carried last step, N. */
  loadN: number;
  /** Slip angle last step, rad. */
  slipAngleRad: number;
  /** Slip ratio last step. */
  slipRatio: number;
  /** Force actually produced last step, N. */
  forceN: number;
  /** Sliding velocity at the contact patch, m/s (for sound and smoke). */
  slideSpeedMs: number;
  /** Loaded radius used for the patch slip, metres. */
  loadedRadiusM: number;
  /** True while the tyre is beyond the friction peak. */
  sliding: boolean;
}

export interface TyreOutput {
  fx: number;
  fy: number;
  /** Aligning torque, Nm (small but it is what the driver feels). */
  mz: number;
  state: TyreState;
}

const GRAVITY = 9.81;

/** Compound character: peak slip ratio, how fast it heats, wear resistance. */
const COMPOUND: Record<TyreCompoundId, { peakSlipRatio: number; heatRate: number; wearRate: number; coolRate: number }> = {
  'slick-soft': { peakSlipRatio: 0.085, heatRate: 1.35, wearRate: 1.3, coolRate: 1.0 },
  'slick-medium': { peakSlipRatio: 0.1, heatRate: 1.0, wearRate: 1.0, coolRate: 1.0 },
  'slick-hard': { peakSlipRatio: 0.115, heatRate: 0.8, wearRate: 0.75, coolRate: 0.9 },
  'semi-slick': { peakSlipRatio: 0.12, heatRate: 0.95, wearRate: 0.9, coolRate: 1.05 },
  treaded: { peakSlipRatio: 0.14, heatRate: 0.9, wearRate: 0.85, coolRate: 1.1 },
  road: { peakSlipRatio: 0.16, heatRate: 0.7, wearRate: 0.6, coolRate: 1.25 },
};

/** Magic Formula shape factors. C is the shape, E the curvature. */


const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Wheel + tyre geometry derived from the spec sheet. */
export function tyreGeometry(widthMm: number, rimIn: number, aspect = 0.3): TyreGeometry {
  const rimM = (rimIn * 0.0254) / 2;
  const sidewall = (widthMm * aspect) / 1000;
  return { radiusM: rimM + sidewall, widthM: widthMm / 1000, rimIn };
}

/** Inertia of a wheel + tyre assembly, kg·m². */
export function wheelInertia(geometry: TyreGeometry): number {
  const mass = 12 + 10 * geometry.widthM; // wide tyres are heavy
  return 0.5 * mass * geometry.radiusM * geometry.radiusM;
}

/**
 * Magic Formula (Pacejka), normalised so the peak equals exactly 1 at the
 * car's declared peak slip.
 *
 *   raw(x) = sin(C · atan(x − E·(x − atan x)))
 *
 * The shape factors alone do not put the maximum at x = 1 — with C = 1.35 and
 * E = 0.92 the true maximum sits near x ≈ 1.6, and naive normalisation then
 * makes the tyre reach its best grip at 20° of slip instead of 6°. That single
 * mistake makes the car feel like it is on ice while every other number looks
 * plausible, so the peak argument is found numerically and B is solved from it.
 */
/** Side force per radian of camber, as a fraction of vertical load. */
const CAMBER_STIFFNESS = 0.9;

const MF_C_LAT = 1.42;
const MF_E_LAT = 0.62;
const MF_C_LONG = 1.62;
const MF_E_LONG = 0.6;

function rawMagicFormula(x: number, C: number, E: number): number {
  return Math.sin(C * Math.atan(x - E * (x - Math.atan(x))));
}

/** Argument at which the raw curve peaks, found once per shape factor pair. */
function peakArgument(C: number, E: number): { x: number; value: number } {
  let bestX = 1;
  let bestValue = 0;
  for (let x = 0.05; x < 40; x += 0.01) {
    const value = rawMagicFormula(x, C, E);
    if (value > bestValue) {
      bestValue = value;
      bestX = x;
    }
  }
  return { x: bestX, value: bestValue };
}

const PEAK_LAT = peakArgument(MF_C_LAT, MF_E_LAT);
const PEAK_LONG = peakArgument(MF_C_LONG, MF_E_LONG);

/** Dimensionless force multiplier, 1.0 exactly at `peakSlip`. */
function magicFormula(slip: number, peakSlip: number, kind: 'lat' | 'long'): number {
  const { x: peakX, value: peakValue } = kind === 'lat' ? PEAK_LAT : PEAK_LONG;
  const C = kind === 'lat' ? MF_C_LAT : MF_C_LONG;
  const E = kind === 'lat' ? MF_E_LAT : MF_E_LONG;
  const B = peakX / Math.max(peakSlip, 1e-4);
  return rawMagicFormula(B * slip, C, E) / peakValue;
}

export class Tyre {
  readonly spec: CarSpec['tyre'];
  readonly geometry: TyreGeometry;
  readonly inertia: number;
  readonly axle: 'front' | 'rear';
  readonly nominalLoadN: number;
  readonly state: TyreState;

  private readonly compound: (typeof COMPOUND)[TyreCompoundId];
  private readonly airTempC: number;
  /** Cold pressure reference so we can model pressure rise with temperature. */
  private readonly coldKpa: number;

  constructor(options: {
    spec: CarSpec['tyre'];
    setup: CarSetup;
    axle: 'front' | 'rear';
    nominalLoadN: number;
    airTempC: number;
    surfaceGrip?: number;
  }) {
    this.spec = options.spec;
    this.axle = options.axle;
    this.airTempC = options.airTempC;
    this.compound = COMPOUND[options.setup.compound] ?? COMPOUND['slick-medium'];
    const width = options.axle === 'front' ? options.spec.frontWidthMm : options.spec.rearWidthMm;
    this.geometry = tyreGeometry(width, options.spec.rimIn);
    this.inertia = wheelInertia(this.geometry);
    this.nominalLoadN = options.nominalLoadN;
    this.coldKpa =
      options.axle === 'front' ? options.setup.pressureFrontKpa : options.setup.pressureRearKpa;
    this.state = {
      surfaceTempC: options.airTempC,
      bulkTempC: options.airTempC,
      pressureKpa: this.coldKpa,
      wear: 1,
      loadN: options.nominalLoadN,
      slipAngleRad: 0,
      slipRatio: 0,
      forceN: 0,
      slideSpeedMs: 0,
      loadedRadiusM: this.geometry.radiusM,
      sliding: false,
    };
    this.thermalMassFactor = options.spec.thermalMass;
  }

  private readonly thermalMassFactor: number;

  /**
   * Contact-patch slip speed, low-passed.
   *
   * A tyre carcass is not rigid: the tread takes a distance to deflect, so the
   * force it makes lags the geometric slip by roughly the relaxation length
   * (0.4–0.9 m for a slick) divided by the rolling speed. Solving the slip
   * loop without it is a stiff feedback loop — the wheel bearings' drag spins
   * the wheel down a few percent, the tyre instantly reports 4 kN of braking,
   * which spins it down further, and a car that should pull away from the
   * lights locks its front wheels at walking pace. That is not "hardcore
   * realism", it is an unphysical instant response.
   *
   * Filtering the *patch* slip rather than the force keeps the combined-slip
   * direction exact (it is the same direction, just a fraction of a second
   * late, which is what actually happens).
   */
  private relaxedPatchX = 0;
  private relaxedPatchY = 0;

  /** Effective friction coefficient for the current thermal/wear state. */
  frictionCoefficient(loadN: number, surfaceGrip = 1): number {
    const s = this.state;
    // Load sensitivity: grip per newton falls as load rises.
    const loadRatio = loadN / Math.max(this.nominalLoadN, 1);
    const loadFactor = clamp(1 - 0.11 * (loadRatio - 1), 0.72, 1.12);

    // Temperature: a flat window with soft shoulders.
    const [loC, hiC] = this.spec.operatingTempC;
    const mid = (loC + hiC) / 2;
    const half = Math.max((hiC - loC) / 2, 1);
    const offset = (s.surfaceTempC - mid) / half;
    // 1.0 inside the window, easing off outside it. Slicks lose a few percent
    // when hot and a lot when cold; they do not halve their grip at 130 °C.
    const tempFactor = clamp(1 - 0.09 * offset * offset, 0.7, 1);

    // Pressure: optimal at the cold reference + a small hot build-up.
    const target = this.coldKpa * 1.09;
    const pressureFactor = clamp(1 - Math.abs(s.pressureKpa - target) / (target * 2.4), 0.78, 1);

    // Wear: a worn tyre is slower and more nervous.
    const wearFactor = lerp(0.72, 1, clamp(s.wear, 0, 1));

    return this.spec.peakMu * loadFactor * tempFactor * pressureFactor * wearFactor * surfaceGrip;
  }

  /**
   * Advance one tyre by dt. `loadN` is the vertical load, `slipAngleRad` and
   * `slipRatio` come from the vehicle, `speedMs` is the wheel's forward speed.
   */
  step(options: {
    dt: number;
    loadN: number;
    slipAngleRad: number;
    slipRatio: number;
    wheelSpeedMs: number;
    camberRad?: number;
    surfaceGrip?: number;
    trackTempC?: number;
    ambientWindMs?: number;
    /** Wheel angular speed, rad/s. Supplying it switches on patch-space slip. */
    wheelOmegaRad?: number;
    /** Loaded radius, metres. */
    radiusM?: number;
  }): TyreOutput {
    const s = this.state;
    const dt = options.dt;
    const loadN = Math.max(0, options.loadN);
    const surfaceGrip = options.surfaceGrip ?? 1;
    const camber = options.camberRad ?? 0;

    s.loadN = loadN;
    s.slipAngleRad = options.slipAngleRad;
    s.slipRatio = options.slipRatio;

    // Camber thrust pushes the tyre towards the side the top leans to. It is a
    // separate force, not an extra slip angle: folding it into the slip made a
    // 3° camber worth 3 kN per wheel, which is not a camber effect, it is a
    // second steering rack. Real camber stiffness is a few percent of the
    // vertical load per degree.
    const effectiveSlipAngle = options.slipAngleRad;

    /*
     * Combined slip, done in *contact-patch* space.
     *
     * The contact patch has one friction budget and spends it in two
     * directions. The previous version spent it in the wheel's own frame — κ
     * from the wheel's rotation, α from the sideways speed — and that is wrong
     * exactly when it matters, in a big slide:
     *
     *   • A car sideways at 90° has almost no forward speed at the wheel, so the
     *     slip-ratio denominator (floored at 3 m/s) turned the locked-wheel
     *     speed difference into κ ≈ 3.4. The tyre then believed it was doing
     *     full wheelspin while sliding, and the "friction opposes the slide
     *     vector" blend — whose vector was in *wheel* space — pointed the force
     *     along the *axle*, not along the direction the car was travelling. The
     *     brakes produced side force instead of deceleration: the car slid for
     *     ever and braking did nothing. That is the bug the driver reported.
     *
     * So the friction budget is spent in the patch, where the rubber actually
     * touches the road:
     *
     *   σx, σy  sliding velocity at the patch, tyre frame (x = wheel forward)
     *   αeff    = atan2(σy, |σx|)     the direction the rubber is being dragged
     *   s       = |σ| / v_ref         how much of the grip it is using
     *
     * and the force is F = μN · f(s) in the direction of −σ. That is plain
     * sliding friction, and it is what makes a sideways car stop when the
     * driver stands on the brakes.
     */

    // --- contact-patch slip velocity --------------------------------------
    const omega = options.wheelOmegaRad;
    const radius = options.radiusM ?? this.geometry.radiusM;
    const wheelspin = omega !== undefined && radius > 0 ? omega * radius - options.wheelSpeedMs : 0;

    const mu = this.frictionCoefficient(loadN, surfaceGrip);
    // Camber thrust pushes the tyre towards the side the top leans to. It is a
    // separate force, not an extra slip angle: folding it into the slip made a
    // 3° camber worth 3 kN per wheel, which is not a camber effect, it is a
    // second steering rack. Real camber stiffness is a few percent of the
    // vertical load per degree. Added *before* the friction budget, so a wheel
    // with camber has that much less grip for everything else — it cannot be
    // free side force, or leaning the wheels would be a handling cheat.
    const camberForce = loadN * CAMBER_STIFFNESS * Math.sin(camber);
    // Past the peak the force decays slowly rather than collapsing.
    const plateauFor = (norm: number): number => 1 - 0.25 * clamp((Math.abs(norm) - 1) / 15, 0, 1);

    // With no wheel speed supplied (pure tyre-model tests) fall back to the
    // classic κ/α formulation, which is the same thing at small slip.
    let fx: number;
    let fy: number;
    let normalisedSlip: number;
    const peakLong = Math.max(this.compound.peakSlipRatio, 0.02);
    const peakLatTan = Math.max(Math.tan((this.spec.peakSlipAngleDeg * Math.PI) / 180), 0.02);

    if (omega === undefined) {
      const kappa = clamp(options.slipRatio, -2, 2);
      const alphaTan = Math.tan(clamp(effectiveSlipAngle, -0.9, 0.9));
      const peakLong = Math.max(this.compound.peakSlipRatio, 0.02);
      const peakLat = Math.max(Math.tan((this.spec.peakSlipAngleDeg * Math.PI) / 180), 0.02);
      normalisedSlip = Math.hypot(kappa / peakLong, alphaTan / peakLat);
      const shapeFor = (norm: number, kind: 'lat' | 'long'): number => {
        const shape = magicFormula(Math.min(Math.abs(norm), 6), 1, kind);
        const decayed = Math.abs(norm) > 1 ? Math.max(shape, plateauFor(norm)) : shape;
        return Math.sign(norm) * decayed;
      };
      const gxa = Math.cos(1.5 * Math.atan(0.4 * Math.abs(alphaTan / peakLat)));
      const gyk = Math.cos(1.1 * Math.atan(0.35 * Math.abs(kappa / peakLong)));
      fx = mu * 0.98 * loadN * shapeFor(kappa / peakLong, 'long') * gxa;
      fy = mu * loadN * shapeFor(alphaTan / peakLat, 'lat') * gyk;
      fy += camberForce;
      const limit = mu * loadN;
      const magnitude = Math.hypot(fx, fy);
      if (magnitude > limit && magnitude > 1e-6) {
        fx *= limit / magnitude;
        fy *= limit / magnitude;
      }
    } else {
      /*
       * Sliding velocity of the rubber at the contact patch, in the ground
       * frame, expressed in the wheel's axes.
       *
       *   patchX = v − ωr      positive when the patch is dragged forward
       *                        (locked wheel), negative under wheelspin
       *   patchY = v_lat       the sideways slide
       *
       * The vehicle reports α = −atan2(v_lat, |v_long|), so v_lat = −v·tan α.
       * Both signs matter: friction must oppose the patch, and getting either
       * one wrong turns the brake into an accelerator or the slide into a
       * self-sustaining spin. Both of those bugs were in this file.
       */
      const forwardSpeed = Math.abs(options.wheelSpeedMs);
      const targetPatchX = -wheelspin;
      const targetPatchY = -forwardSpeed * Math.tan(clamp(effectiveSlipAngle, -1.45, 1.45));

      /*
       * Tyre relaxation: the patch takes a distance to be dragged into shape.
       *   L = 0.55 m (relaxation length), time constant τ = L / v,
       *   clamped so a stationary car still settles in finite time.
       * At 10 m/s that is 55 ms — less than a tooth of the 480 Hz wheel step —
       * but at 1 m/s it is 0.55 s, and that is exactly the regime where the
       * un-lagged loop went unstable.
       */
      const relaxTau = clamp(0.55 / Math.max(forwardSpeed, 1.5), 0.012, 0.45);
      const relaxAlpha = clamp(dt / relaxTau, 0, 1);
      this.relaxedPatchX += (targetPatchX - this.relaxedPatchX) * relaxAlpha;
      this.relaxedPatchY += (targetPatchY - this.relaxedPatchY) * relaxAlpha;
      const patchX = this.relaxedPatchX;
      const patchY = this.relaxedPatchY;
      const patchSpeed = Math.hypot(patchX, patchY);

      /*
       * How hard the tyre is working, as a fraction of its peak, is measured on
       * the *dimensionless* slips (κ and tan α), not on the raw patch speed.
       *
       * The first version divided the patch speed by `peakSlip · travelSpeed`
       * with `travelSpeed` floored at 2.2 m/s, and the floor was a bug: at a
       * walking pace (v = 1.25 m/s) the patch only has to slide 0.28 m/s to
       * look like a 10 % slip, but the floor made it look like a 1 % slip —
       * except that the numerator had no floor, so any real slip at all was
       * instantly saturated. Pulling away from the lights therefore locked the
       * front wheels into full braking (4.5 kN of drag at 4 km/h) and the car
       * could not get off the line. Measuring the *slips* removes the speed
       * dependence completely; the patch speed is only used for the direction
       * of the force, which is exactly what the patch is for.
       */
      const slipReference = Math.max(forwardSpeed, 0.5);
      const kappa = patchX / slipReference;
      const alphaTan = patchY / slipReference;
      const shareLong = kappa === 0 && alphaTan === 0 ? 0 : Math.abs(kappa) / Math.hypot(kappa, alphaTan);
      const shareLat = 1 - shareLong;
      normalisedSlip = Math.hypot(kappa / peakLong, alphaTan / peakLatTan);

      /*
       * The magnitude is the Magic Formula on the combined slip, blended by
       * how much of the budget each axis is spending. Past the peak it settles
       * on the sliding plateau (0.85 of peak μ) instead of collapsing: a slick
       * at 30° of slip still makes about 0.86 of its peak side force, and that
       * is what lets a driver catch a slide instead of being a passenger.
       */
      const shapeAt = (value: number, kind: 'lat' | 'long'): number =>
        magicFormula(Math.min(value, 6), 1, kind);
      const grip =
        normalisedSlip <= 1
          ? shareLong * shapeAt(normalisedSlip, 'long') + shareLat * shapeAt(normalisedSlip, 'lat')
          : 0.85 + 0.15 * Math.exp(-(normalisedSlip - 1) * 0.6);

      if (patchSpeed > 1e-4) {
        // Force opposes the patch. This is the whole point: in a sideways slide
        // the force points backwards along the car's travel, so the brakes
        // decelerate it instead of pushing it sideways.
        fx = -mu * loadN * grip * (patchX / patchSpeed);
        fy = -mu * loadN * grip * (patchY / patchSpeed);
      } else {
        fx = 0;
        fy = 0;
      }

      fy += camberForce;
      const limit = mu * loadN;
      const magnitude = Math.hypot(fx, fy);
      if (magnitude > limit && magnitude > 1e-6) {
        fx *= limit / magnitude;
        fy *= limit / magnitude;
      }

      // The old code carried a little extra longitudinal loss (carcass), keep
      // it so absolute braking numbers do not shift.
      fx *= 0.98;
    }

    // Longitudinal force carries a touch more carcass loss than lateral.
    fx *= 0.98;

    s.forceN = Math.hypot(fx, fy);
    s.sliding = normalisedSlip > 1;
    // Sliding speed at the contact patch. Clamped: a spinning wheel at 300 km/h
    // is not a 300 m/s sliding patch, and unclamped values turn the thermal
    // model into a blowtorch.
    // Patch slip speed: what the rubber is actually being dragged across the
    // road at. It is the number the smoke and the smoke's heat come from.
    const travel = Math.min(Math.abs(options.wheelSpeedMs), 80);
    const patchSlip =
      omega === undefined
        ? travel * Math.abs(Math.sin(effectiveSlipAngle)) + travel * Math.min(Math.abs(options.slipRatio), 1.5)
        : Math.hypot(omega * radius - options.wheelSpeedMs, travel * Math.tan(clamp(effectiveSlipAngle, -1.45, 1.45)));
    s.slideSpeedMs = Math.min(patchSlip, 60);
    s.loadedRadiusM = radius;

    // --- thermal model -----------------------------------------------------
    // Heat comes from sliding power at the contact patch; the tread is a thin
    // layer that heats fast, the carcass lags behind it.
    // Two heat sources: sliding at the contact patch, and the cyclic
    // deformation of the carcass while rolling. The second one is what brings a
    // tyre up to temperature on a straight — without it tyres stay stone cold.
    const slidingPowerW = s.forceN * s.slideSpeedMs;
    const travelSpeed = Math.abs(options.wheelSpeedMs);
    const rollingPowerW = (loadN / 1000) * travelSpeed * 62; // W per kN per m/s
    const treadMassKg = 1.6 + 1.4 * this.geometry.widthM;
    const treadHeatCapacity = treadMassKg * 1350; // J/K for rubber
    const bulkHeatCapacity = treadHeatCapacity * 4.2 * this.thermalMassFactor;

    const trackTempC = options.trackTempC ?? this.airTempC;
    const conductivity = 42 * (1 + 0.55 * Math.abs(options.wheelSpeedMs)); // W/K, rises with airflow
    // Conduction to the track dominates at low speed, airflow cooling at speed.
    const trackCooling = (s.surfaceTempC - trackTempC) * (18 + 26 * Math.min(1, Math.abs(options.wheelSpeedMs) / 22));
    const airflowCooling = (s.surfaceTempC - this.airTempC) * (6 + 11 * Math.min(3, Math.abs(options.wheelSpeedMs) / 14));

    const treadNet =
      (slidingPowerW + rollingPowerW) * this.compound.heatRate +
      conductivity * (s.bulkTempC - s.surfaceTempC) -
      trackCooling -
      airflowCooling;
    s.surfaceTempC = clamp(s.surfaceTempC + (treadNet / treadHeatCapacity) * dt, -20, 320);

    const bulkNet = conductivity * (s.surfaceTempC - s.bulkTempC) - (s.bulkTempC - this.airTempC) * 3.5 * this.compound.coolRate;
    s.bulkTempC = clamp(s.bulkTempC + (bulkNet / bulkHeatCapacity) * dt, -20, 260);

    // --- pressure and wear -------------------------------------------------
    // Gay-Lussac: pressure tracks absolute temperature.
    const coldAbs = this.coldKpa + 101.3;
    s.pressureKpa = ((coldAbs * (s.bulkTempC + 273.15)) / (this.airTempC + 273.15)) - 101.3;

    // Wear: the spec sheet gives rubber life per kilometre at race pace. Sliding
    // multiplies the rate, so abuse costs you a set — which is the point.
    const distanceM = Math.abs(options.wheelSpeedMs) * dt;
    const slidingFraction = clamp(s.slideSpeedMs / 8, 0, 1.6);
    const wearPerM = this.spec.wearPerKm / 1000;
    s.wear = clamp(s.wear - distanceM * wearPerM * this.compound.wearRate * (1 + 2.2 * slidingFraction), 0, 1);

    // --- aligning torque ---------------------------------------------------
    // Pneumatic trail shrinks with load and peaks slightly past the slip peak.
    const trailM = (0.055 - 0.02 * Math.min(1, loadN / (this.nominalLoadN * 2))) *
      clamp(1 - Math.abs(normalisedSlip - 0.6) * 1.4, -0.4, 1);
    const mz = -fy * trailM;

    return { fx, fy, mz, state: s };
  }

  /** Rolling resistance, N. */
  rollingResistance(loadN: number): number {
    return 0.013 * Math.max(loadN, 0);
  }

  /**
   * Reset temperatures and wear to fresh rubber. `surfaceC` is the temperature
   * the tyres come out of the blankets at — a car that leaves the garage on hot
   * tyres and a car that starts the lap cold are 1.5 s apart, so this is not a
   * cosmetic detail.
   */
  reset(airTempC: number, surfaceC?: number): void {
    const [loC, hiC] = this.spec.operatingTempC;
    this.state.surfaceTempC = surfaceC ?? (loC + hiC) / 2;
    this.state.bulkTempC = (surfaceC ?? (loC + hiC) / 2) - 9;
    this.state.wear = 1;
    // Hot tyres run higher pressure; Gay-Lussac gives it for free.
    this.state.pressureKpa =
      ((this.coldKpa + 101.3) * (this.state.bulkTempC + 273.15)) / (airTempC + 273.15) - 101.3;
  }
}

export const TYRE_GRAVITY = GRAVITY;
export const tyreInternals = { magicFormula, COMPOUND };
