/**
 * Software rasteriser for a chase-camera frame. There is no WebGL in this
 * sandbox, so a raycast/raster probe is the only way to actually *look* at what
 * the driving scene builds. Renders flat-shaded triangles into a z-buffer and
 * writes a PNG (via Pillow) for the docs.
 *
 *   npm test                                      # builds tests/.out first
 *   node scripts/render-frame.cjs monza 1090 docs/drive-view.png --speed=58
 *
 * Optional flags: --speed=<m/s> (camera pull-back and FOV), --height=<m> and
 * --dist=<m> (extra elevation and distance, for overview shots), and
 * DEBUG_PIXEL=x,y to ask which mesh owns a pixel.
 */
const THREE = require('three');
// Render in plain sRGB: this probe is for the eye, not for colour science.
THREE.ColorManagement.enabled = false;
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'tests', '.out', 'core', 'src');
const { buildTerrainGeometry, buildTrackRibbon, buildKerbGeometry, toRenderZ } = require(path.join(OUT, 'render', 'trackMesh.js'));
const { buildTrackDressing } = require(path.join(OUT, 'render', 'trackDressing.js'));
const { getTrackGeometry } = require(path.join(OUT, 'data', 'tracks.js'));

const [trackId = 'monza', sArg = '900', outFile = 'docs/drive-view.png'] = process.argv.slice(2);
const speed = Number((process.argv.find((a) => a.startsWith('--speed=')) || '--speed=45').slice(8));
const heightBoost = Number((process.argv.find((a) => a.startsWith('--height=')) || '--height=0').slice(9));
const distBoost = Number((process.argv.find((a) => a.startsWith('--dist=')) || '--dist=0').slice(7));

const WIDTH = 720;
const HEIGHT = 405;

const geometry = getTrackGeometry(trackId);
const width = geometry.spec.widthM;
const halfWidth = width / 2;

const scene = [];
const colour = new THREE.Color();

const add = (mesh, hex, opts = {}) => {
  const material = { hex, shade: opts.shade ?? 1 };
  scene.push({ mesh, material });
};

/* --------------------------------------------------------------- surfaces -- */
add(new THREE.Mesh(buildTerrainGeometry(geometry), new THREE.MeshBasicMaterial()), 0x5b7444);
add(new THREE.Mesh(buildTrackRibbon(geometry, { widthM: width, liftM: 0.05 }), new THREE.MeshBasicMaterial()), 0x5a5f66);
for (const side of [-1, 1]) {
  add(
    new THREE.Mesh(buildTrackRibbon(geometry, { widthM: 8, offsetM: side * (halfWidth + 2.2 + 4), liftM: 0.015 }), new THREE.MeshBasicMaterial()),
    0x76786e,
  );
  add(
    new THREE.Mesh(buildTrackRibbon(geometry, { widthM: 0.34, offsetM: side * (halfWidth - 0.34), liftM: 0.062 }), new THREE.MeshBasicMaterial()),
    0xf3f6f9,
  );
}
add(new THREE.Mesh(buildKerbGeometry(geometry, width), new THREE.MeshBasicMaterial({ vertexColors: true })), 0xd23a2a, { shade: 1.15 });

/* ---------------------------------------------------------------- dressing -- */
const dressing = buildTrackDressing(geometry);
const palette = {
  'gravel-trap': 0xc2ad81,
  'armco-rail': 0xa9b3bd,
  'armco-posts': 0x9099a3,
  'tyre-wall': 0x1b1d21,
  buildings: 0xe4e7ea,
  'garage-doors': 0x2a2e34,
  'flag-poles': 0xd7dbe0,
  flags: 0xffcc22,
  cones: 0xe8622a,
  grandstand: 0x8d97a3,
  gantry: 0x2b2f35,
  'start-lights': 0xd93b2b,
  'trees-conifer': 0x24452c,
  'trees-broadleaf': 0x3d5c30,
  'tree-trunks': 0x3a2c1f,
};
dressing.group.traverse((object) => {
  if (!object.isMesh && !object.isInstancedMesh) return;
  const hex = palette[object.name] ?? 0x808080;
  if (object.isInstancedMesh) {
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < object.count; i += 1) {
      object.getMatrixAt(i, matrix);
      const clone = new THREE.Mesh(object.geometry, new THREE.MeshBasicMaterial());
      clone.matrixAutoUpdate = false;
      clone.matrix.copy(matrix);
      clone.matrixWorldNeedsUpdate = true;
      add(clone, hex);
    }
  } else {
    add(object, hex);
  }
});
console.log('dressing', dressing.counts, 'meshes', scene.length);

/* ------------------------------------------------------------------ camera -- */
const step = geometry.samples[1].s - geometry.samples[0].s;
const index = Math.round(Number(sArg) / step) % geometry.samples.length;
const sample = geometry.samples[index];
const chaseDistance = 6.6 + 0.05 * speed + distBoost;
const chaseHeight = 2.75 + 0.011 * speed + heightBoost;
const heading = sample.heading;
const nx = -Math.sin(heading);
const nz = Math.cos(heading);
const eye = new THREE.Vector3(
  sample.x - Math.cos(heading) * chaseDistance,
  sample.elevationM + chaseHeight,
  toRenderZ(sample.z - Math.sin(heading) * chaseDistance),
);
const target = new THREE.Vector3(
  sample.x + Math.cos(heading) * 12 + nx * 0,
  sample.elevationM + 1.2,
  toRenderZ(sample.z + Math.sin(heading) * 12),
);
const fov = (62 + Math.min(14, 0.26 * speed)) * (Math.PI / 180);
const camera = new THREE.PerspectiveCamera((fov * 180) / Math.PI, WIDTH / HEIGHT, 0.1, 4000);
camera.position.copy(eye);
camera.lookAt(target);
camera.updateMatrixWorld(true);
const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

/* --------------------------------------------------------------- rasterise -- */
const depth = new Float32Array(WIDTH * HEIGHT).fill(Infinity);
const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 3);
const skyTop = new THREE.Color(0x8fb6d8);
const skyBottom = new THREE.Color(0xd9e6ef);
for (let y = 0; y < HEIGHT; y += 1) {
  const mix = skyBottom.clone().lerp(skyTop, y / HEIGHT);
  for (let x = 0; x < WIDTH; x += 1) {
    const i = (y * WIDTH + x) * 3;
    pixels[i] = mix.r * 255;
    pixels[i + 1] = mix.g * 255;
    pixels[i + 2] = mix.b * 255;
  }
}
const light = new THREE.Vector3(0.45, 0.82, 0.35).normalize();
let currentMaterial = null;
const fogColor = new THREE.Color(0xcfe0ea);
const fogNear = 250;
const fogFar = 2200;

const a = new THREE.Vector3();
const b = new THREE.Vector3();
const c = new THREE.Vector3();
const ab = new THREE.Vector3();
const ac = new THREE.Vector3();
const normal = new THREE.Vector3();
const pa = new THREE.Vector4();
const pb = new THREE.Vector4();
const pc = new THREE.Vector4();


/** Sutherland-Hodgman against the camera-space near plane (z <= -near). */
function clipNear(polygon, near) {
  const out = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const current = polygon[i];
    const next = polygon[(i + 1) % polygon.length];
    const currentInside = current.z <= -near;
    const nextInside = next.z <= -near;
    if (currentInside) out.push(current);
    if (currentInside !== nextInside) {
      const t = (-near - current.z) / (next.z - current.z);
      out.push(new THREE.Vector3(
        current.x + (next.x - current.x) * t,
        current.y + (next.y - current.y) * t,
        current.z + (next.z - current.z) * t,
      ));
    }
  }
  return out;
}

let triangles = 0;
const owners = new Array(WIDTH * HEIGHT).fill(null);

function rasterise(ax, ay, za, bx, by, zb, cx, cy, zc, r, g, bl, fr, fg, fb, fog) {
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const maxX = Math.min(WIDTH - 1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const maxY = Math.min(HEIGHT - 1, Math.ceil(Math.max(ay, by, cy)));
  if (minX > maxX || minY > maxY) return;
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-6) return;
  for (let y = minY; y <= maxY; y += 1) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5;
      const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
      if (w0 < 0) continue;
      const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
      if (w1 < 0) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < 0) continue;
      const z = w0 * za + w1 * zb + w2 * zc;
      const offset = y * WIDTH + x;
      if (z >= depth[offset]) continue;
      depth[offset] = z;
      owners[offset] = currentMaterial;
      const i = offset * 3;
      pixels[i] = r + (fr - r) * fog;
      pixels[i + 1] = g + (fg - g) * fog;
      pixels[i + 2] = bl + (fb - bl) * fog;
    }
  }
}

for (const { mesh, material } of scene) {
  const position = mesh.geometry.getAttribute('position');
  const index_ = mesh.geometry.getIndex();
  const matrix = mesh.matrixAutoUpdate === false ? mesh.matrix : mesh.matrixWorld;
  const count = index_ ? index_.count : position.count;
  const base = new THREE.Color(material.hex);
  currentMaterial = { ...material, name: mesh.name || 'mesh' };
  for (let t = 0; t < count; t += 3) {
    const i0 = index_ ? index_.getX(t) : t;
    const i1 = index_ ? index_.getX(t + 1) : t + 1;
    const i2 = index_ ? index_.getX(t + 2) : t + 2;
    a.fromBufferAttribute(position, i0).applyMatrix4(matrix);
    b.fromBufferAttribute(position, i1).applyMatrix4(matrix);
    c.fromBufferAttribute(position, i2).applyMatrix4(matrix);

    normal.subVectors(b, a).cross(ab.subVectors(c, a)).normalize();
    if (!Number.isFinite(normal.x)) continue;
    // Flat shading with a two-sided normal: back faces still get a colour.
    let lambert = normal.dot(light);
    if (lambert < 0) lambert = -lambert * 0.55;

    // Clip against the near plane in view space. Without this, any triangle
    // with a vertex behind the camera is dropped whole, and the ground right
    // under the car leaves a hole.
    const viewA = a.clone().applyMatrix4(camera.matrixWorldInverse);
    const viewB = b.clone().applyMatrix4(camera.matrixWorldInverse);
    const viewC = c.clone().applyMatrix4(camera.matrixWorldInverse);
    const clipped = clipNear([viewA, viewB, viewC], 0.25);
    if (clipped.length < 3) continue;
    const projected = clipped.map((point) => {
      const p = new THREE.Vector4(point.x, point.y, point.z, 1).applyMatrix4(camera.projectionMatrix);
      return {
        x: (p.x / p.w * 0.5 + 0.5) * WIDTH,
        y: (1 - (p.y / p.w * 0.5 + 0.5)) * HEIGHT,
        z: -point.z,
      };
    });

    const distance = projected.reduce((sum, p) => sum + p.z, 0) / projected.length;
    const fog = Math.min(1, Math.max(0, (distance - fogNear) / (fogFar - fogNear)));
    const shade = Math.min(1.25, 0.42 + 0.78 * lambert) * material.shade;
    const r = Math.min(255, base.r * 255 * shade);
    const g = Math.min(255, base.g * 255 * shade);
    const bl = Math.min(255, base.b * 255 * shade);
    const fr = fogColor.r * 255;
    const fg = fogColor.g * 255;
    const fb = fogColor.b * 255;

    for (let fan = 1; fan + 1 < projected.length; fan += 1) {
      const p0 = projected[0];
      const p1 = projected[fan];
      const p2 = projected[fan + 1];
      const ax = p0.x, ay = p0.y, za = p0.z;
      const bx = p1.x, by = p1.y, zb = p1.z;
      const cx = p2.x, cy = p2.y, zc = p2.z;
      rasterise(ax, ay, za, bx, by, zb, cx, cy, zc, r, g, bl, fr, fg, fb, fog);
    }
    triangles += 1;
    continue;

  }
}

/* ------------------------------------------------------------- PNG out -- */
const debugPixel = process.env.DEBUG_PIXEL;
if (debugPixel) {
  const [px, py] = debugPixel.split(',').map(Number);
  const offset = py * WIDTH + px;
  console.log('pixel', px, py, 'rgb', pixels[offset * 3], pixels[offset * 3 + 1], pixels[offset * 3 + 2], 'depth', depth[offset]);
  const owner = owners[offset];
  console.log('owner', owner ? `${owner.name} shade=${owner.shade.toFixed(2)} hex=${owner.hex.toString(16)}` : 'sky');
}

const zlib = require('node:zlib');

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  raw[y * (WIDTH * 3 + 1)] = 0;
  Buffer.from(pixels.buffer, y * WIDTH * 3, WIDTH * 3).copy(raw, y * (WIDTH * 3 + 1) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(WIDTH, 0);
ihdr.writeUInt32BE(HEIGHT, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, png);
console.log('wrote', outFile, `${WIDTH}x${HEIGHT}`, `${(png.length / 1024).toFixed(0)} kB`, 'triangles', triangles);
