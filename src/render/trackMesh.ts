import * as THREE from 'three';
import type { TrackGeometry } from '../core/types';

/* ------------------------------------------------------------ geometry -- */

/**
 * The simulation works in a plane where a positive yaw turns towards +z, which
 * is the car's left. Three.js is right-handed with y up, so a positive yaw
 * there turns towards the *right* of the screen. Mirroring z fixes it once,
 * here and in DriveScene, instead of flipping signs all over the physics.
 */
export const toRenderZ = (z: number): number => -z;

export interface RibbonOptions {
  widthM: number;
  /** Vertical offset so the ribbon does not z-fight with the ground. */
  liftM?: number;
}

/**
 * Build a track ribbon from the centreline samples. Elevation is carried through
 * so the circuit reads as a real ribbon of asphalt rather than a flat decal, and
 * the UVs run along the lap so a repeating surface texture can be dropped on.
 */
export function buildTrackRibbon(geometry: TrackGeometry, options: RibbonOptions): THREE.BufferGeometry {
  const samples = geometry.samples;
  const half = options.widthM / 2;
  const lift = options.liftM ?? 0.02;
  const positions = new Float32Array(samples.length * 2 * 3);
  const uvs = new Float32Array(samples.length * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!;
    const nx = -Math.sin(sample.heading);
    const nz = Math.cos(sample.heading);
    const y = sample.elevationM + lift;
    positions[i * 6 + 0] = sample.x + nx * half;
    positions[i * 6 + 1] = y;
    positions[i * 6 + 2] = toRenderZ(sample.z + nz * half);
    positions[i * 6 + 3] = sample.x - nx * half;
    positions[i * 6 + 4] = y;
    positions[i * 6 + 5] = toRenderZ(sample.z - nz * half);
    uvs[i * 4 + 0] = 0;
    uvs[i * 4 + 1] = sample.s / 8;
    uvs[i * 4 + 2] = 1;
    uvs[i * 4 + 3] = sample.s / 8;
  }
  for (let i = 0; i < samples.length; i++) {
    const next = (i + 1) % samples.length;
    const a = i * 2;
    const b = i * 2 + 1;
    const c = next * 2;
    const d = next * 2 + 1;
    indices.push(a, c, b, b, c, d);
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  buffer.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}
