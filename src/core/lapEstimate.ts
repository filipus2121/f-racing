import type { CarSpec, TrackGeometry } from './types';

/**
 * Quasi-steady-state lap simulation.
 *
 * This is the same family of model used to size gearboxes, fuel loads and
 * stint lengths in real engineering: for every point on the centreline we work
 * out the fastest speed the car can carry, then run a forward (acceleration)
 * and backward (braking) pass until they agree. It ignores transient tyre
 * behaviour — the real physics core will do that — but it is dimensionally
 * honest: mass, grip, downforce, power and drag all come from the car spec.
 *
 * It gives the menu a believable lap time and, more usefully, the energy a lap
 * actually consumes, which is what fuel planning needs.
 */

const G = 9.81;
const RHO = 1.225;
const ROLLING_COEFF = 0.014;
/** Fraction of the car's weight on the driven axle (drive layout dependent). */
const DRIVE_SHARE = { rwd: 0.56, fwd: 0.6, awd: 0.98 } as const;
const BRAKE_SHARE = 0.92;

export interface LapSimResult {
  lapTimeS: number;
  vMaxMs: number;
  vMinMs: number;
  averageSpeedMs: number;
  /** Mechanical work delivered to the road over the lap, joules. */
  energyJ: number;
  /** Fraction of the lap spent at full throttle. */
  fullThrottlePct: number;
}

const cache = new Map<string, LapSimResult>();

export function simulateLap(car: CarSpec, track: TrackGeometry, gripMultiplier = 1): LapSimResult {
  const key = `${car.id}:${track.spec.id}:${gripMultiplier.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const samples = track.samples;
  const n = samples.length;
  const ds = track.lengthM / n;
  const mass = car.massKg + car.driverMassKg;

  // Downforce as N per (m/s)^2 from the quoted figure at 200 km/h.
  const v200 = 200 / 3.6;
  const downforceK = (car.aero.downforceKgAt200 * G) / (v200 * v200);
  const dragK = 0.5 * RHO * car.aero.dragCoefficient * car.aero.frontalAreaM2;
  const rollingForce = ROLLING_COEFF * mass * G;
  const maxPowerW = car.engine.peakPowerKw * 1000 * 0.92;
  const mu = car.tyre.peakMu * gripMultiplier;
  const driveShare = DRIVE_SHARE[car.drivetrain];

  const normalForce = (v: number) => mass * G + downforceK * v * v;
  const cornerLimit = (curvature: number): number => {
    const kappa = Math.max(Math.abs(curvature), 1e-5);
    // mu * N / m = v^2 * kappa  →  solve for v, accounting for downforce.
    const denom = kappa - (mu * downforceK) / mass;
    if (denom <= 0) return 120; // downforce grows faster than the corner needs
    return Math.sqrt((mu * mass * G) / (mass * denom));
  };

  // Terminal speed: bisect the power balance P = (drag + rolling) · v.
  let lo = 5;
  let hi = (car.topSpeedKph / 3.6) * 1.15;
  for (let i = 0; i < 60; i++) {
    const v = (lo + hi) / 2;
    const required = (dragK * v * v + rollingForce) * v;
    if (required < maxPowerW) lo = v;
    else hi = v;
  }
  const vTop = Math.min(lo, car.topSpeedKph / 3.6);

  const limits = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    limits[i] = Math.min(vTop, cornerLimit(samples[i]!.curvature));
  }

  const accel = (v: number): number => {
    const grip = (mu * normalForce(v) * driveShare) / mass;
    const powerLimited = maxPowerW / (mass * Math.max(v, 1));
    return Math.max(0, Math.min(grip, powerLimited) - (dragK * v * v + rollingForce) / mass);
  };
  const brake = (v: number): number => (mu * normalForce(v) * BRAKE_SHARE) / mass + (dragK * v * v) / mass;

  const speed = new Float64Array(n).fill(vTop);

  // Iterate forward/backward passes until the profile is consistent.
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < n; i++) {
      const prev = speed[(i - 1 + n) % n]!;
      const v = Math.sqrt(Math.max(0, prev * prev + 2 * accel(prev) * ds));
      speed[i] = Math.min(limits[i]!, v);
    }
    for (let k = 0; k < n; k++) {
      const i = (n - 1 - k + n) % n;
      const next = speed[(i + 1) % n]!;
      const v = Math.sqrt(Math.max(0, next * next + 2 * brake(next) * ds));
      speed[i] = Math.min(speed[i]!, v);
    }
    // A lap is closed: enforce the same constraint across the start line.
    const wrapV = Math.sqrt(Math.max(0, speed[n - 1]! ** 2 + 2 * accel(speed[n - 1]!) * ds));
    speed[0] = Math.min(speed[0]!, wrapV);
  }

  let time = 0;
  let energy = 0;
  let fullThrottle = 0;
  let vMax = 0;
  let vMin = Infinity;
  for (let i = 0; i < n; i++) {
    const v = Math.max(speed[i]!, 5);
    time += ds / v;
    vMax = Math.max(vMax, v);
    vMin = Math.min(vMin, v);
    // Propulsive work only exists while the driver is on the throttle, i.e.
    // when the car is accelerating through this segment.
    const next = speed[(i + 1) % n]!;
    const traction = Math.min(maxPowerW / v, mu * normalForce(v) * driveShare);
    if (next >= v - 0.01) {
      energy += traction * ds;
      fullThrottle += ds;
    }
  }

  const result: LapSimResult = {
    lapTimeS: time,
    vMaxMs: vMax,
    vMinMs: Number.isFinite(vMin) ? vMin : 0,
    averageSpeedMs: track.lengthM / time,
    energyJ: energy,
    fullThrottlePct: (fullThrottle / track.lengthM) * 100,
  };
  cache.set(key, result);
  return result;
}
