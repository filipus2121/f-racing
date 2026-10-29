import * as THREE from 'three';
import type { CarSpec, TrackGeometry } from '../core/types';
import { sampleAt } from '../core/track';
import { Vehicle, type VehicleContext, type VehicleTelemetry } from '../sim/vehicle';

/**
 * One car on one circuit.
 *
 * This is the glue between the physics (which knows nothing about tracks) and
 * the presentation: it advances the simulation on a fixed 1 ms step, projects
 * the car onto the centreline for lap timing and surface detection, and keeps
 * the timing towers that the HUD reads.
 *
 * The physics never sees a variable timestep. Rendering runs at whatever rate
 * the browser gives us; the accumulator below always feeds the car whole
 * millisecond steps, and refuses to fast-forward more than a quarter second so a
 * background tab cannot teleport the car through a wall.
 */

export interface LapTiming {
  /** Current lap number, 1-based. */
  lap: number;
  /** Elapsed time on the current lap, seconds. */
  currentS: number;
  /** Last completed lap, seconds; null until the first crossing. */
  lastS: number | null;
  /** Best lap of the session, seconds. */
  bestS: number | null;
  /** Sector times of the current lap, 1…3; null until passed. */
  sectors: [number | null, number | null, number | null];
  /** Best sector times so far. */
  bestSectors: [number | null, number | null, number | null];
  /** Where the car is on the lap, metres. */
  s: number;
  /** Lateral offset from the centreline, metres (positive = left). */
  lateralM: number;
  offTrack: boolean;
  /** Fraction of the lap completed, 0…1. */
  progress: number;
}

export interface DriveFrame {
  telemetry: VehicleTelemetry;
  timing: LapTiming;
  /** Smoothed force feedback demand from the steering rack, −1…+1. */
  feedback: number;
  /** Track elevation under the car, metres (visual only). */
  elevationM: number;
  /** Heading the car *should* have to follow the track, radians. */
  trackHeading: number;
}

export interface DriveSessionOptions {
  car: CarSpec;
  geometry: TrackGeometry;
  context: Omit<VehicleContext, 'surfaceGrip'> & { surfaceGrip?: number };
  /** Start position along the lap, metres. */
  startS?: number;
  /** Start on the left/right side of the track, metres from centre. */
  startLateralM?: number;
  /** Total laps for the session; 0 = unlimited practice. */
  totalLaps?: number;
}

const FIXED_DT = 0.001;
const MAX_CATCH_UP = 0.25;

export class DriveSession {
  readonly vehicle: Vehicle;
  readonly geometry: TrackGeometry;
  readonly car: CarSpec;
  readonly totalLaps: number;

  private accumulator = 0;
  private sampleIndex = 0;
  private prevS = 0;
  private lapStartTime = 0;
  private clock = 0;
  private timing: LapTiming;
  private elevation = 0;

  constructor(options: DriveSessionOptions) {
    this.car = options.car;
    this.geometry = options.geometry;
    this.totalLaps = options.totalLaps ?? 0;

    const startS = options.startS ?? 0;
    const startSample = sampleAt(this.geometry, startS);
    const startLateral = options.startLateralM ?? 0;

    this.vehicle = new Vehicle(options.car, {
      ...options.context,
      surfaceGrip: options.context.surfaceGrip ?? 1,
    });
    // Track heading is atan2(dz, dx); the car's yaw uses the same convention.
    const offsetX = Math.cos(startSample.heading + Math.PI / 2) * startLateral;
    const offsetZ = Math.sin(startSample.heading + Math.PI / 2) * startLateral;
    this.vehicle.resetTo(startSample.x + offsetX, startSample.z + offsetZ, startSample.heading);

    this.sampleIndex = this.nearestSampleIndex(startSample.x, startSample.z, 0);
    this.prevS = startS;
    this.timing = {
      lap: 1,
      currentS: 0,
      lastS: null,
      bestS: null,
      sectors: [null, null, null],
      bestSectors: [null, null, null],
      s: startS,
      lateralM: startLateral,
      offTrack: false,
      progress: startS / this.geometry.lengthM,
    };
  }

  /** Total laps completed (0 until the first crossing). */
  get lapsCompleted(): number {
    return this.timing.lap - 1;
  }

  get finished(): boolean {
    return this.totalLaps > 0 && this.lapsCompleted >= this.totalLaps;
  }

  reset(): void {
    const start = this.geometry.start;
    this.vehicle.resetTo(start.x, start.z, start.heading);
    this.accumulator = 0;
    this.sampleIndex = 0;
    this.prevS = 0;
    this.lapStartTime = 0;
    this.clock = 0;
    this.timing = {
      lap: 1,
      currentS: 0,
      lastS: this.timing.lastS,
      bestS: this.timing.bestS,
      sectors: [null, null, null],
      bestSectors: this.timing.bestSectors,
      s: 0,
      lateralM: 0,
      offTrack: false,
      progress: 0,
    };
  }

  /**
   * Advance the simulation by a wall-clock delta and return the state to draw.
   * `input` is sampled once per frame — a fraction of a millisecond of input
   * latency at 60 Hz, which is under the threshold where drivers notice.
   */
  update(
    realDt: number,
    input: { steer: number; throttle: number; brake: number; clutch?: number; handbrake?: boolean; shiftUp?: boolean; shiftDown?: boolean },
  ): DriveFrame {
    const dt = Math.min(realDt, MAX_CATCH_UP);
    this.accumulator += dt;

    let telemetry = this.vehicle.telemetry({
      steer: input.steer,
      throttle: input.throttle,
      brake: input.brake,
    });

    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_CATCH_UP / FIXED_DT) {
      telemetry = this.vehicle.step(FIXED_DT, {
        steer: input.steer,
        throttle: input.throttle,
        brake: input.brake,
        clutch: input.clutch,
        handbrake: input.handbrake,
        shiftUp: input.shiftUp,
        shiftDown: input.shiftDown,
      });
      this.accumulator -= FIXED_DT;
      this.clock += FIXED_DT;
      steps += 1;
    }

    const projection = this.project(telemetry);
    const halfWidth = this.geometry.spec.widthM / 2;
    const offTrack = Math.abs(projection.lateralM) > halfWidth;
    // Grass, gravel and kerbs all cut grip; the sim asks for a multiplier rather
    // than knowing anything about surfaces.
    this.vehicle.setSurfaceGrip(offTrack ? 0.55 : 1);

    this.updateTiming(projection, offTrack);

    return {
      telemetry,
      timing: this.timing,
      feedback: this.vehicle.steeringTorque(),
      elevationM: this.elevation,
      trackHeading: projection.trackHeading,
    };
  }

  /** Project the car onto the centreline, searching near the last known index. */
  private project(telemetry: VehicleTelemetry): { s: number; lateralM: number; trackHeading: number } {
    this.sampleIndex = this.nearestSampleIndex(telemetry.x, telemetry.z, this.sampleIndex);
    const sample = this.geometry.samples[this.sampleIndex]!;
    const dx = telemetry.x - sample.x;
    const dz = telemetry.z - sample.z;
    const heading = sample.heading;
    // Forward and left unit vectors of the track at this sample.
    const forward = dx * Math.cos(heading) + dz * Math.sin(heading);
    const left = -dx * Math.sin(heading) + dz * Math.cos(heading);
    const s = wrap(sample.s + forward, this.geometry.lengthM);
    const lateralM = left;
    const detailed = sampleAt(this.geometry, s);
    this.elevation = detailed.elevationM;
    return { s, lateralM, trackHeading: sample.heading };
  }

  private nearestSampleIndex(x: number, z: number, hint: number): number {
    const samples = this.geometry.samples;
    const n = samples.length;
    // Local search first: the car cannot have moved more than a few samples
    // since the last frame, and this keeps the per-frame cost constant.
    let best = hint;
    let bestDistance = Infinity;
    for (let offset = -25; offset <= 25; offset++) {
      const index = ((hint + offset) % n + n) % n;
      const sample = samples[index]!;
      const distance = (sample.x - x) ** 2 + (sample.z - z) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    // If the local window lost the car (teleport, reset), fall back to a scan.
    if (bestDistance > 400) {
      for (let index = 0; index < n; index += 2) {
        const sample = samples[index]!;
        const distance = (sample.x - x) ** 2 + (sample.z - z) ** 2;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = index;
        }
      }
    }
    return best;
  }

  private updateTiming(projection: { s: number; lateralM: number }, offTrack: boolean): void {
    const length = this.geometry.lengthM;
    const t = this.timing;

    // Lap crossing: the progress wrapped from the end of the lap to the start.
    if (this.prevS > length * 0.75 && projection.s < length * 0.25) {
      const lapTime = this.clock - this.lapStartTime;
      if (lapTime > 5) {
        t.lastS = lapTime;
        t.bestS = t.bestS === null ? lapTime : Math.min(t.bestS, lapTime);
        t.lap += 1;
      }
      this.lapStartTime = this.clock;
      t.sectors = [null, null, null];
    }
    this.prevS = projection.s;

    const [splitA, splitB] = this.geometry.sectorSplitsM;
    const elapsed = this.clock - this.lapStartTime;
    const sectorTimes: Array<[number, number]> = [
      [0, splitA],
      [splitA, splitB],
      [splitB, length],
    ];
    sectorTimes.forEach(([from, to], index) => {
      if (projection.s >= to && t.sectors[index] === null && index < 2) {
        // Sector time is measured from the lap start; store the split.
        const split = this.clock - this.lapStartTime;
        t.sectors[index] = split - (index === 0 ? 0 : (t.sectors[index - 1] ?? 0));
        const best = t.bestSectors[index];
        t.bestSectors[index] = best === null ? t.sectors[index] : Math.min(best, t.sectors[index]!);
      }
      if (index === 2 && projection.s <= 0.0001 && t.sectors[2] === null) {
        void from;
      }
    });

    t.currentS = elapsed;
    t.s = projection.s;
    t.lateralM = projection.lateralM;
    t.offTrack = offTrack;
    t.progress = projection.s / length;
  }
}

function wrap(value: number, length: number): number {
  return ((value % length) + length) % length;
}

/* ------------------------------------------------------------ geometry -- */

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
    positions[i * 6 + 2] = sample.z + nz * half;
    positions[i * 6 + 3] = sample.x - nx * half;
    positions[i * 6 + 4] = y;
    positions[i * 6 + 5] = sample.z - nz * half;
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
