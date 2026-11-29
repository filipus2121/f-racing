import type { CarSetup, CarSpec, TyreCompoundId } from '../core/types';
import { Tyre } from './tire';
import {
  aeroConstants,
  computeAero,
  NO_AERO_DAMAGE,
  type AeroConstants,
  type AeroDamage,
  type WakeSource,
} from './aero';

/**
 * Four-wheeled vehicle dynamics at a fixed 1 kHz step.
 *
 * The body is a planar rigid body (x, z, yaw) — full 3D comes later with the
 * suspension model, but pitch and roll are represented through load transfer,
 * which is what actually changes the tyres' behaviour in this regime.
 *
 * Vertical loads come from static weight distribution, longitudinal transfer
 * (from the previous step's accelerations, a 1 ms lag) and lateral transfer
 * split by roll stiffness. Each load passes through a first-order lag that
 * mimics suspension compliance — without it the sim oscillates at 1 kHz.
 *
 * The engine is modelled from the torque curve with clutch slip for launches,
 * a sequential gearbox with shift cuts, and an optional limited-slip diff.
 *
 * Everything is SI: metres, seconds, newtons, radians.
 */

export interface VehicleInput {
  /** -1 (full left) … +1 (full right). */
  steer: number;
  /** 0 … 1. */
  throttle: number;
  /** 0 … 1. */
  brake: number;
  /** Handbrake (rear axle only). */
  handbrake?: boolean;
  /** -1 … +1, only used in manual mode. */
  shiftUp?: boolean;
  shiftDown?: boolean;
  /** Clutch position, 1 = fully disengaged. Auto-clutch overrides it. */
  clutch?: number;
}

export interface VehicleContext {
  setup: CarSetup;
  /** Multiplier applied to every tyre's grip (weather, rubber). */
  surfaceGrip: number;
  airTempC: number;
  trackTempC: number;
  /** Enable the automatic gearbox. */
  autoShift: boolean;
  /**
   * Tyre blankets: the car leaves the garage with tyres already at their
   * operating temperature. Set false for a true cold-start session.
   */
  tyreWarmers?: boolean;
  aids: {
    antiLockBrakes: boolean;
    tractionControl: boolean;
    stabilityControl: boolean;
  };
}

export interface WheelTelemetry {
  index: 0 | 1 | 2 | 3;
  label: 'FL' | 'FR' | 'RL' | 'RR';
  loadN: number;
  slipAngleRad: number;
  slipRatio: number;
  fx: number;
  fy: number;
  mz: number;
  surfaceTempC: number;
  bulkTempC: number;
  pressureKpa: number;
  wear: number;
  slideSpeedMs: number;
  angularSpeedRad: number;
  radiusM: number;
  camberRad: number;
  /** Vertical deflection proxy used by the 3D layer and the telemetry graph. */
  suspensionTravelM: number;
  locked: boolean;
  spinning: boolean;
}

/**
 * Everything the damage model changes about the car, passed in once per frame.
 * The vehicle does not know what a panel is — it just gets multipliers.
 */
export interface DamageEffects {
  /** Engine torque multiplier, 0…1. */
  power: number;
  /** Gearbox: shift time multiplier, ≥1. */
  shiftTime: number;
  /** Per-wheel grip scale, four entries, 0…1. */
  grip: [number, number, number, number];
  /** Steering trim from a bent corner, radians. */
  steerBias: number;
  /** Extra ride-height loss (a bent floor sits closer to the road). */
  rideDropM: number;
  /** Aero damage multipliers. */
  aero: AeroDamage;
}

export const NO_DAMAGE_EFFECTS: DamageEffects = {
  power: 1,
  shiftTime: 1,
  grip: [1, 1, 1, 1],
  steerBias: 0,
  rideDropM: 0,
  aero: NO_AERO_DAMAGE,
};

export interface VehicleTelemetry {
  x: number;
  z: number;
  yaw: number;
  vx: number;
  vy: number;
  speedMs: number;
  yawRate: number;
  ax: number;
  ay: number;
  steerRad: number;
  rpm: number;
  gear: number;
  throttle: number;
  brake: number;
  clutch: number;
  engineTorqueNm: number;
  powerKw: number;
  fuelL: number;
  wheels: WheelTelemetry[];
  aeroDownforceN: number;
  aeroDragN: number;
  /** Fraction of downforce on the front axle, 0…1. */
  aeroBalanceFront: number;
  /** How deep in another car's wake, 0…1 (0 in clean air). */
  wake: number;
  /** Body slip angle, radians. */
  bodySlipRad: number;
}

const G = 9.81;
const FUEL_DENSITY = 0.745;
const IDLE_FRICTION_FACTOR = 0.085;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Torque from the engine curve at a given rpm (nm). */
function torqueAt(car: CarSpec, rpm: number): number {
  const curve = car.engine.curve;
  if (rpm <= curve[0]!.rpm) {
    const first = curve[0]!;
    // Below the first point, torque falls off quickly towards idle.
    return first.nm * clamp(rpm / first.rpm, 0.45, 1);
  }
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]!;
    const b = curve[i]!;
    if (rpm <= b.rpm) {
      const t = (rpm - a.rpm) / (b.rpm - a.rpm);
      // Smoothstep avoids a kink in the interpolated curve.
      const s = t * t * (3 - 2 * t);
      return lerp(a.nm, b.nm, s);
    }
  }
  const last = curve[curve.length - 1]!;
  return last.nm * clamp(1 - (rpm - last.rpm) / 900, 0, 1);
}

const WHEEL_LABELS = ['FL', 'FR', 'RL', 'RR'] as const;

export class Vehicle {
  readonly car: CarSpec;
  readonly context: VehicleContext;

  // --- body state (planar) ------------------------------------------------
  x = 0;
  z = 0;
  yaw = 0;
  vx = 0; // body forward
  vy = 0; // body left
  yawRate = 0;

  // --- drivetrain ---------------------------------------------------------
  gear = 1;
  rpm = 900;
  clutchPos = 1;
  engineTorqueNm = 0;
  powerKw = 0;
  fuelL = 0;
  shiftTimer = 0;
  shiftCut = 0;

  // --- wheels -------------------------------------------------------------
  readonly tyres: Tyre[];
  readonly wheelOmega: number[];
  readonly wheelSteer: number[];
  readonly wheelLoadLag: number[];
  readonly wheelSlipAngle: number[];
  readonly wheelSlipRatio: number[];
  readonly wheelFx: number[];
  readonly wheelFy: number[];
  readonly wheelMz: number[];
  readonly wheelSpin: boolean[];
  readonly wheelLock: boolean[];
  readonly suspensionTravel: number[];

  // --- derived ------------------------------------------------------------
  readonly massKg: number;
  readonly wheelbaseM: number;
  readonly trackWidthM: number;
  readonly cgHeightM: number;
  readonly frontFraction: number;
  readonly wheelRadiusFront: number;
  readonly wheelRadiusRear: number;
  readonly inertiaYaw: number;


  private ax = 0;
  private ay = 0;
  /** Engine + gearbox rotating inertia, reflected through the gearing. */
  private readonly engineInertia: number;
  private driveTorqueFront = 0;
  private driveTorqueRear = 0;
  private aeroDownforceN = 0;
  private aeroDragN = 0;
  private aeroSideN = 0;
  private aeroBalance = 0.5;
  private wake = 0;
  private readonly aeroK: AeroConstants;
  private damage: DamageEffects = { ...NO_DAMAGE_EFFECTS, grip: [1, 1, 1, 1] };
  /** Car ahead: the only thing that can put us in its wake. Null = clean air. */
  private ahead: WakeSource | null = null;
  private simTime = 0;

  constructor(car: CarSpec, context: VehicleContext) {
    this.car = car;
    this.context = context;

    this.fuelL = clamp(context.setup.fuelL, 2, car.fuelCapacityL);
    this.massKg = car.massKg + car.driverMassKg + this.fuelL * FUEL_DENSITY;
    this.wheelbaseM = car.wheelbaseMm / 1000;
    this.trackWidthM = car.trackWidthMm / 1000;
    this.cgHeightM = car.centreOfGravityMm / 1000;
    this.frontFraction = car.weightDistFrontPct / 100;

    // Yaw inertia: a road car is ~1.6 · m · (L/2)^2, a prototype is lower.
    const k = car.classId === 'formula4' || car.classId === 'lmp3' ? 1.15 : car.classId === 'road' ? 1.75 : 1.45;
    this.inertiaYaw = k * this.massKg * Math.pow(this.wheelbaseM / 2, 2);
    // Reflecting engine inertia through the gearbox is what stops a driven
    // wheel from spinning up to 400× road speed in a millisecond.
    // Engine-side inertia (crankshaft, flywheel, clutch, damper) in kg·m².
    // This is the *engine* figure: it gets multiplied by the gear ratio squared
    // when reflected onto the driven wheels, so an inflated value here quietly
    // eats most of the drive torque before it ever reaches the tyre.
    this.engineInertia = car.classId === 'road' ? 0.28 : 0.16;

    // Aero constants (downforce, drag, balance) come from the aero module: the
    // same numbers are used by the HUD and by the tests, and the model can now
    // vary them with yaw, ride height, wake and damage instead of pretending
    // the car only ever travels in a straight line.
    this.aeroK = aeroConstants(car, context.setup);

    const staticFront = this.massKg * G * this.frontFraction;
    const staticRear = this.massKg * G * (1 - this.frontFraction);

    const makeTyre = (axle: 'front' | 'rear', load: number) =>
      new Tyre({
        spec: car.tyre,
        setup: context.setup,
        axle,
        nominalLoadN: load / 2,
        airTempC: context.airTempC,
        surfaceGrip: context.surfaceGrip,
      });

    this.tyres = [makeTyre('front', staticFront), makeTyre('front', staticFront), makeTyre('rear', staticRear), makeTyre('rear', staticRear)];
    for (const tyre of this.tyres) this.warmTyre(tyre);
    this.wheelRadiusFront = this.tyres[0]!.geometry.radiusM;
    this.wheelRadiusRear = this.tyres[2]!.geometry.radiusM;

    this.wheelOmega = [0, 0, 0, 0];
    this.wheelSteer = [0, 0, 0, 0];
    this.wheelLoadLag = [staticFront / 2, staticFront / 2, staticRear / 2, staticRear / 2];
    this.wheelSlipAngle = [0, 0, 0, 0];
    this.wheelSlipRatio = [0, 0, 0, 0];
    this.wheelFx = [0, 0, 0, 0];
    this.wheelFy = [0, 0, 0, 0];
    this.wheelMz = [0, 0, 0, 0];
    this.wheelSpin = [false, false, false, false];
    this.wheelLock = [false, false, false, false];
    this.suspensionTravel = [0, 0, 0, 0];
  }

  resetTo(x: number, z: number, yaw: number, speedMs = 0): void {
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.vx = speedMs;
    this.vy = 0;
    this.yawRate = 0;
    this.gear = 1;
    this.rpm = this.car.engine.idleRpm;
    this.shiftTimer = 0;
    this.ax = 0;
    this.ay = 0;
    for (let i = 0; i < 4; i++) {
      this.wheelOmega[i] = speedMs / this.wheelRadius(i);
      const tyre = this.tyres[i]!;
      tyre.reset(this.context.airTempC, this.context.tyreWarmers === false ? this.context.airTempC + 6 : undefined);
      this.warmTyre(tyre);
    }
  }

  /**
   * Apply the tyre blankets. A cold tyre is genuinely half-gripped, so every
   * number in the car would be wrong if the default were "just rolled out of
   * the garage" — blankets are the default because that is how sessions run.
   */
  private warmTyre(tyre: Tyre): void {
    if (this.context.tyreWarmers === false) return;
    tyre.reset(this.context.airTempC);
  }

  private wheelRadius(index: number): number {
    return index < 2 ? this.wheelRadiusFront : this.wheelRadiusRear;
  }

  private isDriven(index: number): boolean {
    const drive = this.car.drivetrain;
    if (drive === 'rwd') return index >= 2;
    if (drive === 'fwd') return index < 2;
    return true;
  }

  private gearRatio(): number {
    const ratios = this.car.gearbox.ratios;
    const index = clamp(this.gear - 1, 0, ratios.length - 1);
    return (ratios[index] ?? 1) * this.car.gearbox.finalDrive;
  }

  /** Exact wheel angular speed for a given road speed in the current gear. */
  private rpmForSpeed(speedMs: number): number {
    const radius = this.wheelRadiusRear;
    const wheelRad = speedMs / radius;
    return Math.abs(wheelRad * this.gearRatio()) * (60 / (2 * Math.PI));
  }

  step(dt: number, input: VehicleInput): VehicleTelemetry {
    const setup = this.context.setup;
    const aids = this.context.aids;
    const car = this.car;

    // ---------------------------------------------------------------- aero --
    const speed = Math.hypot(this.vx, this.vy);
    this.simTime += dt;
    const bodySlip = speed > 1 ? Math.atan2(this.vy, Math.max(0.1, Math.abs(this.vx))) : 0;
    const aero = computeAero(this.aeroK, {
      speedMs: speed,
      yawRad: bodySlip,
      rideHeightM: Math.max(0.02, this.aeroK.rideHeightFrontM - this.damage.rideDropM),
      timeS: this.simTime,
      damage: this.damage.aero,
      ahead: this.ahead,
    });
    this.aeroDownforceN = aero.downforceN;
    this.aeroDragN = aero.dragN;
    this.aeroSideN = aero.sideForceN;
    this.aeroBalance = aero.balanceFront;
    this.wake = aero.wake;
    const balanceFront = aero.balanceFront;

    // --------------------------------------------------------- vertical loads
    const staticFront = this.massKg * G * this.frontFraction;
    const staticRear = this.massKg * G * (1 - this.frontFraction);
    const totalLoad = this.massKg * G + this.aeroDownforceN;
    const frontLoadTotal = staticFront + this.aeroDownforceN * balanceFront;
    const rearLoadTotal = staticRear + this.aeroDownforceN * (1 - balanceFront);

    // Longitudinal transfer: accelerating pushes load to the rear.
    const longTransfer = (this.massKg * this.ax * this.cgHeightM) / this.wheelbaseM;
    // Lateral transfer split by roll stiffness (ARB + spring rate).
    const rollFront = setup.springFrontNmm * 0.6 + setup.arbFront * 14;
    const rollRear = setup.springRearNmm * 0.6 + setup.arbRear * 14;
    const rollShareFront = rollFront / (rollFront + rollRear);
    const latTransfer = (this.massKg * this.ay * this.cgHeightM) / this.trackWidthM;
    const latFront = latTransfer * rollShareFront;
    const latRear = latTransfer * (1 - rollShareFront);

    // The centre of pressure moves with body slip; a small effect on balance.
    const target = [
      frontLoadTotal / 2 - longTransfer / 2 - latFront,
      frontLoadTotal / 2 - longTransfer / 2 + latFront,
      rearLoadTotal / 2 + longTransfer / 2 - latRear,
      rearLoadTotal / 2 + longTransfer / 2 + latRear,
    ];
    const loadTau = 0.035;
    for (let i = 0; i < 4; i++) {
      this.wheelLoadLag[i] = Math.max(
        0,
        this.wheelLoadLag[i]! + (Math.max(target[i]!, 0) - this.wheelLoadLag[i]!) * clamp(dt / loadTau, 0, 1),
      );
    }

    // ------------------------------------------------------------- steering --
    const maxSteer = (car.classId === 'road' ? 0.55 : car.classId === 'tcr' ? 0.48 : 0.38);
    /*
     * Steering lock is reduced a little with speed, as a real rack feels — but
     * only a little. The old floor was 0.32, which at 190 km/h left 7° of road
     * wheel angle: not enough to turn into a hairpin, and *nowhere near* enough
     * to catch a slide, which is why countersteering did nothing in a drift.
     * A GT3's rack is quick and the limiter exists for stability, not to make
     * the car undriveable at speed.
     */
    const speedFactor = clamp(1 - speed / 260, 0.62, 1);
    // A bent corner is a permanent steering offset: the car pulls towards the
    // damaged side even with the wheel straight.
    const steerAngle = clamp(input.steer, -1, 1) * maxSteer * speedFactor + this.damage.steerBias;
    const steerAngleUsed = steerAngle;
    // Ackermann: the inner wheel turns more than the outer one.
    const ackermann = (this.trackWidthM / 2) / this.wheelbaseM;
    const inner = steerAngle > 0 ? steerAngle * (1 + ackermann * Math.abs(steerAngle)) : steerAngle;
    const outer = steerAngle > 0 ? steerAngle : steerAngle * (1 + ackermann * Math.abs(steerAngle));
    this.wheelSteer[0] = inner;
    this.wheelSteer[1] = outer;
    this.wheelSteer[2] = 0;
    this.wheelSteer[3] = 0;

    // -------------------------------------------------------------- gearbox --
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    this.shiftCut = Math.max(0, this.shiftCut - dt);
    this.upshiftLock = Math.max(0, this.upshiftLock - dt);
    const gearbox = car.gearbox;
    const ratios = gearbox.ratios;

    // Automatic shift decisions use road speed, not wheel speed: a spinning
    // rear tyre at 300 km/h of surface speed must not shift you into sixth.
    const roadSpeed = Math.abs(this.vx);
    const roadRpm = this.rpmForSpeed(roadSpeed);

    if (this.context.autoShift) {
      const upRpm = car.engine.redlineRpm * 0.965;
      const downRpm = car.engine.redlineRpm * 0.62;
      const shiftBlocked = this.shiftTimer > 0;
      // Wheelspin makes the engine sit on the limiter at walking pace. Shifting
      // on wheel speed there walks the box into top gear; shifting on road speed
      // alone leaves it stuck in first, spinning, forever. What a real
      // driver (and a modern auto) does is short-shift to cut wheel torque — but
      // never into a gear that would drop the engine out of its useful range.
      let drivenSlip = 0;
      for (let i = 0; i < 4; i++) {
        if (this.isDriven(i)) drivenSlip = Math.max(drivenSlip, this.wheelSlipRatio[i]!);
      }
      const spinning = drivenSlip > 0.3;
      // Time spent against the limiter. A real driver (and a real auto) shifts
      // up rather than sit there with the wheels spinning and no torque going
      // anywhere useful; without this the car can get stuck in first forever.
      this.limiterTimer = this.rpm >= car.engine.redlineRpm * 0.995 ? this.limiterTimer + dt : 0;
      const stuckOnLimiter = this.limiterTimer > 0.5;
      const wantUpshift =
        this.rpm > upRpm ||
        (spinning && roadRpm > car.engine.redlineRpm * 0.35) ||
        (stuckOnLimiter && spinning && roadRpm > car.engine.redlineRpm * 0.2);
      if (!shiftBlocked) {
        const nextRatio = ratios[this.gear] ?? ratios[this.gear - 1] ?? 1;
        const currentRatio = ratios[this.gear - 1] ?? 1;
        const rpmAfterUpshift = roadRpm * (nextRatio / currentRatio);
        const bogged = rpmAfterUpshift < car.engine.redlineRpm * (stuckOnLimiter ? 0.22 : 0.5);
        // A downshift straight after an upshift would hunt: the box grabs a
        // taller gear, road speed is still low, so it drops back, the engine
        // hits the limiter again, and it climbs once more — forever. Hold the
        // gear briefly and never downshift while the engine is still revving,
        // which is exactly what happens when the wheels are spinning.
        const holdingGear = this.upshiftLock > 0 && roadRpm > car.engine.redlineRpm * 0.3;
        /*
         * Never shift on a wheel that is not rolling at road speed.
         *
         * `roadRpm` is computed from the *driven* wheel speed, not from the
         * car's actual speed. That is right on a straight and disastrous in a
         * slide: a rear wheel spinning or locked at 30 % slip reports 30 % less
         * rpm than the engine, the box decides it is lugging, and it drops
         * another gear. In a braking slide that turned into third → second →
         * first in a quarter of a second, the engine's 0.16 kg·m² flywheel
         * reflected through a 9.4 final drive and a 2.68 first gear (≈ 38 kg·m²
         * at the wheel) then *locks* the rear axle: 4.5 kN of drag per wheel,
         * the car goes from 110 to 75 km/h in one frame, and the driver's brake
         * has no effect at all because the wheels are already stopped.
         *
         * A real sequential box only shifts when the drivetrain is turning at
         * road speed, so the decision uses body speed and refuses the shift
         * while any driven wheel is slipping badly.
         */
        const drivetrainIsHonest =
          Math.max(
            Math.abs(this.wheelSlipRatio[0]!),
            Math.abs(this.wheelSlipRatio[2]!),
          ) < 0.25;
        const bodyRpm = this.rpmForSpeed(Math.max(0, Math.abs(this.vx)));
        const canDownshift =
          roadRpm < downRpm &&
          bodyRpm < downRpm &&
          this.rpm < downRpm * 1.25 &&
          !holdingGear &&
          drivetrainIsHonest;
        if (wantUpshift && this.gear < ratios.length && !bogged) {
          this.gear += 1;
          this.shiftTimer = Math.max(gearbox.shiftTimeS * this.damage.shiftTime, 0.28);
          this.shiftCut = gearbox.shiftTimeS * this.damage.shiftTime * 0.6;
          this.upshiftLock = 1.1;
        } else if (canDownshift && this.gear > 1) {
          const lower = this.gear - 1;
          const current = ratios[this.gear - 1] ?? 1;
          const next = ratios[lower - 1] ?? 1;
          const rpmAfter = roadRpm * (next / current);
          if (rpmAfter < car.engine.redlineRpm * 0.96) {
            this.gear = lower;
            this.shiftTimer = gearbox.shiftTimeS * this.damage.shiftTime;
            this.shiftCut = gearbox.shiftTimeS * this.damage.shiftTime * 0.5;
          }
        }
      }
    } else {
      if (this.shiftTimer <= 0) {
        if (input.shiftUp && this.gear < ratios.length) {
          this.gear += 1;
          this.shiftTimer = gearbox.shiftTimeS * this.damage.shiftTime;
          this.shiftCut = gearbox.shiftTimeS * this.damage.shiftTime * 0.6;
        } else if (input.shiftDown && this.gear > 1) {
          this.gear -= 1;
          this.shiftTimer = gearbox.shiftTimeS * this.damage.shiftTime;
          this.shiftCut = gearbox.shiftTimeS * this.damage.shiftTime * 0.5;
        }
      }
    }

    // ------------------------------------------------------------------ rpm --
    const drivenWheelSpeed = (() => {
      let sum = 0;
      let count = 0;
      for (let i = 0; i < 4; i++) {
        if (!this.isDriven(i)) continue;
        sum += this.wheelOmega[i]! * this.wheelRadius(i);
        count++;
      }
      return count ? sum / count : 0;
    })();

    const rpmFromWheels = this.rpmForSpeed(Math.abs(drivenWheelSpeed));
    const slipping = this.gear === 1 && speed < 6;
    const launchRpm = this.car.engine.idleRpm + input.throttle * this.car.engine.redlineRpm * 0.55;
    const targetRpm = slipping ? Math.max(rpmFromWheels, launchRpm) : rpmFromWheels;
    // Engine inertia: rpm follows the wheels quickly but not instantly.
    this.rpm = clamp(
      lerp(this.rpm, clamp(targetRpm, car.engine.idleRpm, car.engine.redlineRpm), clamp(dt / 0.05, 0, 1)),
      car.engine.idleRpm,
      car.engine.redlineRpm * 1.005,
    );

    // --------------------------------------------------------------- engine --
    // Rev limiter: above the redline the engine cuts fuel. Without this the
    // gearbox would happily keep delivering peak torque at infinite rpm.
    const onLimiter = this.rpm >= car.engine.redlineRpm * 0.997;
    const limiterCut = onLimiter ? 0 : 1;
    const throttle = clamp(input.throttle, 0, 1) * (this.shiftCut > 0 ? 0 : 1) * limiterCut;
    const curveTorque = torqueAt(car, this.rpm);
    const frictionTorque = car.engine.peakTorqueNm * IDLE_FRICTION_FACTOR * (0.35 + 0.65 * (this.rpm / car.engine.redlineRpm));
    this.engineTorqueNm = (curveTorque * throttle - frictionTorque * (1 - throttle * 0.55)) * this.damage.power;

    // Turbo lag: torque builds over time, stronger at low rpm.
    const lag = car.engine.aspiration === 'turbo' || car.engine.aspiration === 'twin-turbo' ? 0.16 : 0;
    if (lag > 0) {
      const boostTarget = clamp(this.rpm / (car.engine.peakPowerRpm * 0.6), 0, 1);
      this.boost = lerp(this.boost, throttle * boostTarget, clamp(dt / lag, 0, 1));
      this.engineTorqueNm = (curveTorque * this.boost - frictionTorque * (1 - this.boost * 0.55)) * this.damage.power;
    }

    this.powerKw = (this.engineTorqueNm * this.rpm * 2 * Math.PI) / 60 / 1000;

    const gearRatio = this.gearRatio();
    const efficiency = gearbox.efficiency;
    const driveTorqueAtWheels = this.engineTorqueNm * gearRatio * efficiency;
    const driveAxleShare = car.drivetrain === 'awd' ? 0.4 : 1; // 40 % front on AWD

    // Differential: open by default, limited slip by setup.
    const preload = (setup.diffPreload / 100) * 120;
    const powerLock = setup.diffPowerLock / 100;
    const coastLock = setup.diffCoastLock / 100;
    const lockFactor = this.engineTorqueNm > 0 ? powerLock : coastLock;
    // Driven axle wheel pair: rear for RWD, front for FWD, front for AWD.
    const drivenPair: [number, number] = car.drivetrain === 'rwd' ? [2, 3] : [0, 1];
    const differentialSplit = (index: number): number => {
      // Open-diff bias follows the wheel speeds; the setup's lock factor limits
      // how far the split can travel, which is what a plate diff does.
      const [leftIndex, rightIndex] = drivenPair;
      const left = index === leftIndex;
      const omegaL = this.wheelOmega[leftIndex]!;
      const omegaR = this.wheelOmega[rightIndex]!;
      const slip = omegaL - omegaR;
      const direction = Math.sign(slip);
      const openShare = 0.5 - direction * 0.12;
      const lockedShare = 0.5 - direction * 0.12 * (1 - lockFactor) + (preload > 0 ? -direction * 0.02 : 0);
      const share = lerp(openShare, lockedShare, lockFactor);
      return clamp(left ? share : 1 - share, 0.05, 0.95);
    };

    if (car.drivetrain === 'rwd') {
      this.driveTorqueRear = driveTorqueAtWheels;
      this.driveTorqueFront = 0;
    } else if (car.drivetrain === 'fwd') {
      this.driveTorqueFront = driveTorqueAtWheels;
      this.driveTorqueRear = 0;
    } else {
      this.driveTorqueFront = driveTorqueAtWheels * driveAxleShare;
      this.driveTorqueRear = driveTorqueAtWheels * (1 - driveAxleShare);
    }

    // Traction control works on the *torque*, not on the force: cutting force
    // after the tyre has already broken away does nothing for the slip, it just
    // makes the car slow and the tyre hot. A proportional controller pulls the
    // drive torque down until the driven wheels are back near peak slip.
    if (aids.tractionControl && driveTorqueAtWheels > 0) {
      let worstSlip = 0;
      for (let i = 0; i < 4; i++) {
        if (!this.isDriven(i)) continue;
        worstSlip = Math.max(worstSlip, this.wheelSlipRatio[i]!);
      }
      const target = 0.11;
      const excess = worstSlip - target;
      const demand = excess > 0 ? clamp(1 - excess * 2.2, 0.15, 1) : 1;
      // Engines and brake-based TC act within a few tens of milliseconds.
      this.tcScale = lerp(this.tcScale, demand, clamp(dt / 0.03, 0, 1));
      this.driveTorqueFront *= this.tcScale;
      this.driveTorqueRear *= this.tcScale;
    } else {
      this.tcScale = lerp(this.tcScale, 1, clamp(dt / 0.15, 0, 1));
    }

    // ------------------------------------------------------------------ brakes
    const brakeInput = clamp(input.brake, 0, 1);
    const bias = clamp(setup.brakeBiasPct / 100, 0.3, 0.85);
    const maxBrake = car.brakes.maxTorqueNm;
    const brakeFront = brakeInput * maxBrake * bias * 0.5;
    const brakeRear = brakeInput * maxBrake * (1 - bias) * 0.5;
    const handbrakeRear = input.handbrake ? maxBrake * 0.12 : 0;

    // Wheel-level forces: integrate each wheel with sub-steps for stability.
    const subSteps = 4;
    const subDt = dt / subSteps;
    const cosYaw = Math.cos(this.yaw);
    const sinYaw = Math.sin(this.yaw);

    let sumFx = 0;
    let sumFy = 0;
    let sumMz = 0;

    for (let step = 0; step < subSteps; step++) {
      let fxTotal = 0;
      let fyTotal = 0;
      let mzTotal = 0;

      for (let i = 0; i < 4; i++) {
        const isFront = i < 2;
        const lateralSign = i % 2 === 0 ? 1 : -1; // FL/RL are on the left
        const longPos = isFront ? this.wheelbaseM * this.frontFraction : -this.wheelbaseM * (1 - this.frontFraction);
        const latPos = (this.trackWidthM / 2) * lateralSign;

        // Wheel velocity at the contact patch, in the body frame.
        const wheelVx = this.vx - this.yawRate * latPos;
        const wheelVy = this.vy + this.yawRate * longPos;

        const steer = this.wheelSteer[i]!;
        const cosS = Math.cos(steer);
        const sinS = Math.sin(steer);
        const wheelLongV = wheelVx * cosS + wheelVy * sinS;
        const wheelLatV = -wheelVx * sinS + wheelVy * cosS;

        const radius = this.wheelRadius(i);
        const omega = this.wheelOmega[i]!;
        // Normalising by a floor keeps a sideways-sliding car from reporting a
        // 300 % slip ratio just because its forward speed is momentarily small.
        const contactSpeed = Math.max(Math.abs(wheelLongV), 3);
        const rawSlipRatio = (omega * radius - wheelLongV) / contactSpeed;
        // Tyre relaxation: slip builds over ~0.02 s rather than instantly.
        this.wheelSlipRatio[i] = lerp(this.wheelSlipRatio[i]!, rawSlipRatio, clamp(subDt / 0.02, 0, 1));

        // Slip angle, ISO convention: the tyre returns force along the angle's
        // own direction, so a wheel sliding left gets pushed right. Getting this
        // sign wrong makes the car laterally unstable — sideslip grows instead of
        // being corrected, and it drives itself off the road at full throttle.
        // The denominator has a floor so a stationary car cannot manufacture a
        // 90° slip angle out of noise.
        const slipAngle = -Math.atan2(wheelLatV, Math.max(Math.abs(wheelLongV), 3));
        this.wheelSlipAngle[i] = lerp(this.wheelSlipAngle[i]!, slipAngle, clamp(subDt / 0.03, 0, 1));

        const load = this.wheelLoadLag[i]!;
        // Negative camber is symmetric on the car: both wheels lean towards the
        // centreline, so their thrust points in opposite lateral directions.
        const camberBase = ((isFront ? setup.camberFrontDeg : setup.camberRearDeg) * Math.PI) / 180;
        const camber = camberBase * lateralSign;

        const tyreOut = this.tyres[i]!.step({
          dt: subDt,
          loadN: load,
          slipAngleRad: this.wheelSlipAngle[i]!,
          slipRatio: this.wheelSlipRatio[i]!,
          wheelSpeedMs: wheelLongV,
          camberRad: camber,
          surfaceGrip: this.context.surfaceGrip * this.damage.grip[i]!,
          trackTempC: this.context.trackTempC,
          // Patch-space slip: the tyre needs to know how fast the wheel is
          // turning relative to the road *and* which way the patch is being
          // dragged, or a sideways car looks like full wheelspin.
          wheelOmegaRad: omega,
          radiusM: radius,
        });

        let fx = tyreOut.fx;
        let fy = tyreOut.fy;

        // ABS: hold the wheel near its peak slip instead of letting it lock.
        // Trimming hard as soon as the tyre passes the peak throws away most of
        // the braking force; a real ABS cycles around the peak, so that is the
        // target the controller aims for.
        let wheelBrake = isFront ? brakeFront : brakeRear + handbrakeRear;
        if (aids.antiLockBrakes && brakeInput > 0.05 && wheelLongV > 2.5) {
          const overshoot = clamp((-this.wheelSlipRatio[i]! - 0.12) / 0.22, 0, 1);
          wheelBrake *= 1 - overshoot * 0.94;
        }

        this.wheelSpin[i] = this.wheelSlipRatio[i]! > 0.2;
        this.wheelLock[i] = this.wheelSlipRatio[i]! < -0.35 && brakeInput > 0.2;

        // Wheel dynamics: drive torque, brake torque, tyre reaction.
        const driveTorqueAxle = isFront ? this.driveTorqueFront : this.driveTorqueRear;
        let wheelTorque = 0;
        if (this.isDriven(i)) {
          wheelTorque += driveTorqueAxle * differentialSplit(i);
        }
        wheelTorque -= wheelBrake;
        // Rolling resistance and bearing drag.
        wheelTorque -= this.tyres[i]!.rollingResistance(load) * radius;
        const netTorque = wheelTorque - fx * radius;
        const drivenCount = car.drivetrain === 'awd' ? 4 : 2;
        // The engine's inertia is reflected through the gearing onto each
        // driven wheel: the drivetrain is one big flywheel, not four small ones.
        const reflected = this.isDriven(i) ? (this.engineInertia * gearRatio * gearRatio) / drivenCount : 0;
        const inertia = this.tyres[i]!.inertia + reflected;
        let omegaNext = Math.max(0, this.wheelOmega[i]! + (netTorque / inertia) * subDt);
        // A gearbox cannot turn the engine past its limiter.
        const limiterOmega = ((car.engine.redlineRpm * 2 * Math.PI) / 60) / gearRatio;
        if (this.isDriven(i)) omegaNext = Math.min(omegaNext, limiterOmega);
        this.wheelOmega[i] = omegaNext;

        // Low-speed damping: stop the car creeping forever.
        if (Math.abs(wheelLongV) < 0.35 && brakeInput < 0.05 && Math.abs(driveTorqueAxle) < 30) {
          this.wheelOmega[i] = lerp(this.wheelOmega[i]!, 0, clamp(subDt / 0.05, 0, 1));
        }

        this.wheelFx[i] = fx;
        this.wheelFy[i] = fy;
        this.wheelMz[i] = tyreOut.mz;

        // Suspension travel is a visual/telemetry proxy for the sprung mass.
        const targetTravel = clamp((load - this.tyres[i]!.nominalLoadN) / (this.tyres[i]!.nominalLoadN * 6), -0.05, 0.05);
        this.suspensionTravel[i] = lerp(this.suspensionTravel[i]!, targetTravel, clamp(subDt / 0.06, 0, 1));

        // Rotate the contact-patch force into the body frame.
        const bodyFx = fx * cosS - fy * sinS;
        const bodyFy = fx * sinS + fy * cosS;

        fxTotal += bodyFx;
        fyTotal += bodyFy;
        mzTotal += bodyFy * longPos - bodyFx * latPos + tyreOut.mz * (isFront ? 1 : 1);
      }

      sumFx = fxTotal;
      sumFy = fyTotal;
      sumMz = mzTotal;
    }

    // Body dynamics: drag, lateral tyre scrub, then integrate.
    const bodyVx = this.vx;
    const bodyVy = this.vy;
    if (speed > 0.01) {
      sumFx -= (this.aeroDragN * bodyVx) / speed;
      sumFy -= (this.aeroDragN * bodyVy) / speed;
    }
    // Yaw pushes the body sideways: the car is a wing pointed partly across the
    // airflow. Small, but it is the reason a slide does not simply stop.
    sumFy += this.aeroSideN;

    // Stability control. A road car (and a GT3 with its aids switched on) does
    // not add a mystery side force: it brakes individual wheels to twist the
    // car back towards the yaw rate the steering asks for. Modelled directly as
    // a corrective yaw moment, capped by what the brakes can actually produce.
    if (aids.stabilityControl && speed > 5) {
      const neutralYaw = (speed * steerAngleUsed) / (this.wheelbaseM * (1 + 0.0016 * speed * speed));
      const yawError = clamp(neutralYaw - this.yawRate, -1.6, 1.6);
      const bodySlip = Math.atan2(bodyVy, Math.abs(bodyVx) + 0.5);
      const slipGain = clamp(-bodySlip * 2.4, -1.2, 1.2);
      const authority = 4200; // N·m the brakes can generate differentially
      sumMz += clamp(yawError * authority * 0.55 + slipGain * authority, -authority, authority);
    }

    // What the driver feels is the force the tyres and aero actually make — an
    // accelerometer reads F/m, not the body-frame velocity derivative. Keeping
    // the two apart matters: dv/dt has the Coriolis term in it, so using it for
    // telemetry and load transfer makes a steady corner look like no g at all.
    const axNew = sumFx / this.massKg;
    const ayNew = sumFy / this.massKg;
    const dvx = axNew + this.yawRate * bodyVy;
    const dvy = ayNew - this.yawRate * bodyVx;

    this.ax = lerp(this.ax, axNew, clamp(dt / 0.02, 0, 1));
    this.ay = lerp(this.ay, ayNew, clamp(dt / 0.02, 0, 1));

    this.vx += dvx * dt;
    this.vy += dvy * dt;
    this.yawRate += (sumMz / this.inertiaYaw) * dt;

    // Low-speed stabilisation. Below walking pace the tyre model has almost no
    // lateral information, so residual yaw and side velocity are damped as if
    // the car were held by its own suspension rather than left to drift.
    if (speed < 3) {
      const hold = clamp(1 - speed / 3, 0, 1);
      this.yawRate *= Math.max(0, 1 - 9 * hold * dt);
      this.vy *= Math.max(0, 1 - 6 * hold * dt);
    }

    // Aerodynamic yaw damping keeps the sim from oscillating at low speed.
    this.yawRate *= 1 - clamp(0.9 * dt * (1 + speed / 25), 0, 0.3);

    this.yaw += this.yawRate * dt;
    // World-frame integration: body +x is forward along yaw.
    this.x += (this.vx * Math.cos(this.yaw) - this.vy * Math.sin(this.yaw)) * dt;
    this.z += (this.vx * Math.sin(this.yaw) + this.vy * Math.cos(this.yaw)) * dt;

    // ------------------------------------------------------------ fuel burn --
    const fuelFlow = (this.powerKw * 0.28 + 2.5) / 1000 / 3600; // L per step
    this.fuelL = Math.max(0, this.fuelL - fuelFlow * (dt * 1000));

    void cosYaw;
    void sinYaw;
    void totalLoad;

    return this.telemetry(input);
  }

  private boost = 0;
  /** Traction-control torque multiplier, 1 = no intervention. */
  private tcScale = 1;
  /** Seconds the engine has been sitting against the limiter. */
  private limiterTimer = 0;
  /** Blocks an immediate downshift after an upshift (gearbox hunting). */
  private upshiftLock = 0;

  /** Change the grip under the tyres (grass, kerbs, standing water). */
  setSurfaceGrip(grip: number): void {
    this.context.surfaceGrip = clamp(grip, 0.15, 1.4);
  }

  /**
   * Damage effects for this frame. The vehicle stays a physics object: it is
   * told "the engine makes 60 %, this wheel grips 70 %, the nose is bent", and
   * nothing about panels or bolts.
   */
  setDamageEffects(effects: DamageEffects): void {
    this.damage = effects;
  }

  get damageEffects(): DamageEffects {
    return this.damage;
  }

  /**
   * The car ahead. Until opponents exist this is always null — the model is the
   * same one that will run in traffic, not a placeholder that has to be
   * rewritten the day the first AI car appears.
   */
  setCarAhead(source: WakeSource | null): void {
    this.ahead = source;
  }

  /**
   * Hit a wall. `nx, nz` is the normal pointing *away* from the wall, into the
   * track. Returns how hard it was hit, which is what the damage model needs.
   */
  applyWallImpact(
    nx: number,
    nz: number,
    restitution = 0.16,
    friction = 0.35,
  ): { closingSpeedMs: number; alongSpeedMs: number } {
    const normalSpeed = this.vx * nx + this.vy * nz;
    if (normalSpeed >= 0) return { closingSpeedMs: 0, alongSpeedMs: 0 };
    const tx = -nz;
    const tz = nx;
    const tangentSpeed = this.vx * tx + this.vy * tz;
    const bounced = -normalSpeed * restitution;
    const scrubbed = tangentSpeed * (1 - friction);
    this.vx = nx * bounced + tx * scrubbed;
    this.vy = nz * bounced + tz * scrubbed;
    // The wall grabs the car by the corner: it kills rotation as well.
    this.yawRate *= 0.55;
    return { closingSpeedMs: -normalSpeed, alongSpeedMs: Math.abs(tangentSpeed) };
  }

  /** Aero side force currently acting on the body, newtons (+ left). */
  get aeroSideForce(): number {
    return this.aeroSideN;
  }

  /** How deep in another car's wake, 0…1. */
  get wakeStrength(): number {
    return this.wake;
  }

  /**
   * Steering torque the tyres are feeding back, normalised to −1…+1. The front
   * tyres' self-aligning moment is what a wheel physically transmits, so that is
   * what gets sent to force feedback — scaled by a reference torque, because
   * real steering torque also depends on caster, kingpin and the rack's ratio.
   */
  steeringTorque(): number {
    const reference = 42; // N·m — a representative GT rack load at the limit
    const total = this.wheelMz[0]! + this.wheelMz[1]!;
    // Aligning torque is negative for a positive slip; invert so the wheel
    // pulls against the corner rather than into it.
    return clamp(-total / reference, -1, 1);
  }

  telemetry(input: VehicleInput): VehicleTelemetry {
    const speedMs = Math.hypot(this.vx, this.vy);
    const wheels: WheelTelemetry[] = [];
    for (let i = 0; i < 4; i++) {
      const tyre = this.tyres[i]!;
      wheels.push({
        index: i as 0 | 1 | 2 | 3,
        label: WHEEL_LABELS[i]!,
        loadN: tyre.state.loadN,
        slipAngleRad: tyre.state.slipAngleRad,
        slipRatio: tyre.state.slipRatio,
        fx: this.wheelFx[i]!,
        fy: this.wheelFy[i]!,
        mz: this.wheelMz[i]!,
        surfaceTempC: tyre.state.surfaceTempC,
        bulkTempC: tyre.state.bulkTempC,
        pressureKpa: tyre.state.pressureKpa,
        wear: tyre.state.wear,
        slideSpeedMs: tyre.state.slideSpeedMs,
        angularSpeedRad: this.wheelOmega[i]!,
        radiusM: this.wheelRadius(i),
        camberRad: ((i < 2 ? this.context.setup.camberFrontDeg : this.context.setup.camberRearDeg) * Math.PI) / 180,
        suspensionTravelM: this.suspensionTravel[i]!,
        locked: this.wheelLock[i]!,
        spinning: this.wheelSpin[i]!,
      });
    }
    return {
      x: this.x,
      z: this.z,
      yaw: this.yaw,
      vx: this.vx,
      vy: this.vy,
      speedMs,
      yawRate: this.yawRate,
      ax: this.ax,
      ay: this.ay,
      steerRad: this.wheelSteer[0]!,
      rpm: this.rpm,
      gear: this.gear,
      throttle: clamp(input.throttle, 0, 1),
      brake: clamp(input.brake, 0, 1),
      clutch: this.clutchPos,
      engineTorqueNm: this.engineTorqueNm,
      powerKw: this.powerKw,
      fuelL: this.fuelL,
      wheels,
      aeroDownforceN: this.aeroDownforceN,
      aeroDragN: this.aeroDragN,
      aeroBalanceFront: this.aeroBalance,
      wake: this.wake,
      bodySlipRad: Math.atan2(this.vy, Math.abs(this.vx) + 0.5),
    };
  }

  /** Compound currently fitted (front axle, for UI). */
  get compound(): TyreCompoundId {
    return this.context.setup.compound;
  }
}
