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
  /*
   * This suite exists for the third and worst version of the invisible circuit.
   *
   * Round one: every ribbon was wound face down. Round two: the ground was a
   * heightfield plus a separate huge FLAT plane at its average height — and
   * 38–49 % of every lap lies below that average (34 m below on Sable Ridge),
   * so from above the plane was an opaque green sheet over half the circuit,
   * and dropping the camera under it made the world reappear. That is exactly
   * what "видно только снизу" describes.
   *
   * The invariant: the ground is ONE continuous surface, it starts at the edge
   * of the road and reaches the horizon, and nothing in it is ever above the
   * asphalt. The last part is checked by raycasting from above the road, which
   * sees any surface passing over it — a flat plane included.
   */
  let elevationBudget = 0;
  for (const trackId of ['monza', 'sable-ridge']) {
    const geometry = getTrackGeometry(trackId);
    const terrain = buildTerrainGeometry(geometry);
    elevationBudget += terrain.getAttribute('position').count;

    const result = facing(terrain);
    check(
      result.down === 0 && result.sideways === 0 && result.nan === 0,
      `${trackId}: the ground faces the sky`,
      `${result.up}/${result.triangles} up, ${result.down} down, ${result.nan} NaN`,
    );

    // It has to reach far enough that the horizon is ground, not sky, and be
    // one surface rather than a patch with a seam.
    const position = terrain.getAttribute('position');
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < position.count; i++) {
      minX = Math.min(minX, position.getX(i));
      maxX = Math.max(maxX, position.getX(i));
      minZ = Math.min(minZ, position.getZ(i));
      maxZ = Math.max(maxZ, position.getZ(i));
    }
    const reach = Math.min(maxX - minX, maxZ - minZ) / 2;
    check(reach > 2000, `${trackId}: the ground reaches the horizon`, `${(reach / 1000).toFixed(1)} km each way`);

    const mesh = new THREE.Mesh(terrain);
    const raycaster = new THREE.Raycaster();
    const asphalt = buildTrackRibbon(geometry, { widthM: geometry.spec.widthM, liftM: 0.05 }).getAttribute('position');

    // Nothing may pass over the road. Cast down from 120 m up, which catches
    // the asphalt itself as well as any stray plane above it.
    let buried = 0;
    let checkedPoints = 0;
    let worst = 0;
    for (let i = 0; i < asphalt.count; i += 61) {
      const x = asphalt.getX(i);
      const roadY = asphalt.getY(i);
      const z = asphalt.getZ(i);
      raycaster.set(new THREE.Vector3(x, roadY + 120, z), new THREE.Vector3(0, -1, 0));
      const hit = raycaster.intersectObject(mesh, false)[0];
      checkedPoints += 1;
      if (hit && hit.point.y > roadY - 0.02) {
        buried += 1;
        worst = Math.max(worst, hit.point.y - roadY);
      }
    }
    check(buried === 0, `${trackId}: no ground above the road, so no green sheet`, `${buried}/${checkedPoints} points, worst +${worst.toFixed(2)} m`);

    // And from the driver's eye the road ahead must be visible: a terrain
    // surface between the camera and the next corner is the same bug seen from
    // the inside.
    const step = geometry.samples[1].s - geometry.samples[0].s;
    const at = (s) => geometry.samples[Math.round((((s % geometry.lengthM) + geometry.lengthM) % geometry.lengthM) / step) % geometry.samples.length];
    let hidden = 0;
    let sampled = 0;
    for (let s = 0; s < geometry.lengthM; s += 120) {
      const car = at(s);
      const camera = new THREE.Vector3(
        car.x - Math.cos(car.heading) * 6.6,
        car.elevationM + 2.75,
        -car.z + Math.sin(car.heading) * 6.6,
      );
      let occluded = 0;
      for (const ahead of [40, 70, 100]) {
        const target = at(s + ahead);
        const point = new THREE.Vector3(target.x, target.elevationM + 0.1, -target.z);
        const direction = point.clone().sub(camera);
        const length = direction.length();
        raycaster.set(camera, direction.normalize());
        raycaster.far = length - 1;
        if (raycaster.intersectObject(mesh, false)[0]) occluded += 1;
      }
      sampled += 1;
      if (occluded >= 2) hidden += 1;
    }
    check(hidden === 0, `${trackId}: the road ahead is visible from the driving camera`, `${hidden}/${sampled} points blocked`);
  }
  check(elevationBudget < 120000, 'the ground stays cheap enough to load instantly', `${elevationBudget} vertices for two circuits`);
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
