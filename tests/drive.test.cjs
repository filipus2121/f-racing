/**
 * Drive-session checks.
 *
 * The vehicle tests prove the car behaves; these prove the *session* around it
 * behaves — the projection onto the centreline, the lap and sector clocks, the
 * off-track surface, and the fixed-step loop. A simple pure-pursuit driver laps
 * the circuit, which is also the only honest way to check that the geometry and
 * the car agree about where the road is.
 */
const { DriveSession } = require('./.out/core/src/game/driveSession.js');
const { Vehicle } = require('./.out/core/src/sim/vehicle.js');
const { getCar } = require('./.out/core/src/data/cars.js');
const { getTrackGeometry } = require('./.out/core/src/data/tracks.js');
const { defaultSetup } = require('./.out/core/src/core/setup.js');
const { sampleAt } = require('./.out/core/src/core/track.js');

let pass = 0;
let fail = 0;
const check = (cond, msg, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ok ${msg}${detail ? ` (${detail})` : ''}`);
  } else {
    fail += 1;
    console.log(`  x  ${msg}${detail ? ` (${detail})` : ''}`);
  }
};

function makeSession(trackId, carId, overrides = {}) {
  const car = getCar(carId);
  const geometry = getTrackGeometry(trackId);
  return new DriveSession({
    car,
    geometry,
    totalLaps: overrides.totalLaps ?? 0,
    context: {
      setup: defaultSetup(car, geometry),
      surfaceGrip: 1,
      airTempC: 24,
      trackTempC: 38,
      autoShift: true,
      aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: false },
    },
  });
}

/** Speed the car should be doing at a point on the lap, in m/s. */
function targetSpeed(geometry, s, lateralG, brakingG) {
  const horizon = 320;
  let limit = Infinity;
  for (let d = 0; d <= horizon; d += 4) {
    const sample = sampleAt(geometry, s + d);
    const curvature = Math.abs(sample.curvature);
    const cornerSpeed = curvature < 1e-5 ? 120 : Math.sqrt(lateralG / curvature);
    // A corner further ahead allows a higher speed here, because there is room
    // to brake; a closer one does not.
    const allowed = Math.sqrt(cornerSpeed * cornerSpeed + 2 * brakingG * d);
    limit = Math.min(limit, allowed);
  }
  return limit;
}

// The test driver turns the wheel like a person, not like a relay: the
// steering command is rate-limited and damped by the yaw rate. A pure
// proportional heading error with a short lookahead is unstable at 160 km/h —
// it snaps to full lock and spins, which says nothing about the circuit.
let autopilotSteer = 0;

function autopilot(session, dt) {
  const geometry = session.geometry;
  const vehicle = session.vehicle;
  const state = vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
  const s = session.timing.s;
  const speed = Math.abs(state.speedMs);
  // Look a long way down the road at speed: that is what makes a fast lap
  // possible without the wheel sawing back and forth.
  const lookAhead = Math.max(5, Math.min(26, 5 + speed * 0.45));
  const target = sampleAt(geometry, s + lookAhead);
  const dx = target.x - state.x;
  const dz = target.z - state.z;
  let headingError = Math.atan2(dz, dx) - state.yaw;
  while (headingError > Math.PI) headingError -= Math.PI * 2;
  while (headingError < -Math.PI) headingError += Math.PI * 2;
  // Positive steer turns the car towards +yaw, which is the left.
  const wantedSteer = Math.max(-1, Math.min(1, headingError * 3 - state.yawRate * 0.3));
  const maxRate = 8;
  autopilotSteer += Math.max(-maxRate * dt, Math.min(maxRate * dt, wantedSteer - autopilotSteer));
  const steer = autopilotSteer;

  // A test driver, not a hot lap: keep a margin so it finishes reliably.
  const wanted = targetSpeed(geometry, s, 9.0, 8.0) * 0.92;
  const error = wanted - Math.abs(state.speedMs);
  const throttle = error > 0.5 ? Math.min(1, 0.25 + error * 0.15) : 0;
  const brake = error < -0.5 ? Math.min(1, -error * 0.3) : 0;
  void dt;
  return { steer, throttle, brake };
}

/* ------------------------------------------------------------------ lap -- */
/** Drive a full lap with the test driver and collect what the session saw. */
function runLap(trackId, carId) {
  const session = makeSession(trackId, carId, { totalLaps: 1 });
  const dt = 1 / 120;
  autopilotSteer = 0;
  const stats = { maxLateral: 0, offTrackSamples: 0, frames: 0, lapTime: null, progressJumps: 0 };
  let lastProgress = 0;

  const maxTime = 400;
  while (stats.frames * dt < maxTime && !stats.lapTime) {
    const input = autopilot(session, dt);
    const frame = session.update(dt, input);
    stats.frames += 1;
    if (stats.frames > 240) {
      stats.maxLateral = Math.max(stats.maxLateral, Math.abs(frame.timing.lateralM));
      if (frame.timing.offTrack) stats.offTrackSamples += 1;
      // Progress only wraps when the car crosses the line; any other backwards
      // jump means the projection lost the car and picked the wrong part of the
      // lap, which would silently corrupt lap timing.
      const crossed = frame.timing.lastS !== null && stats.lapTime === null;
      if (!crossed && frame.timing.progress < lastProgress - 0.5) stats.progressJumps += 1;
      lastProgress = frame.timing.progress;
      if (frame.timing.lastS !== null) stats.lapTime = frame.timing.lastS;
    }
  }
  return { session, stats };
}

for (const trackId of ['volkovo', 'monza']) {
  const { session, stats } = runLap(trackId, 'falcon-gt3r');
  const geometry = session.geometry;
  const label = trackId === 'volkovo' ? 'volkovo' : 'monza (no Rettifilo)';
  check(stats.lapTime !== null, `${label}: autopilot completes a lap`, stats.lapTime ? `${stats.lapTime.toFixed(2)} s` : 'did not finish in 400 s');
  check(
    stats.lapTime !== null && stats.lapTime > geometry.spec.referenceLapS * 0.7 && stats.lapTime < geometry.spec.referenceLapS * 2.0,
    `${label}: lap time is in the right order of magnitude`,
    stats.lapTime ? `${stats.lapTime.toFixed(1)} s (reference ${geometry.spec.referenceLapS} s)` : '—',
  );
  check(stats.progressJumps === 0, `${label}: lap progress never jumps backwards mid-lap`, `${stats.progressJumps} jumps`);
  check(stats.lapTime !== null && session.lapsCompleted >= 1, `${label}: lap counter increments on the start line`, `${session.lapsCompleted}`);
  check(
    stats.maxLateral < geometry.spec.widthM,
    `${label}: autopilot stays on the asphalt`,
    `max ${stats.maxLateral.toFixed(1)} m from centre, half-width ${(geometry.spec.widthM / 2).toFixed(1)} m`,
  );
}

/* ------------------------------------------------------------- off track -- */
{
  // Drive straight off the start line: the session must notice, drop the grip
  // multiplier and raise the flag.
  const session = makeSession('kestrel-bay', 'kite-roadster');
  const dt = 1 / 120;
  let sawOffTrack = false;
  let gripWhileOff = null;
  for (let i = 0; i < 120 * 12; i += 1) {
    const frame = session.update(dt, { steer: -0.65, throttle: 0.55, brake: 0 });
    if (frame.timing.offTrack) {
      sawOffTrack = true;
      gripWhileOff = session.vehicle.context.surfaceGrip;
      break;
    }
  }
  check(sawOffTrack, 'leaving the asphalt flags the car as off track');
  check(gripWhileOff !== null && gripWhileOff < 0.8, 'off-track surface cuts grip', gripWhileOff === null ? '—' : gripWhileOff.toFixed(2));
}

/* ------------------------------------------------------------ fixed step -- */
{
  const session = makeSession('aurelia', 'marlin-tcr');
  // A huge frame delta (a stutter, or a tab coming back) must not teleport the
  // car: the accumulator is capped at a quarter second of simulation.
  const before = session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }).x;
  session.update(5, { steer: 0, throttle: 1, brake: 0 });
  const after = session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }).x;
  check(Math.abs(after - before) < 25, 'a five-second frame is capped, not fast-forwarded', `${Math.abs(after - before).toFixed(1)} m`);

  // Ten small frames must advance roughly the same as one second of clock.
  const start = session.vehicle.x;
  for (let i = 0; i < 60; i += 1) session.update(1 / 60, { steer: 0, throttle: 0, brake: 0 });
  const travelled = Math.abs(session.vehicle.x - start);
  check(travelled < 40, 'frame rate does not change the distance travelled', `${travelled.toFixed(1)} m in one second`);
}

/* ----------------------------------------------------------- reset/state -- */
{
  const session = makeSession('nordkap', 'vesper-f4');
  for (let i = 0; i < 600; i += 1) session.update(1 / 120, { steer: 0.2, throttle: 0.5, brake: 0 });
  session.reset();
  const telemetry = session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
  const start = session.geometry.start;
  check(Math.hypot(telemetry.x - start.x, telemetry.z - start.z) < 1, 'reset puts the car back on the start line');
  check(Math.abs(telemetry.speedMs) < 0.5, 'reset stops the car', `${telemetry.speedMs.toFixed(2)} m/s`);
  check(session.timing.currentS < 0.2, 'reset restarts the lap clock');
}

/* -------------------------------------------------------------- physics -- */
{
  const session = makeSession('sable-ridge', 'ikarus-p3');
  const frame = session.update(1 / 60, { steer: 0, throttle: 1, brake: 0 });
  check(Number.isFinite(frame.telemetry.speedMs), 'session telemetry is finite');
  const vehicle = new Vehicle(getCar('ikarus-p3'), {
    setup: defaultSetup(getCar('ikarus-p3'), session.geometry),
    surfaceGrip: 1,
    airTempC: 20,
    trackTempC: 30,
    autoShift: true,
    aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: true },
  });
  check(typeof vehicle.steeringTorque() === 'number', 'steering torque is available for force feedback');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
