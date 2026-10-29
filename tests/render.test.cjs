/**
 * Track-mesh checks.
 *
 * These exist because of a bug that cost a whole playtest: every ribbon the
 * drive scene draws — asphalt, run-off, white edge lines — was wound face down.
 * Three.js culls back faces, so none of it rendered. The circuit was invisible:
 * you looked over the car and saw nothing but grass, and there was no error
 * anywhere, because from WebGL's point of view everything was working.
 *
 * So: every horizontal surface must face *up*, and it must contain no NaN (a
 * single NaN vertex silently kills a whole mesh the same way).
 */
const THREE = require('three');
const { buildKerbGeometry, buildChequerGeometry, buildTerrainGeometry, buildTrackRibbon, kerbRuns } = require('./.out/core/src/render/trackMesh.js');
const { getTrackGeometry } = require('./.out/core/src/data/tracks.js');
const { ChaseCamera } = require('./.out/core/src/render/chaseCamera.js');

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

/**
 * Classify every triangle by the way it faces. A track surface is horizontal,
 * so "up" and "down" are the only two meaningful answers; anything else means
 * the ribbon is twisted.
 */
function facing(geometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  let up = 0;
  let down = 0;
  let sideways = 0;
  let nan = 0;
  for (let t = 0; t < count; t += 3) {
    const i0 = index ? index.getX(t) : t;
    const i1 = index ? index.getX(t + 1) : t + 1;
    const i2 = index ? index.getX(t + 2) : t + 2;
    const ax = position.getX(i0), ay = position.getY(i0), az = position.getZ(i0);
    const bx = position.getX(i1), by = position.getY(i1), bz = position.getZ(i1);
    const cx = position.getX(i2), cy = position.getY(i2), cz = position.getZ(i2);
    if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) {
      nan += 1;
      continue;
    }
    // Same convention as THREE.BufferGeometry.computeVertexNormals.
    const cbx = cx - bx, cby = cy - by, cbz = cz - bz;
    const abx = ax - bx, aby = ay - by, abz = az - bz;
    const ny = cbz * abx - cbx * abz;
    const magnitude = Math.hypot(cby * abz - cbz * aby, ny, cbx * aby - cby * abx);
    if (magnitude < 1e-9) continue;
    const normalY = ny / magnitude;
    if (normalY > 0.1) up += 1;
    else if (normalY < -0.1) down += 1;
    else sideways += 1;
  }
  return { up, down, sideways, nan, triangles: Math.floor(count / 3) };
}

/* --------------------------------------------------------------- ribbons -- */
for (const trackId of ['monza', 'volkovo']) {
  const geometry = getTrackGeometry(trackId);
  const width = geometry.spec.widthM;
  const surfaces = {
    asphalt: buildTrackRibbon(geometry, { widthM: width, liftM: 0.05 }),
    'run-off left': buildTrackRibbon(geometry, { widthM: 8, offsetM: -(width / 2 + 6.2), liftM: 0.015 }),
    'run-off right': buildTrackRibbon(geometry, { widthM: 8, offsetM: width / 2 + 6.2, liftM: 0.015 }),
    'edge line left': buildTrackRibbon(geometry, { widthM: 0.34, offsetM: width / 2 - 0.34, liftM: 0.062 }),
    'edge line right': buildTrackRibbon(geometry, { widthM: 0.34, offsetM: -(width / 2 - 0.34), liftM: 0.062 }),
    kerbs: buildKerbGeometry(geometry, width),
    'start line': buildChequerGeometry(geometry, { widthM: width }),
  };

  for (const [name, surface] of Object.entries(surfaces)) {
    const result = facing(surface);
    check(
      result.triangles > 0 && result.down === 0 && result.sideways === 0 && result.nan === 0,
      `${trackId}: ${name} faces the sky`,
      `${result.up}/${result.triangles} up, ${result.down} down, ${result.sideways} sideways, ${result.nan} NaN`,
    );
  }
}

/* -------------------------------------------------------------- terrain -- */
{
  // The second half of the same playtest bug: a flat ground plane cannot hold a
  // circuit whose elevation profile runs ±6 m, because every downhill section
  // ends up under the grass. The terrain has to follow the road, face up, and
  // stay below it everywhere — otherwise you are looking at a green void.
  for (const trackId of ['monza', 'sable-ridge']) {
    const geometry = getTrackGeometry(trackId);
    const terrain = buildTerrainGeometry(geometry);
    const result = facing(terrain);
    check(
      result.down === 0 && result.sideways === 0 && result.nan === 0,
      `${trackId}: the ground faces the sky`,
      `${result.up}/${result.triangles} up, ${result.down} down, ${result.nan} NaN`,
    );

    // Drop a ray onto the ground from above the road, at points all the way
    // round the lap, and check the ground is below the asphalt.
    const mesh = new THREE.Mesh(terrain);
    const raycaster = new THREE.Raycaster();
    const asphalt = buildTrackRibbon(geometry, { widthM: geometry.spec.widthM, liftM: 0.05 }).getAttribute('position');
    let above = 0;
    let checkedSamples = 0;
    let worst = 0;
    for (let i = 0; i < asphalt.count; i += 61) {
      const x = asphalt.getX(i);
      const roadY = asphalt.getY(i);
      const z = asphalt.getZ(i);
      raycaster.set(new THREE.Vector3(x, roadY + 60, z), new THREE.Vector3(0, -1, 0));
      const hit = raycaster.intersectObject(mesh, false)[0];
      checkedSamples += 1;
      if (hit && hit.point.y > roadY - 0.02) {
        above += 1;
        worst = Math.max(worst, hit.point.y - roadY);
      }
    }
    check(above === 0, `${trackId}: the road is never buried under the ground`, `${above}/${checkedSamples} points, worst +${worst.toFixed(2)} m`);
  }
}

/* ------------------------------------------------------------- position -- */
{
  // The ribbon has to sit on the road, not at the origin: a ribbon built from
  // the wrong coordinate would pass the facing check and still be invisible.
  const geometry = getTrackGeometry('monza');
  const surface = buildTrackRibbon(geometry, { widthM: geometry.spec.widthM, liftM: 0.05 });
  const position = surface.getAttribute('position');
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < position.count; i++) {
    minX = Math.min(minX, position.getX(i));
    maxX = Math.max(maxX, position.getX(i));
    minY = Math.min(minY, position.getY(i));
    maxY = Math.max(maxY, position.getY(i));
  }
  check(
    Math.abs(minX - geometry.bounds.minX) < 10 && Math.abs(maxX - geometry.bounds.maxX) < 10,
    'the asphalt spans the track bounds',
    `x ${minX.toFixed(0)}…${maxX.toFixed(0)} vs track ${geometry.bounds.minX.toFixed(0)}…${geometry.bounds.maxX.toFixed(0)}`,
  );
  check(
    minY > -geometry.spec.elevationM - 5 && maxY < geometry.spec.elevationM + 5,
    'the asphalt sits at the track elevation',
    `y ${minY.toFixed(1)}…${maxY.toFixed(1)}`,
  );
}

/* ----------------------------------------------------------------- kerbs -- */
{
  const geometry = getTrackGeometry('monza');
  const runs = kerbRuns(geometry);
  check(runs.length === geometry.corners.length, 'every corner gets a kerb', `${runs.length} runs for ${geometry.corners.length} corners`);
  check(
    runs.every((run) => run.toS > run.fromS),
    'kerb runs are ordered along the lap',
  );
  // A corner that straddles the start line must not produce an inverted run.
  const wrapped = runs.filter((run) => run.fromS === 0);
  check(runs.every((run) => run.fromS >= 0 && run.toS <= geometry.lengthM), 'kerb runs stay inside the lap', `${wrapped.length} clamped at the start line`);
}

/* --------------------------------------------------------- chase camera -- */
{
  // The bug this exists for: the camera began at the world origin and
  // interpolated towards the car, so the start of a session was a flight over
  // grass with no road in view. It must be on the car from the very first frame.
  const car = { x: -335, z: 730, yaw: 0.4, elevationM: 4, speedMs: 0 };
  const camera = new ChaseCamera();
  camera.update(car, 1 / 60);
  const dx = camera.position.x - car.x;
  const dz = camera.position.z - car.z;
  const behind = Math.hypot(dx, dz);
  check(
    behind > 5 && behind < 9,
    'the chase camera starts on the car, not at the world origin',
    `${behind.toFixed(1)} m behind, at (${camera.position.x.toFixed(0)}, ${camera.position.y.toFixed(0)}, ${camera.position.z.toFixed(0)})`,
  );
  check(Math.abs(camera.position.y - (car.elevationM + ChaseCamera.MIN_HEIGHT_M)) < 0.5, 'the camera sits just above the road', `${camera.position.y.toFixed(1)} m, road ${car.elevationM} m`);
  check(Math.abs(camera.yaw - car.yaw) < 1e-6, 'the camera starts pointing the way the car does');

  // Reset teleports the car back to the start line: the camera must follow
  // instantly instead of flying across the circuit.
  const far = { x: 400, z: -200, yaw: 2.1, elevationM: -3, speedMs: 0 };
  camera.update(far, 1 / 60);
  const jump = Math.hypot(camera.position.x - far.x, camera.position.z - far.z);
  check(jump > 5 && jump < 9, 'a reset snaps the camera back to the car', `${jump.toFixed(1)} m behind`);
  check(Math.abs(camera.position.y - (far.elevationM + ChaseCamera.MIN_HEIGHT_M)) < 0.5, 'the camera follows the road height after a reset');

  // Normal driving must not snap: the camera lags the car's heading.
  const camera2 = new ChaseCamera();
  camera2.update({ x: 0, z: 0, yaw: 0, elevationM: 0, speedMs: 40 }, 1 / 60);
  const before = camera2.yaw;
  camera2.update({ x: 0, z: 0, yaw: 0.5, elevationM: 0, speedMs: 40 }, 1 / 60);
  check(camera2.yaw > before && camera2.yaw < 0.5, 'the camera eases towards the car heading instead of snapping', `${camera2.yaw.toFixed(3)} of 0.5 rad`);

  // Higher speed pulls the camera back, which is what sells speed.
  const slow = new ChaseCamera();
  slow.update({ x: 0, z: 0, yaw: 0, elevationM: 0, speedMs: 0 }, 1 / 60);
  const fast = new ChaseCamera();
  fast.update({ x: 0, z: 0, yaw: 0, elevationM: 0, speedMs: 80 }, 1 / 60);
  // Heading zero means "along +x", so the gap behind the car is on the x axis.
  const gapSlow = Math.abs(slow.position.x);
  const gapFast = Math.abs(fast.position.x);
  check(gapFast > gapSlow, 'the camera pulls back with speed', `${gapSlow.toFixed(1)} m → ${gapFast.toFixed(1)} m behind`);
}

/* ------------------------------------------------------- interface fit -- */
{
  // A CSS-only invariant, so it is checked as text. The shell is a fixed-height
  // grid whose middle row must scroll; if #app has no height, the percentage
  // height of .app-shell resolves to auto and the whole menu grows past the
  // window and is clipped by body { overflow: hidden } with no scrollbar.
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'styles', 'main.css'), 'utf8');
  const rule = (selector) => {
    const index = css.indexOf(`${selector} {`);
    if (index < 0) return '';
    return css.slice(index, css.indexOf('}', index));
  };
  const app = rule('#app');
  check(/height:\s*100%/.test(app), 'the application root has a height, so the shell can be bounded', app.replace(/\s+/g, ' ').trim());
  const shell = rule('.app-shell');
  check(/min-height:\s*0/.test(shell), 'the shell is allowed to be smaller than its content');
  const content = rule('.content');
  check(/overflow-y:\s*auto/.test(content) && /min-height:\s*0/.test(content), 'the content column scrolls instead of running off the screen');
  check(/@media \(max-height:\s*\d+px\)/.test(css), 'the layout compacts on short windows, it does not just clip');
}

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} CHECK(S) FAILED`);
process.exitCode = fail ? 1 : 0;
