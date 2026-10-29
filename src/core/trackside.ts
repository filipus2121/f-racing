import type { TrackGeometry } from './types';

/**
 * What is bolted to the ground beside the circuit, as numbers.
 *
 * This file exists because two very different parts of the game need the same
 * answer: the renderer draws the Armco, the gravel and the pit wall, and the
 * physics has to crash into them. If each kept its own copy of "the barrier is
 * 21 m out", the day one of them moved the car would drive through a wall that
 * is visibly in the way. So the layout lives here, once, and both read it.
 *
 * Distances are lateral offsets from the centreline, in metres.
 */
export const TRACKSIDE = {
  /** Grey asphalt run-off, both sides, everywhere. */
  runOffStartM: 2.2,
  runOffWidthM: 8,
  /** Gravel trap: outside of corners, past the run-off. */
  gravelStartM: 10.4,
  gravelWidthM: 9,
  /** Tyre wall at the back of the gravel. */
  tyreWallM: 19.6,
  /** Armco, both sides, the whole lap. */
  barrierM: 21,
  /** Marshal posts, behind the Armco. */
  marshalM: 26,
  /** Pit-lane tarmac and the wall that separates it from the track. */
  pitLaneOffsetM: 14.1,
  pitWallM: 9.6,
} as const;

/** Half the width of the car used for wall contact (mirrors folded). */
export const CAR_HALF_WIDTH_M = 0.95;

export type BarrierKind = 'armco' | 'tyre-wall' | 'pit-wall';

export interface SideBarrier {
  fromS: number;
  toS: number;
  /** +1 is the car's left, −1 its right. */
  side: -1 | 1;
  offsetM: number;
  kind: BarrierKind;
  /**
   * How much damage the thing does per joule, relative to the Armco. Tyres
   * absorb, a concrete pit wall does not.
   */
  severity: number;
}

export interface GravelRun {
  fromS: number;
  toS: number;
  side: -1 | 1;
}

/**
 * Where gravel belongs: the outside of every corner that is fast enough for a
 * car to arrive there out of control. This rule is shared with the renderer, so
 * the sand you can see is the sand you can slide into.
 */
export function gravelRuns(geometry: TrackGeometry): GravelRun[] {
  const runs: GravelRun[] = [];
  for (const corner of geometry.corners) {
    if (corner.radiusM < 42) continue;
    const outside: -1 | 1 = corner.direction === 'left' ? -1 : 1;
    const budget = Math.min(150, 60 + corner.radiusM * 0.6);
    runs.push({
      fromS: corner.startS - 20,
      toS: Math.min(corner.endS + budget * 0.4, corner.startS + budget),
      side: outside,
    });
  }
  return runs;
}

/** The pit lane runs from the last corner to just past the line. */
export function pitLaneRange(geometry: TrackGeometry): { fromS: number; toS: number; side: -1 | 1 } | null {
  const firstCorner = geometry.corners.reduce((best, corner) => (corner.startS < best ? corner.startS : best), geometry.lengthM);
  const toS = Math.min(firstCorner - 70, 320);
  if (toS <= 120) return null;
  return { fromS: geometry.lengthM - 140, toS, side: -1 };
}

/** Is `s` inside a lap range that may wrap over the start line? */
export function inRange(s: number, from: number, to: number, lengthM: number): boolean {
  const norm = (v: number) => ((v % lengthM) + lengthM) % lengthM;
  const a = norm(from);
  const b = norm(to);
  const x = norm(s);
  if (a <= b) return x >= a && x <= b;
  return x >= a || x <= b;
}

/**
 * The barrier a car would hit at lap distance `s` on one side. Nearest thing
 * wins: inside a gravel trap the tyre wall stands in front of the Armco, and on
 * the pit straight the pit wall is much closer than either.
 */
export function barrierAt(geometry: TrackGeometry, s: number, side: -1 | 1): SideBarrier | null {
  const L = geometry.lengthM;
  for (const run of gravelRuns(geometry)) {
    if (run.side !== side) continue;
    if (!inRange(s, run.fromS, run.toS, L)) continue;
    return { fromS: run.fromS, toS: run.toS, side, offsetM: TRACKSIDE.tyreWallM, kind: 'tyre-wall', severity: 0.7 };
  }
  const pit = pitLaneRange(geometry);
  if (pit && pit.side === side && inRange(s, pit.fromS, pit.toS, L)) {
    return { fromS: pit.fromS, toS: pit.toS, side, offsetM: TRACKSIDE.pitWallM, kind: 'pit-wall', severity: 1.35 };
  }
  return { fromS: 0, toS: L, side, offsetM: TRACKSIDE.barrierM, kind: 'armco', severity: 1 };
}

/** Every barrier on the circuit, for rendering and for tests. */
export function barriers(geometry: TrackGeometry): SideBarrier[] {
  const L = geometry.lengthM;
  const out: SideBarrier[] = [];
  const pit = pitLaneRange(geometry);
  for (const side of [-1, 1] as const) {
    // Armco runs everywhere except where the pit wall stands in front of it.
    if (pit && pit.side === side) {
      out.push({ fromS: pit.toS, toS: pit.fromS, side, offsetM: TRACKSIDE.barrierM, kind: 'armco', severity: 1 });
    } else {
      out.push({ fromS: 0, toS: L, side, offsetM: TRACKSIDE.barrierM, kind: 'armco', severity: 1 });
    }
    if (pit && pit.side === side) {
      out.push({ fromS: pit.fromS, toS: pit.toS, side, offsetM: TRACKSIDE.pitWallM, kind: 'pit-wall', severity: 1.35 });
    }
    for (const run of gravelRuns(geometry)) {
      if (run.side !== side) continue;
      out.push({ fromS: run.fromS, toS: run.toS, side, offsetM: TRACKSIDE.tyreWallM, kind: 'tyre-wall', severity: 0.7 });
    }
  }
  return out;
}

/**
 * Small things beside the road that a car can clip.
 *
 * Braking boards 150/100/50 m before every corner sit in the run-off, and the
 * distance markers every 250 m sit just outside the white line — close enough
 * that a wide exit takes one clean off. Hitting a board is not a crash; it is a
 * scuff, a bang and a broken board, which is exactly the "micro collision"
 * the damage model is supposed to notice.
 */
export type SignKind = 'board-150' | 'board-100' | 'board-50' | 'marker';

export interface SignPost {
  index: number;
  s: number;
  side: -1 | 1;
  x: number;
  z: number;
  heading: number;
  kind: SignKind;
  /** Collision radius, metres. */
  radiusM: number;
  /** Mass of the thing, kg — a board gives way, a post less so. */
  massKg: number;
}

export function signPosts(geometry: TrackGeometry): SignPost[] {
  const halfWidth = geometry.spec.widthM / 2;
  const posts: SignPost[] = [];
  const step = geometry.samples[1]!.s - geometry.samples[0]!.s;
  const at = (s: number) => geometry.samples[((Math.round(s / step) % geometry.samples.length) + geometry.samples.length) % geometry.samples.length]!;

  for (const corner of geometry.corners) {
    const outside: -1 | 1 = corner.direction === 'left' ? -1 : 1;
    for (const distance of [150, 100, 50] as const) {
      const s = corner.startS - distance;
      if (s < 10) continue;
      const sample = at(s);
      const lateral = outside * (halfWidth + 3.4);
      posts.push({
        index: posts.length,
        s,
        side: outside,
        x: sample.x + -Math.sin(sample.heading) * lateral,
        z: sample.z + Math.cos(sample.heading) * lateral,
        heading: sample.heading - Math.PI / 2,
        kind: `board-${distance}` as SignKind,
        radiusM: 1.1,
        massKg: 12,
      });
    }
  }

  for (let s = 250; s < geometry.lengthM; s += 250) {
    const sample = at(s);
    const lateral = halfWidth + 2.2;
    posts.push({
      index: posts.length,
      s,
      side: 1,
      x: sample.x + -Math.sin(sample.heading) * lateral,
      z: sample.z + Math.cos(sample.heading) * lateral,
      heading: sample.heading - Math.PI / 2,
      kind: 'marker',
      radiusM: 0.45,
      massKg: 4,
    });
  }

  return posts;
}
