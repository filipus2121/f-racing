import type { CarSetup, CarSpec, TrackGeometry } from './types';

/**
 * Baseline setups. The car's spec gives the mechanical starting point; the
 * track adjusts only what a real engineer would adjust first: wing, ride
 * height and brake bias for the circuit's character.
 */
export function setupKey(carId: string, trackId: string): string {
  return `${carId}:${trackId}`;
}

export function defaultSetup(car: CarSpec, track: TrackGeometry): CarSetup {
  const longStraights = track.longestStraightM > 700;
  const tight = track.corners.some((c) => c.radiusM < 30);
  const baseWing = longStraights ? 3 : tight ? 7 : 5;
  const baseRide = car.classId === 'road' ? 130 : car.classId === 'formula4' ? 45 : 62;

  return {
    compound: car.tyre.compound,
    pressureFrontKpa: car.tyre.pressureColdKpa,
    pressureRearKpa: car.tyre.pressureColdKpa - 5,
    camberFrontDeg: car.classId === 'road' ? -1.2 : -3.2,
    camberRearDeg: car.classId === 'road' ? -1.5 : -2.4,
    arbFront: 5,
    arbRear: 4,
    springFrontNmm: car.classId === 'road' ? 32 : car.classId === 'gt3' ? 120 : 90,
    springRearNmm: car.classId === 'road' ? 28 : car.classId === 'gt3' ? 105 : 80,
    rideFrontMm: baseRide,
    rideRearMm: baseRide + 6,
    rearWing: baseWing,
    brakeBiasPct: car.brakes.biasFrontPct,
    diffPreload: 35,
    diffPowerLock: 55,
    diffCoastLock: 25,
    fuelL: Math.min(car.fuelCapacityL, Math.round(car.fuelCapacityL * 0.6)),
  };
}
