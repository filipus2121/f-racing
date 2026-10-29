import * as THREE from 'three';
import type { TrackGeometry, TrackSample } from '../core/types';
import {
  buildTrackRibbon,
  prepareTerrain,
  sampleNormal,
  terrainHeightAt,
  toRenderZ,
  type TerrainField,
} from './trackMesh';

/**
 * Trackside furniture.
 *
 * A circuit is not a ribbon of asphalt in a field. What tells a driver where the
 * edge of the world is — and what makes a lap feel like a lap — is everything
 * bolted to the ground beside it: gravel traps where a mistake is punished,
 * Armco that decides whether that mistake ends in a wall, marshal posts with
 * flags, a pit lane with a wall and garages, grandstands.
 *
 * Everything here is generated from the centreline and the terrain height
 * function, so it works for any circuit the data file describes and can never
 * float above the grass or sink into it. Repeated objects are instanced: the
 * whole dressing of a 5.7 km circuit costs a couple of dozen draw calls.
 *
 * Layout, measured from the centreline (metres):
 *
 *     0 … halfWidth                        asphalt
 *     +2.2 … +10.2                         grey run-off (built by DriveScene)
 *     +10.4 … +19.4                        gravel trap, outside of corners only
 *     +19.6                                tyre wall, at the back of the gravel
 *     +21                                  Armco, both sides, all lap
 *     +24.2                                cones at the marshal posts
 *     +26                                  marshal posts, behind the Armco
 *     +30 … +44                            grandstands
 *     +34                                  pit lane furniture (pit straight only)
 *     +45 and beyond                       trees
 */
export interface DressingCounts {
  gravelTraps: number;
  barrierMeters: number;
  barrierPosts: number;
  tyreStacks: number;
  marshalPosts: number;
  grandstands: number;
  grandstandSeats: number;
  pitBuildings: number;
  pitWallPanels: number;
  trees: number;
  cones: number;
  gantryLights: number;
}

export interface TrackDressing {
  group: THREE.Group;
  counts: DressingCounts;
}

/* --------------------------------------------------------------- helpers -- */

/** Deterministic noise so a circuit is dressed identically every session. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedFromId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** The centreline sample nearest a lap distance, wrapped. */
function sampleAt(geometry: TrackGeometry, s: number): TrackSample {
  const step = geometry.samples[1]!.s - geometry.samples[0]!.s;
  const count = geometry.samples.length;
  const index = ((Math.round(s / step) % count) + count) % count;
  return geometry.samples[index]!;
}

interface Placement {
  x: number;
  z: number;
  renderX: number;
  renderZ: number;
  groundY: number;
  heading: number;
}

function placement(field: TerrainField, s: number, lateral: number): Placement {
  const sample = sampleAt(field.geometry, s);
  const { nx, nz } = sampleNormal(sample);
  const x = sample.x + nx * lateral;
  const z = sample.z + nz * lateral;
  return {
    x,
    z,
    renderX: x,
    renderZ: toRenderZ(z),
    groundY: terrainHeightAt(field, x, z),
    heading: sample.heading,
  };
}

/** Distance from a world point to the nearest centreline sample. */
export function clearanceToTrack(geometry: TrackGeometry, x: number, z: number): number {
  let best = Infinity;
  for (const sample of geometry.samples) {
    const dx = sample.x - x;
    const dz = sample.z - z;
    const d = dx * dx + dz * dz;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/** Lap ranges, split when the requested range crosses the start line. */
function splitRange(geometry: TrackGeometry, from: number, to: number): Array<[number, number]> {
  const L = geometry.lengthM;
  const wrapped = (to - from) % L;
  const span = ((wrapped % L) + L) % L;
  if (span < 1e-6) return [[0, L]];
  const pieces: Array<[number, number]> = [];
  let start = ((from % L) + L) % L;
  let remaining = span;
  while (remaining > 0) {
    const chunk = Math.min(remaining, L - start);
    if (chunk > 1e-6) pieces.push([start, start + chunk]);
    remaining -= chunk;
    start = 0;
  }
  return pieces;
}

/* --------------------------------------------------------------- batches -- */

/** One instanced mesh per template; each object is a position, yaw and scale. */
class InstanceBatch {
  private readonly matrices: THREE.Matrix4[] = [];
  private readonly positions: THREE.Vector3[] = [];
  private readonly dummy = new THREE.Object3D();

  constructor(private readonly template: THREE.BufferGeometry) {}

  get size(): number {
    return this.matrices.length;
  }

  add(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): void {
    this.dummy.position.set(x, y, z);
    this.dummy.rotation.set(0, yaw, 0);
    this.dummy.scale.set(sx, sy, sz);
    this.dummy.updateMatrix();
    this.matrices.push(this.dummy.matrix.clone());
    this.positions.push(new THREE.Vector3(x, y, z));
  }

  /** Instances placed without a tree-style scale, used for matching trunks. */
  forEachPosition(visit: (position: THREE.Vector3, index: number) => void): void {
    this.positions.forEach(visit);
  }

  build(material: THREE.Material, name: string, castShadow = true): THREE.InstancedMesh | null {
    if (this.matrices.length === 0) return null;
    const mesh = new THREE.InstancedMesh(this.template, material, this.matrices.length);
    this.matrices.forEach((matrix, index) => mesh.setMatrixAt(index, matrix));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // one mesh spans the whole circuit
    return mesh;
  }
}

/* ------------------------------------------------------------- materials -- */

function gravelTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#b9a276';
  context.fillRect(0, 0, size, size);
  // Pebbles: the whole point of a gravel trap is that it looks like one.
  for (let i = 0; i < 1800; i += 1) {
    const shade = 90 + Math.floor(Math.random() * 90);
    context.fillStyle = `rgb(${shade + 40},${shade + 26},${shade - 6})`;
    context.fillRect(Math.random() * size, Math.random() * size, 2, 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(4, 4);
  texture.anisotropy = 8;
  return texture;
}

/* ----------------------------------------------------- barrier geometry -- */

/**
 * A vertical strip of Armco following the track at a constant lateral offset.
 * The bottom edge follows the *terrain*, not the road, because a barrier that
 * hovers over a dip is worse than no barrier at all. Double-sided so the back of
 * the rail is never invisible when the camera looks outward over a corner.
 */
export function buildBarrierGeometry(
  field: TerrainField,
  offsetM: number,
  heightM = 0.62,
): THREE.BufferGeometry {
  const { geometry } = field;
  const samples = geometry.samples;
  const positions = new Float32Array(samples.length * 2 * 3);
  const uvs = new Float32Array(samples.length * 2 * 2);
  const indices: number[] = [];
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!;
    const { nx, nz } = sampleNormal(sample);
    const x = sample.x + nx * offsetM;
    const z = sample.z + nz * offsetM;
    const base = terrainHeightAt(field, x, z);
    positions[i * 6 + 0] = x;
    positions[i * 6 + 1] = base;
    positions[i * 6 + 2] = toRenderZ(z);
    positions[i * 6 + 3] = x;
    positions[i * 6 + 4] = base + heightM;
    positions[i * 6 + 5] = toRenderZ(z);
    uvs[i * 4 + 0] = sample.s / 4;
    uvs[i * 4 + 1] = 0;
    uvs[i * 4 + 2] = sample.s / 4;
    uvs[i * 4 + 3] = 1;
  }
  for (let i = 0; i + 1 < samples.length; i += 1) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = (i + 1) * 2;
    const d = (i + 1) * 2 + 1;
    indices.push(a, b, c, b, d, c);
  }
  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  buffer.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}

/* ------------------------------------------------------------- the build -- */

export function buildTrackDressing(geometry: TrackGeometry): TrackDressing {
  const field = prepareTerrain(geometry);
  const halfWidth = geometry.spec.widthM / 2;
  const random = mulberry32(seedFromId(geometry.spec.id));
  const group = new THREE.Group();
  group.name = 'track-dressing';
  const L = geometry.lengthM;

  const counts: DressingCounts = {
    gravelTraps: 0,
    barrierMeters: 0,
    barrierPosts: 0,
    tyreStacks: 0,
    marshalPosts: 0,
    grandstands: 0,
    grandstandSeats: 0,
    pitBuildings: 0,
    pitWallPanels: 0,
    trees: 0,
    cones: 0,
    gantryLights: 0,
  };

  /* --------------------------------------------------------- gravel traps -- */
  // Only on the outside of corners: that is where a car leaves the road. Fast
  // corners get a long trap, slow ones a short one; the tightest hairpins keep
  // their grass because a car there is doing 60 km/h, not 250.
  const gravelRanges: Array<{ from: number; to: number; side: number }> = [];
  for (const corner of geometry.corners) {
    if (corner.radiusM < 42) continue;
    const outside = corner.direction === 'left' ? -1 : 1;
    const budget = Math.min(150, 60 + corner.radiusM * 0.6);
    gravelRanges.push({
      from: corner.startS - 20,
      to: Math.min(corner.endS + budget * 0.4, corner.startS + budget),
      side: outside,
    });
  }

  const gravelMap = gravelTexture();
  const gravelMaterial = new THREE.MeshStandardMaterial({
    color: gravelMap ? 0xffffff : 0xc2ad81,
    map: gravelMap,
    roughness: 1,
    metalness: 0,
  });
  const gravelGroup = new THREE.Group();
  gravelGroup.name = 'gravel-traps';
  for (const range of gravelRanges) {
    for (const [from, to] of splitRange(geometry, range.from, range.to)) {
      if (to - from < 12) continue;
      const surface = new THREE.Mesh(
        buildTrackRibbon(geometry, {
          widthM: 9,
          offsetM: range.side * (halfWidth + 10.4 + 4.5),
          liftM: 0.045,
          fromS: from,
          toS: to,
        }),
        gravelMaterial,
      );
      surface.name = 'gravel-trap';
      surface.receiveShadow = true;
      gravelGroup.add(surface);
      counts.gravelTraps += 1;
    }
  }
  group.add(gravelGroup);

  /* ------------------------------------------------------------- Armco ----- */
  const barrierMaterial = new THREE.MeshStandardMaterial({
    color: 0xa9b3bd,
    roughness: 0.55,
    metalness: 0.65,
    side: THREE.DoubleSide,
  });
  const barrierOffset = halfWidth + 21;
  const barriers = new THREE.Group();
  barriers.name = 'armco';
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(buildBarrierGeometry(field, side * barrierOffset, 0.62), barrierMaterial);
    rail.name = 'armco-rail';
    rail.castShadow = true;
    rail.receiveShadow = true;
    barriers.add(rail);
  }
  counts.barrierMeters = Math.round(L * 2);
  group.add(barriers);

  const postBatch = new InstanceBatch(new THREE.BoxGeometry(0.14, 1, 0.14));
  const postMaterial = new THREE.MeshStandardMaterial({ color: 0x9099a3, roughness: 0.7, metalness: 0.4 });
  for (let s = 0; s < L; s += 4) {
    for (const side of [-1, 1]) {
      const point = placement(field, s, side * barrierOffset);
      postBatch.add(point.renderX, point.groundY + 0.44, point.renderZ, point.heading, 1, 0.95, 1);
      counts.barrierPosts += 1;
    }
  }

  /* ---------------------------------------------------------- tyre walls --- */
  const tyreBatch = new InstanceBatch(new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10));
  const tyreMaterial = new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.95 });
  // Behind every gravel trap: the thing that stops a car that has run out of
  // road. Three tyres high, as at a real club circuit.
  for (const range of gravelRanges) {
    for (const [from, to] of splitRange(geometry, range.from, range.to)) {
      for (let s = from + 4; s <= to - 2; s += 1.6) {
        const point = placement(field, s, range.side * (halfWidth + 19.6));
        for (let level = 0; level < 3; level += 1) {
          tyreBatch.add(point.renderX, point.groundY + 0.13 + level * 0.23, point.renderZ, 0, 1, 1, 1);
          counts.tyreStacks += 1;
        }
      }
    }
  }

  /* --------------------------------------------------------- marshal posts - */
  const hutBatch = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));
  const hutMaterial = new THREE.MeshStandardMaterial({ color: 0xe4e7ea, roughness: 0.8 });
  const doorBatch = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));
  const doorMaterial = new THREE.MeshStandardMaterial({ color: 0x2a2e34, roughness: 0.7 });
  const poleBatch = new InstanceBatch(new THREE.CylinderGeometry(0.05, 0.05, 1, 6));
  const poleMaterial = new THREE.MeshStandardMaterial({ color: 0xd7dbe0, roughness: 0.5, metalness: 0.5 });
  const flagBatch = new InstanceBatch(new THREE.PlaneGeometry(1, 1));
  const flagMaterial = new THREE.MeshStandardMaterial({
    color: 0xffcc22,
    roughness: 0.9,
    side: THREE.DoubleSide,
    emissive: 0x241c00,
  });
  const coneBatch = new InstanceBatch(new THREE.ConeGeometry(0.22, 0.62, 8).translate(0, 0.31, 0));

  const marshalStepM = 210;
  for (let s = 90, index = 0; s < L - 40; s += marshalStepM, index += 1) {
    const side = index % 2 === 0 ? -1 : 1;
    const point = placement(field, s, side * (halfWidth + 26));
    const yaw = point.heading + (side === 1 ? 0 : Math.PI);
    // Hut, roof, base slab, flag pole, flag.
    hutBatch.add(point.renderX, point.groundY + 1.05, point.renderZ, yaw, 2.4, 2.1, 2.0);
    hutBatch.add(point.renderX, point.groundY + 2.25, point.renderZ, yaw, 2.9, 0.22, 2.5);
    hutBatch.add(point.renderX, point.groundY + 0.12, point.renderZ, yaw, 3.0, 0.24, 2.6);
    poleBatch.add(point.renderX, point.groundY + 2.6, point.renderZ, 0, 1, 3.2, 1);
    flagBatch.add(point.renderX + 0.35, point.groundY + 3.6, point.renderZ, yaw, 1.0, 0.7, 1);
    counts.marshalPosts += 1;

    // Cones by the post: small, but the eye reads them as "people work here",
    // which is exactly what an empty green field is missing.
    for (let cone = 0; cone < 3; cone += 1) {
      const conePoint = placement(field, s + cone * 1.4, side * (halfWidth + 24.2));
      coneBatch.add(conePoint.renderX, conePoint.groundY, conePoint.renderZ, 0, 1, 1, 1);
      counts.cones += 1;
    }
  }

  /* ------------------------------------------------------------ pit lane -- */
  // The pit lane runs the length of the main straight, on the inside of the last
  // corner, separated from the racing surface by a wall with a gap every panel.
  const firstCorner = geometry.corners.reduce((best, corner) => (corner.startS < best ? corner.startS : best), L);
  const pitSide = -1;
  const pitStart = L - 140;
  const pitEnd = Math.min(firstCorner - 70, 320);
  if (pitEnd > 120) {
    const pitMaterial = new THREE.MeshStandardMaterial({ color: 0x43474d, roughness: 0.92 });
    const pitGroup = new THREE.Group();
    pitGroup.name = 'pit-lane';
    for (const [from, to] of splitRange(geometry, pitStart, pitEnd)) {
      if (to - from < 10) continue;
      const surface = new THREE.Mesh(
        buildTrackRibbon(geometry, {
          widthM: 8,
          offsetM: pitSide * (halfWidth + 3 + 4.6),
          liftM: 0.05,
          fromS: from,
          toS: to,
        }),
        pitMaterial,
      );
      surface.receiveShadow = true;
      pitGroup.add(surface);

      for (let s = from; s + 5 < to; s += 6) {
        const point = placement(field, s + 2.5, pitSide * (halfWidth + 3.1));
        hutBatch.add(point.renderX, point.groundY + 0.55, point.renderZ, point.heading, 5.4, 1.1, 0.35);
        counts.pitWallPanels += 1;
      }
    }

    // Garages behind the pit lane: one box per bay plus a flat roof.
    for (let s = 40; s < pitEnd - 10; s += 13) {
      const point = placement(field, s, pitSide * (halfWidth + 17));
      const yaw = point.heading + Math.PI; // the pit side is the right-hand side
      hutBatch.add(point.renderX, point.groundY + 2.6, point.renderZ, yaw, 11, 5.2, 8);
      hutBatch.add(point.renderX, point.groundY + 5.45, point.renderZ, yaw, 11.9, 0.5, 9);
      // A dark opening facing the pit lane: without it the garages are just
      // grey boxes and the pit straight reads as a warehouse car park.
      doorBatch.add(
        point.renderX + Math.sin(yaw) * 4.05,
        point.groundY + 2.2,
        point.renderZ + Math.cos(yaw) * 4.05,
        yaw,
        8.6,
        4.2,
        0.3,
      );
      counts.pitBuildings += 1;
    }
    // Control tower at the far end of the lane.
    const towerPoint = placement(field, pitEnd - 24, pitSide * (halfWidth + 19));
    hutBatch.add(towerPoint.renderX, towerPoint.groundY + 6.4, towerPoint.renderZ, towerPoint.heading, 6.5, 13, 6.5);
    hutBatch.add(towerPoint.renderX, towerPoint.groundY + 12.9, towerPoint.renderZ, towerPoint.heading, 8.2, 0.5, 8.2);
    counts.pitBuildings += 1;
    group.add(pitGroup);
  }

  /* --------------------------------------------------------- grandstands -- */
  const seatBatch = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));
  const seatMaterial = new THREE.MeshStandardMaterial({ color: 0x8d97a3, roughness: 0.85 });
  const seats: Array<{ s: number; side: number; lengthM: number }> = [
    // Main grandstand, opposite the pits, straddling the start line.
    { s: 30, side: 1, lengthM: 110 },
  ];
  // Second stand on the outside of the fastest corner, where the crowd actually
  // sees an overtake.
  const fastest = geometry.corners.reduce((best, corner) => (corner.radiusM > best.radiusM ? corner : best), geometry.corners[0]!);
  seats.push({
    s: (fastest.startS + fastest.endS) / 2,
    side: fastest.direction === 'left' ? -1 : 1,
    lengthM: 70,
  });

  for (const stand of seats) {
    const base = placement(field, stand.s, stand.side * (halfWidth + 33));
    // Local +z points at the track after this yaw, so the front row is the one
    // nearest the racing surface and the back rows climb away from it.
    const yaw = base.heading + (stand.side === 1 ? 0 : Math.PI);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const rows = 9;
    const rowDepth = 1.5;
    const rise = 0.55;
    for (let row = 0; row < rows; row += 1) {
      const z = -row * rowDepth;
      seatBatch.add(
        base.renderX + sin * z,
        base.groundY + 0.35 + row * rise,
        base.renderZ + cos * z,
        yaw,
        stand.lengthM,
        rise + 0.2,
        rowDepth * 0.96,
      );
      counts.grandstandSeats += 1;
    }
    // Back wall.
    const backZ = -(rows * rowDepth + 0.8);
    seatBatch.add(base.renderX + sin * backZ, base.groundY + 3.4, base.renderZ + cos * backZ, yaw, stand.lengthM, 7, 0.6);
    // Roof and its two supports.
    const roofZ = -(rows * rowDepth) / 2;
    seatBatch.add(
      base.renderX + sin * roofZ,
      base.groundY + 7.4,
      base.renderZ + cos * roofZ,
      yaw,
      stand.lengthM + 3,
      0.4,
      rows * rowDepth + 4,
    );
    for (const end of [-1, 1]) {
      seatBatch.add(
        base.renderX + sin * roofZ + cos * end * stand.lengthM * 0.45,
        base.groundY + 3.6,
        base.renderZ + cos * roofZ - sin * end * stand.lengthM * 0.45,
        yaw,
        0.35,
        7.6,
        0.35,
      );
    }
    counts.grandstands += 1;
  }

  /* ------------------------------------------------------------- gantry ---- */
  const gantryMaterial = new THREE.MeshStandardMaterial({ color: 0x2b2f35, roughness: 0.6, metalness: 0.4 });
  const gantryBatch = new InstanceBatch(new THREE.BoxGeometry(1, 1, 1));
  for (const side of [-1, 1]) {
    const point = placement(field, 0, side * (halfWidth + 1.4));
    gantryBatch.add(point.renderX, point.groundY + 3.2, point.renderZ, point.heading, 0.45, 6.4, 0.45);
  }
  const startPoint = placement(field, 0, 0);
  gantryBatch.add(startPoint.renderX, startPoint.groundY + 6.1, startPoint.renderZ, startPoint.heading, 0.6, 0.5, halfWidth * 2 + 3.4);

  const lightBatch = new InstanceBatch(new THREE.BoxGeometry(0.5, 0.5, 0.3));
  const lightMaterial = new THREE.MeshStandardMaterial({ color: 0xd93b2b, emissive: 0x8c1a10, emissiveIntensity: 1.4 });
  for (let i = 0; i < 5; i += 1) {
    const point = placement(field, 0.35, (i - 2) * 1.1);
    lightBatch.add(point.renderX, point.groundY + 5.3, point.renderZ, point.heading, 1, 1, 1);
    counts.gantryLights += 1;
  }

  /* --------------------------------------------------------------- trees --- */
  // A ring of trees fills the horizon. They must never stand on the circuit,
  // and they must stand on the ground, not in it.
  const coniferBatch = new InstanceBatch(new THREE.ConeGeometry(1, 1, 7).translate(0, 0.5, 0));
  const broadleafBatch = new InstanceBatch(new THREE.SphereGeometry(1, 7, 5).translate(0, 0.75, 0));
  const trunkBatch = new InstanceBatch(new THREE.CylinderGeometry(0.22, 0.3, 1, 6).translate(0, 0.5, 0));
  const standCentres = seats.map((stand) => ({
    ...placement(field, stand.s, stand.side * (halfWidth + 33)),
    radius: stand.lengthM * 0.75,
  }));
  const treeCount = Math.min(420, Math.round(L / 12));
  for (let i = 0; i < treeCount; i += 1) {
    const s = random() * L;
    const side = random() < 0.5 ? -1 : 1;
    const lateral = side * (halfWidth + 34 + random() * 110);
    const point = placement(field, s, lateral);
    const blocked = standCentres.some((centre) => Math.hypot(point.x - centre.x, point.z - centre.z) < centre.radius);
    // A point 40 m off one straight can be on top of another: check the true
    // distance to the whole centreline, not just to the sample we offset from.
    if (blocked || clearanceToTrack(geometry, point.x, point.z) < halfWidth + 26) continue;
    const scale = 0.8 + random() * 0.8;
    if (random() < 0.62) {
      coniferBatch.add(point.renderX, point.groundY, point.renderZ, random() * Math.PI, 2.0 * scale, 7.5 * scale, 2.0 * scale);
      trunkBatch.add(point.renderX, point.groundY - 0.2, point.renderZ, 0, 1.3 * scale, 2.4 * scale, 1.3 * scale);
    } else {
      broadleafBatch.add(point.renderX, point.groundY, point.renderZ, random() * Math.PI, 2.6 * scale, 4.2 * scale, 2.6 * scale);
      trunkBatch.add(point.renderX, point.groundY - 0.2, point.renderZ, 0, 1.1 * scale, 2.2 * scale, 1.1 * scale);
    }
    counts.trees += 1;
  }

  /* ---------------------------------------------------------- assemble ----- */
  const add = (mesh: THREE.Object3D | null): void => {
    if (mesh) group.add(mesh);
  };
  add(postBatch.build(postMaterial, 'armco-posts', false));
  add(tyreBatch.build(tyreMaterial, 'tyre-wall', false));
  add(hutBatch.build(hutMaterial, 'buildings'));
  add(doorBatch.build(doorMaterial, 'garage-doors', false));
  add(poleBatch.build(poleMaterial, 'flag-poles'));
  add(flagBatch.build(flagMaterial, 'flags', false));
  add(coneBatch.build(new THREE.MeshStandardMaterial({ color: 0xe8622a, roughness: 0.9 }), 'cones', false));
  add(seatBatch.build(seatMaterial, 'grandstand'));
  add(gantryBatch.build(gantryMaterial, 'gantry'));
  add(lightBatch.build(lightMaterial, 'start-lights', false));
  add(coniferBatch.build(new THREE.MeshStandardMaterial({ color: 0x24452c, roughness: 0.95 }), 'trees-conifer'));
  add(broadleafBatch.build(new THREE.MeshStandardMaterial({ color: 0x3d5c30, roughness: 0.95 }), 'trees-broadleaf'));
  add(trunkBatch.build(new THREE.MeshStandardMaterial({ color: 0x3a2c1f, roughness: 0.95 }), 'tree-trunks'));

  group.userData.counts = counts;
  group.userData.pitSide = pitSide;
  group.userData.pitRange = counts.pitWallPanels > 0 ? [pitStart, pitEnd] : null;
  return { group, counts };
}
