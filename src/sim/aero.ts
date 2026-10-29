import type { CarSetup, CarSpec } from '../core/types';

/**
 * Aerodynamics.
 *
 * The old model was two constants: downforce = k·v², drag = k·v². That is the
 * straight-line part of a wind tunnel curve and nothing else. A real car spends
 * its life at a yaw angle, changes ride height under braking and load, and — the
 * whole reason anybody races in a straight line — follows other cars through
 * their wake.
 *
 * Modelled here:
 *
 *  - **Yaw loss.** Downforce falls roughly with cos² of the body slip angle while
 *    the car is sideways to the airflow, and induced drag rises. A GT3 in a big
 *    slide loses a noticeable chunk of its grip exactly when it needs it.
 *  - **Ground effect.** Downforce grows as the floor gets closer to the road.
 *    This is why a car on its bump stops is planted and a car with a broken
 *    splitter is not.
 *  - **Slipstream.** Behind a car the air is moving with you: drag drops. The
 *    deficit decays with the gap along the wake and with lateral offset, scaled
 *    by the frontal area of the car ahead. The same wake destroys front
 *    downforce, which is why following closely makes the car understeer.
 *  - **Dirty air.** In the wake the flow is not steady, so the car gets buffeted
 *    side to side. Deterministic — it is a function of simulation time, not of
 *    `Math.random()`, or a replay would not be a replay.
 *  - **Damage.** A bent nose, a missing splitter and a rear wing hanging by one
 *    bolt each change these numbers differently; that is the whole point of
 *    simulating the parts separately.
 */

export const RHO = 1.225;

export interface AeroDamage {
  /** 0…1, front bodywork and splitter. */
  front: number;
  /** 0…1, rear wing. */
  rear: number;
  /** 0…1, floor and diffuser. */
  floor: number;
}

export const NO_AERO_DAMAGE: AeroDamage = { front: 0, rear: 0, floor: 0 };

export interface AeroConstants {
  /** N per (m/s)². */
  downforceK: number;
  dragK: number;
  /** Static aero balance: fraction of downforce on the front axle. */
  balanceFront: number;
  frontalAreaM2: number;
  rideHeightFrontM: number;
}

export interface WakeSource {
  /** Distance to the car ahead, metres. */
  gapM: number;
  /** Lateral offset to the car ahead, metres (positive = to my left). */
  offsetM: number;
  /** Frontal area of the car ahead, m². */
  areaM2: number;
}

export interface AeroState {
  speedMs: number;
  /** Body slip angle, radians. Positive = nose to the left of the velocity. */
  yawRad: number;
  /** Ride height at the front axle, metres. */
  rideHeightM: number;
  /** Simulation time, seconds; drives the dirty-air buffet. */
  timeS: number;
  damage: AeroDamage;
  ahead?: WakeSource | null;
}

export interface AeroResult {
  downforceN: number;
  dragN: number;
  /** Fraction of downforce carried by the front axle, 0…1. */
  balanceFront: number;
  /** Aerodynamic side force, + to the car's left, N. */
  sideForceN: number;
  /** How deep in someone's wake we are, 0 (clean air) … 1. */
  wake: number;
  /** Extra drag and lost downforce from damage, for the HUD. */
  damageDragN: number;
  damageDownforceN: number;
}

export function aeroConstants(car: CarSpec, setup: CarSetup): AeroConstants {
  const v200 = 200 / 3.6;
  const wingFactor = 0.72 + (1.24 - 0.72) * clamp(setup.rearWing / 10, 0, 1);
  const rideFactor = 1.05 + (0.93 - 1.05) * clamp((setup.rideFrontMm - 40) / 110, 0, 1);
  const downforceKg = car.aero.downforceKgAt200 * wingFactor * rideFactor;
  return {
    downforceK: (downforceKg * 9.81) / (v200 * v200),
    dragK: 0.5 * RHO * car.aero.dragCoefficient * lerp(1.0, 1.14, clamp(setup.rearWing / 10, 0, 1)) * car.aero.frontalAreaM2,
    balanceFront: car.aero.balanceFrontPct / 100,
    frontalAreaM2: car.aero.frontalAreaM2,
    rideHeightFrontM: setup.rideFrontMm / 1000,
  };
}

/**
 * How much of the air ahead is still moving with you.
 *
 * `gapM` is bumper to bumper. The wake of a 2 m² car is worth about 8–10 car
 * lengths along the road and roughly one car width sideways; beyond ~40 m there
 * is nothing left worth modelling.
 */
export function wakeStrength(gapM: number, offsetM: number, areaM2: number): number {
  if (!Number.isFinite(gapM) || gapM < 0) return 0;
  const along = Math.exp(-gapM / 22);
  const sigma = 2.2;
  const across = Math.exp(-(offsetM * offsetM) / (2 * sigma * sigma));
  const size = clamp(areaM2 / 2.1, 0.55, 1.35);
  return clamp(along * across * size * 0.92, 0, 0.92);
}

export function computeAero(constants: AeroConstants, state: AeroState): AeroResult {
  const speed = Math.max(0, state.speedMs);
  const q = 0.5 * RHO * speed * speed;
  const yaw = state.yawRad;
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const damage = state.damage;

  const wake = state.ahead ? wakeStrength(state.ahead.gapM, state.ahead.offsetM, state.ahead.areaM2) : 0;

  // --- downforce -----------------------------------------------------------
  // Yaw: cos² of the effective incidence, which is a decent fit to published
  // GT3 data and, more importantly, behaves correctly at zero.
  const yawLoss = 1 - 1.35 * sinYaw * sinYaw;
  // Ground effect: the floor works better the closer it is to the road.
  const reference = Math.max(0.02, constants.rideHeightFrontM);
  const groundEffect = clamp(1 + 0.5 * (1 - state.rideHeightM / reference), 0.72, 1.28);
  // Damage: a front end that has been into a wall does not seal the floor and
  // does not feed the rear wing cleanly.
  const frontLoss = 1 - 0.62 * damage.front;
  const rearLoss = 1 - 0.6 * damage.rear;
  const floorLoss = 1 - 0.45 * damage.floor;
  const baseDownforce = constants.downforceK * speed * speed;
  const cleanDownforce = baseDownforce * yawLoss * groundEffect;
  const downforceN = cleanDownforce * (1 - 0.18 * wake) * (0.55 * frontLoss + 0.45 * rearLoss) * (0.7 + 0.3 * floorLoss);

  // --- drag ----------------------------------------------------------------
  const induced = 1 + 1.15 * sinYaw * sinYaw;
  const damageDrag = 1 + 0.85 * damage.front + 1.15 * damage.rear + 0.6 * damage.floor;
  const dragN = constants.dragK * speed * speed * induced * damageDrag * (1 - 0.42 * wake);

  // --- balance -------------------------------------------------------------
  // The wake robs the front axle first: the front wing is in the dirty air of
  // the car ahead, the rear wing is in cleaner air higher up.
  const balanceFront = clamp(
    constants.balanceFront * frontLoss - 0.2 * wake + 0.06 * damage.rear - 0.06 * damage.floor,
    0.2,
    0.72,
  );

  // --- side force and dirty-air buffet -------------------------------------
  // A car at a yaw angle is a wing pointed sideways. Coefficient chosen so that
  // 5° of slip at 200 km/h is worth a few hundred newtons — enough to feel,
  // not enough to drive the car by itself.
  const sideCoefficient = 1.35 * sinYaw * Math.abs(cosYaw);
  let sideForceN = q * constants.frontalAreaM2 * sideCoefficient;
  if (wake > 0.02) {
    // Turbulence buffets the car; deterministic in simulation time.
    sideForceN += q * constants.frontalAreaM2 * 0.11 * wake * Math.sin(state.timeS * 7.3) * Math.cos(state.timeS * 2.1);
  }
  // Damage shifts the centre of pressure and puts a constant trim on the car.
  sideForceN += q * constants.frontalAreaM2 * 0.05 * (damage.front - damage.rear);

  const cleanDrag = constants.dragK * speed * speed;
  const cleanBase = constants.downforceK * speed * speed;
  return {
    downforceN,
    dragN,
    balanceFront,
    sideForceN,
    wake,
    damageDragN: Math.max(0, dragN - cleanDrag),
    damageDownforceN: Math.max(0, cleanBase - downforceN),
  };
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** A car that carries this much aero damage has lost this much top speed. */
export function aeroTopSpeedFactor(damage: AeroDamage): number {
  return 1 - 0.09 * damage.front - 0.16 * damage.rear - 0.04 * damage.floor;
}
