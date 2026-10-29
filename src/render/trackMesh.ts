import * as THREE from 'three';
import type { TrackGeometry, TrackSample } from '../core/types';

/* ------------------------------------------------------------ geometry -- */

/**
 * The simulation works in a plane where a positive yaw turns towards +z, which
 * is the car's left. Three.js is right-handed with y up, so a positive yaw
 * there turns towards the *right* of the screen. Mirroring z fixes it once,
 * here and in DriveScene, instead of flipping signs all over the physics.
 */
export const toRenderZ = (z: number): number => -z;

/** Unit normal of the centreline, pointing to the car's left. */
export function sampleNormal(sample: TrackSample): { nx: number; nz: number } {
  return { nx: -Math.sin(sample.heading), nz: Math.cos(sample.heading) };
}

export interface RibbonOptions {
  widthM: number;
  /** Vertical offset so the ribbon does not z-fight with the ground. */
  liftM?: number;
  /** Lateral offset of the ribbon centre from the centreline, metres (+left). */
  offsetM?: number;
  /** Only build the ribbon between these lap distances (metres). */
  fromS?: number;
  toS?: number;
}

function sampleRange(samples: TrackSample[], fromS: number | undefined, toS: number | undefined): TrackSample[] {
  if (fromS === undefined && toS === undefined) return samples;
  const from = fromS ?? -Infinity;
  const to = toS ?? Infinity;
  return samples.filter((sample) => sample.s >= from && sample.s <= to);
}

/**
 * Build a track ribbon from the centreline samples. Elevation is carried through
 * so the circuit reads as a real ribbon of asphalt rather than a flat decal, and
 * the UVs run along the lap so a repeating surface texture can be dropped on.
 *
 * The same builder draws the asphalt, the run-off, the white edge lines and the
 * start/finish line: they are all a strip of constant width at some lateral
 * offset, and having one implementation means they can never disagree about
 * where the edge of the road is.
 */
export function buildTrackRibbon(geometry: TrackGeometry, options: RibbonOptions): THREE.BufferGeometry {
  const samples = sampleRange(geometry.samples, options.fromS, options.toS);
  const half = options.widthM / 2;
  const offset = options.offsetM ?? 0;
  const lift = options.liftM ?? 0.02;
  const count = samples.length;
  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const sample = samples[i]!;
    const { nx, nz } = sampleNormal(sample);
    const y = sample.elevationM + lift;
    const centreX = sample.x + nx * offset;
    const centreZ = sample.z + nz * offset;
    positions[i * 6 + 0] = centreX + nx * half;
    positions[i * 6 + 1] = y;
    positions[i * 6 + 2] = toRenderZ(centreZ + nz * half);
    positions[i * 6 + 3] = centreX - nx * half;
    positions[i * 6 + 4] = y;
    positions[i * 6 + 5] = toRenderZ(centreZ - nz * half);
    uvs[i * 4 + 0] = 0;
    uvs[i * 4 + 1] = sample.s / 8;
    uvs[i * 4 + 2] = 1;
    uvs[i * 4 + 3] = sample.s / 8;
  }
  for (let i = 0; i + 1 < count; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = (i + 1) * 2;
    const d = (i + 1) * 2 + 1;
    indices.push(a, c, b, b, c, d);
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  buffer.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}

/* ----------------------------------------------------------------- kerbs -- */

export interface KerbRun {
  fromS: number;
  toS: number;
}

/**
 * Lap-distance ranges where kerbs belong: the entry, apex and exit of every
 * detected corner, extended a little because a kerb starts before the corner
 * proper (where the car is already turning in) and runs past the exit.
 */
export function kerbRuns(geometry: TrackGeometry, leadInM = 14, runOutM = 22): KerbRun[] {
  return geometry.corners.map((corner) => {
    const start = corner.startS - leadInM;
    const rawEnd = corner.endS + runOutM;
    // A corner that straddles the start line needs two runs, but the ribbon
    // builder works on a single range, so clamp rather than wrap.
    if (rawEnd > geometry.lengthM) {
      return start < 0 ? { fromS: 0, toS: geometry.lengthM } : { fromS: start, toS: geometry.lengthM };
    }
    return { fromS: Math.max(0, start), toS: rawEnd };
  });
}

/**
 * Kerbs as one vertex-coloured mesh: red and white blocks two metres long.
 *
 * Alternating *geometry* rather than a texture means the kerb still reads at
 * 200 km/h, where a striped texture turns into a grey smear — and the stripes
 * are what tell the driver how fast the kerb is arriving.
 */
export function buildKerbGeometry(
  geometry: TrackGeometry,
  trackWidthM: number,
  options: { widthM?: number; liftM?: number; blockM?: number } = {},
): THREE.BufferGeometry {
  const kerbWidth = options.widthM ?? 1.15;
  const lift = options.liftM ?? 0.045;
  const block = options.blockM ?? 2.2;
  const runs = kerbRuns(geometry);

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const red = new THREE.Color(0xd8402f);
  const white = new THREE.Color(0xf1f4f7);
  let vertex = 0;

  const emitQuad = (samples: TrackSample[], side: 1 | -1, colour: THREE.Color): void => {
    if (samples.length < 2) return;
    const base = vertex;
    for (const sample of samples) {
      const { nx, nz } = sampleNormal(sample);
      const inner = (trackWidthM / 2 - 0.05) * side;
      const outer = (trackWidthM / 2 + kerbWidth) * side;
      const y = sample.elevationM + lift;
      positions.push(
        sample.x + nx * inner, y, toRenderZ(sample.z + nz * inner),
        sample.x + nx * outer, y, toRenderZ(sample.z + nz * outer),
      );
      colors.push(colour.r, colour.g, colour.b, colour.r, colour.g, colour.b);
    }
    for (let i = 0; i + 1 < samples.length; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      if (side > 0) indices.push(a, c, b, b, c, d);
      else indices.push(a, b, c, b, d, c);
    }
    vertex += samples.length * 2;
  };

  for (const run of runs) {
    const inRun = geometry.samples.filter((sample) => sample.s >= run.fromS && sample.s <= run.toS);
    if (inRun.length < 2) continue;
    const first = inRun[0]!.s;
    for (let blockIndex = 0; ; blockIndex++) {
      const from = first + blockIndex * block;
      const to = from + block;
      if (from >= run.toS) break;
      const slice = inRun.filter((sample) => sample.s >= from && sample.s <= Math.min(to, run.toS));
      if (slice.length < 2) continue;
      const colour = blockIndex % 2 === 0 ? red : white;
      emitQuad(slice, 1, colour);
      emitQuad(slice, -1, colour);
    }
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  buffer.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}

/* -------------------------------------------------------------- textures -- */

/**
 * Start/finish line as geometry: real alternating squares laid across the
 * track. A texture would need its own UV projection and would still blur into
 * grey at speed; squares built from the centreline normal always sit square to
 * the road.
 */
export function buildChequerGeometry(
  geometry: TrackGeometry,
  options: { widthM: number; depthM?: number; columns?: number; rows?: number; liftM?: number },
): THREE.BufferGeometry {
  const depth = options.depthM ?? 1.4;
  const columns = options.columns ?? 12;
  const rows = options.rows ?? 3;
  const lift = options.liftM ?? 0.066;
  const width = options.widthM;
  const start = geometry.start;
  const { nx, nz } = sampleNormal(start);
  const fx = Math.cos(start.heading);
  const fz = Math.sin(start.heading);

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const light = new THREE.Color(0xf4f7fa);
  const dark = new THREE.Color(0x14161a);

  const point = (along: number, across: number): [number, number, number] => [
    start.x + fx * along + nx * across,
    start.elevationM + lift,
    toRenderZ(start.z + fz * along + nz * across),
  ];

  for (let column = 0; column < columns; column++) {
    const acrossFrom = (column / columns) * width - width / 2;
    const acrossTo = ((column + 1) / columns) * width - width / 2;
    for (let row = 0; row < rows; row++) {
      const alongFrom = (row / rows) * depth - depth / 2;
      const alongTo = ((row + 1) / rows) * depth - depth / 2;
      const colour = (column + row) % 2 === 0 ? light : dark;
      const base = positions.length / 3;
      for (const [along, across] of [
        [alongFrom, acrossFrom],
        [alongFrom, acrossTo],
        [alongTo, acrossFrom],
        [alongTo, acrossTo],
      ] as Array<[number, number]>) {
        positions.push(...point(along, across));
        colors.push(colour.r, colour.g, colour.b);
      }
      // Counter-clockwise seen from above, so the strip faces the sky (and the
      // chase camera) instead of being culled as a back face.
      indices.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
    }
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  buffer.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}

/**
 * Mown grass. Alternating bands are not decoration: they are the only thing at
 * eye level that gives a sense of speed on a straight, and they make the edges
 * of the circuit obvious from the cockpit.
 */
export function makeGrassTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#4e6b3a';
  context.fillRect(0, 0, size, size);
  for (let band = 0; band < 8; band++) {
    context.fillStyle = band % 2 === 0 ? '#54723d' : '#496335';
    context.fillRect(0, band * (size / 8), size, size / 8);
  }
  // A little noise so the bands do not look like a printed pattern.
  context.globalAlpha = 0.12;
  for (let i = 0; i < 2600; i++) {
    context.fillStyle = i % 2 === 0 ? '#7d9a5c' : '#33471f';
    const x = Math.random() * size;
    const y = Math.random() * size;
    context.fillRect(x, y, 2, 2);
  }
  context.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(48, 48);
  texture.anisotropy = 8;
  return texture;
}

/** A braking distance board: white face, black numerals. */
export function makeBoardTexture(text: string, accent = '#e23b2e'): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const width = 256;
  const height = 160;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#f5f7fa';
  context.fillRect(0, 0, width, height);
  context.fillStyle = accent;
  context.fillRect(0, 0, width, 18);
  context.fillStyle = '#10141a';
  context.font = 'bold 104px system-ui, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, width / 2, height / 2 + 8);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}
