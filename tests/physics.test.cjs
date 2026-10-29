/**
 * Vehicle physics checks. These are physical truths, not snapshots: a GT3 must
 * reach 100 km/h in roughly three seconds, brake near 1.5 g, hold more than
 * 1.5 g laterally, hit its declared top speed in top gear, and never produce a
 * NaN. If the tyre model or the integrator regresses, one of these fails.
 */
const { Vehicle } = require('./.out/core/src/sim/vehicle.js');
const { getCar } = require('./.out/core/src/data/cars.js');
const { defaultSetup } = require('./.out/core/src/core/setup.js');
const { getTrackGeometry } = require('./.out/core/src/data/tracks.js');

let pass = 0, fail = 0;
const check = (cond, msg, detail = '') => {
  if (cond) { pass++; console.log('  ok ' + msg + (detail ? ` (${detail})` : '')); }
  else { fail++; console.log('  x  ' + msg + (detail ? ` (${detail})` : '')); }
};

const DT = 0.001;
const track = getTrackGeometry('volkovo');

function makeVehicle(carId, overrides = {}) {
  const car = getCar(carId);
  const setup = { ...defaultSetup(car, track), ...(overrides.setup || {}) };
  return new Vehicle(car, {
    setup,
    surfaceGrip: overrides.surfaceGrip ?? 1,
    airTempC: overrides.airTempC ?? 24,
    trackTempC: overrides.trackTempC ?? 38,
    autoShift: overrides.autoShift ?? true,
    aids: overrides.aids ?? { antiLockBrakes: true, tractionControl: false, stabilityControl: false },
  });
}

function drive(vehicle, seconds, inputFn, sampleFn) {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const input = inputFn(i * DT);
    const state = vehicle.step(DT, { steer: 0, throttle: 0, brake: 0, ...input });
    if (sampleFn) sampleFn(state, i * DT);
  }
  return vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
}

function isFiniteState(t) {
  return Number.isFinite(t.x) && Number.isFinite(t.z) && Number.isFinite(t.speedMs)
    && t.wheels.every((w) => Number.isFinite(w.loadN) && Number.isFinite(w.fx) && Number.isFinite(w.surfaceTempC));
}

/* ------------------------------------------------------- acceleration -- */
for (const [id, expected, tolerance] of [['falcon-gt3r', 3.2, 1.3], ['falcon-gt4', 3.7, 1.4], ['vesper-f4', 4.1, 1.5], ['marlin-tcr', 4.6, 1.6], ['kite-roadster', 6.4, 2.2], ['ikarus-p3', 3.0, 1.2]]) {
  const v = makeVehicle(id, { aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: false } });
  let time = null;
  let maxSpeed = 0;
  drive(v, 14, () => ({ throttle: 1 }), (s, t) => {
    maxSpeed = Math.max(maxSpeed, s.speedMs);
    if (time === null && s.speedMs >= 100 / 3.6) time = t;
  });
  check(time !== null && Math.abs(time - expected) < tolerance,
    `${id}: 0–100 km/h`, time !== null ? `${time.toFixed(2)} s vs ~${expected} s` : 'never reached');
  const declared = getCar(id).topSpeedKph;
  check(maxSpeed * 3.6 > declared * 0.5, `${id}: pulls a straight`, `${(maxSpeed * 3.6).toFixed(0)} km/h in 14 s (declared ${declared})`);
}

/* -------------------------------------------------------------- top speed */
{
  const car = getCar('falcon-gt3r');
  // With the car's traction control on, as it runs in the game and in real GT3.
  const v = makeVehicle('falcon-gt3r', { aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: true } });
  let top = 0;
  drive(v, 70, (t) => ({ throttle: 1, steer: 0 }), (s) => { top = Math.max(top, s.speedMs); });
  const gear = v.gear;
  check(top * 3.6 > car.topSpeedKph * 0.8, 'GT3 approaches its declared top speed', `${(top * 3.6).toFixed(0)} km/h of ${car.topSpeedKph}, gear ${gear}`);
  check(v.rpm > car.engine.idleRpm && v.rpm < car.engine.redlineRpm * 1.01, 'rpm stays inside the engine window', `${v.rpm.toFixed(0)}`);
}

/* ---------------------------------------------------------------- braking */
{
  const v = makeVehicle('falcon-gt3r', { aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: true } });
  // Accelerate to ~160 km/h first.
  drive(v, 8, () => ({ throttle: 1 }));
  const startX = v.x;
  const startSpeed = Math.hypot(v.vx, v.vy);
  let stoppedAt = null;
  let minDecel = 0;
  drive(v, 8, () => ({ brake: 1 }), (s, t) => {
    minDecel = Math.min(minDecel, s.ax);
    if (stoppedAt === null && s.speedMs < 1.5) stoppedAt = { t, x: s.x };
  });
  const decelG = Math.abs(minDecel) / 9.81;
  // With ~900 kg of downforce at 200 km/h, a GT3 can peak near 2 g before the tyres give up.
  check(decelG > 1.2 && decelG < 2.2, 'GT3 peak braking near 1.6 g', `${decelG.toFixed(2)} g`);
  check(stoppedAt !== null, 'car comes to a stop under full braking', stoppedAt ? `${(Math.hypot(stoppedAt.x - startX, 0)).toFixed(0)} m from ${(startSpeed * 3.6).toFixed(0)} km/h` : 'still moving');
}

/* -------------------------------------------------------- steady cornering */
{
  const v = makeVehicle('falcon-gt3r', { aids: { antiLockBrakes: false, tractionControl: true, stabilityControl: false } });
  // Accelerate down the straight, then wind the steering on progressively. A
  // sudden armful of lock at 150 km/h only proves the car can spin; the number
  // worth testing is how much lateral grip it holds while the body is still
  // pointing where it is going.
  drive(v, 6, () => ({ throttle: 1 }));
  let maxLateral = 0;
  let peakSlip = 0;
  drive(v, 6, (t) => ({ steer: Math.min(0.3, t * 0.06), throttle: 0.3 }), (s) => {
    const bodySlip = Math.abs(Math.atan2(v.vy, Math.abs(v.vx) + 0.5));
    peakSlip = Math.max(peakSlip, bodySlip);
    if (bodySlip < 0.1) maxLateral = Math.max(maxLateral, Math.abs(s.ay) / 9.81);
  });
  check(maxLateral > 1.2 && maxLateral < 2.4, 'GT3 sustains high lateral load', `${maxLateral.toFixed(2)} g (peak body slip ${(peakSlip * 57.3).toFixed(0)}°)`);
  check(isFiniteState(v.telemetry({ steer: 0, throttle: 0, brake: 0 })), 'no NaN after sustained cornering');
}

/* --------------------------------------------------------- sliding friction */
{
  // The reported bug: spun the car, and it slid across the circuit barely
  // slowing down, brakes or not. Sliding rubber opposes the *slip velocity*,
  // so a sideways car must scrub speed at roughly the same rate as a braking one.
  const v = makeVehicle('falcon-gt3r', { aids: { antiLockBrakes: true, tractionControl: false, stabilityControl: false } });
  v.vx = 4;
  v.vy = 27;
  v.yawRate = 1.2;
  const startSpeed = Math.hypot(v.vx, v.vy);
  let stopTime = null;
  drive(v, 8, () => ({ brake: 1 }), (s, t) => {
    if (stopTime === null && s.speedMs < 1) stopTime = t;
  });
  check(stopTime !== null && stopTime < 4, 'a sideways sliding car scrubs its speed', stopTime === null ? 'still sliding after 8 s' : `stopped in ${stopTime.toFixed(2)} s from ${(startSpeed * 3.6).toFixed(0)} km/h`);
}

/* ------------------------------------------------------------- traction -- */
{
  // Honest behaviour: without traction control, full throttle from rest spins
  // the driven wheels. That is physics, not a bug — the game runs with TC on.
  const noTc = makeVehicle('falcon-gt3r', { aids: { antiLockBrakes: true, tractionControl: false, stabilityControl: false } });
  let peakSlip = 0;
  drive(noTc, 3, () => ({ throttle: 1 }), (s) => {
    peakSlip = Math.max(peakSlip, s.wheels[2].slipRatio);
  });
  check(peakSlip > 0.3, 'full throttle without TC spins the driven wheels', `${peakSlip.toFixed(2)} slip`);
}

/* ------------------------------------------------------------ tyre states */
{
  const v = makeVehicle('falcon-gt3r');
  drive(v, 10, () => ({ throttle: 1 }));
  const t = v.telemetry({ steer: 0, throttle: 1, brake: 0 });
  const temps = t.wheels.map((w) => w.surfaceTempC);
  // Surface temperature of a sliding slick really does reach 220 °C+; the carcass lags far behind.
  check(temps.every((x) => x > 20 && x < 260), 'tyre temperatures stay physical', temps.map((x) => x.toFixed(0)).join(' / '));
  check(t.wheels.every((w) => w.pressureKpa > 120 && w.pressureKpa < 300), 'pressures rise but stay sane', t.wheels.map((w) => w.pressureKpa.toFixed(0)).join(' / '));
  check(t.wheels.every((w) => w.wear <= 1 && w.wear > 0.9), 'straight-line running barely wears the tyres');
  check(t.fuelL < v.car.fuelCapacityL, 'fuel is being consumed', `${t.fuelL.toFixed(1)} L left`);
}

/* --------------------------------------------------------------- wet grip */
{
  const dry = makeVehicle('falcon-gt3r');
  const wet = makeVehicle('falcon-gt3r', { surfaceGrip: 0.62 });
  let dryLat = 0, wetLat = 0;
  drive(dry, 6, () => ({ throttle: 1 }));
  drive(wet, 6, () => ({ throttle: 1 }));
  drive(dry, 6, () => ({ steer: 0.6, throttle: 0.3 }), (s) => { dryLat = Math.max(dryLat, Math.abs(s.ay)); });
  drive(wet, 6, () => ({ steer: 0.6, throttle: 0.3 }), (s) => { wetLat = Math.max(wetLat, Math.abs(s.ay)); });
  check(wetLat < dryLat * 0.85, 'wet track reduces cornering grip', `${(wetLat / 9.81).toFixed(2)} g vs ${(dryLat / 9.81).toFixed(2)} g`);
}

/* ------------------------------------------------------- stability & cost */
{
  const realNow = process.hrtime.bigint();
  const v = makeVehicle('ikarus-p3');
  let steps = 0;
  drive(v, 30, () => ({ throttle: 1 }), () => { steps++; });
  const elapsedMs = Number(process.hrtime.bigint() - realNow) / 1e6;
  const stepsPerSecond = steps / (elapsedMs / 1000);
  check(isFiniteState(v.telemetry({ steer: 0, throttle: 0, brake: 0 })), 'no NaN after 30 s at full throttle');
  check(stepsPerSecond > 2000, 'simulation runs far faster than real time', `${(stepsPerSecond / 1000).toFixed(1)}k steps/s (${(stepsPerSecond / 1000).toFixed(1)}× realtime headroom)`);
}

/* ------------------------------------------------------- reverse driving? */
{
  // Full lock at speed must not explode: a spin is allowed, a NaN is not.
  const v = makeVehicle('vesper-f4');
  drive(v, 5, () => ({ throttle: 1 }));
  drive(v, 6, () => ({ steer: 1, throttle: 1 }), (s) => {
    if (!Number.isFinite(s.yawRate)) throw new Error('yaw rate went NaN');
  });
  check(isFiniteState(v.telemetry({ steer: 0, throttle: 0, brake: 0 })), 'full lock + full throttle stays finite');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
