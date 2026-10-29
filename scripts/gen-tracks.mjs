/**
 * Dev tool: designs the circuits in src/data/track-layouts.json.
 *
 * Hand-drawing a closed circuit that also looks like a racing circuit is
 * deceptively hard, so this script searches instead.
 *
 *   1. Propose a "turtle" path (straights + corner arcs whose sweeps sum to
 *      exactly 360°, so the heading closes by construction).
 *   2. Close it cheaply with a smooth heading field, then reject candidates
 *      that self-intersect, fail to close, or violate radius limits.
 *   3. Score the survivors on the things that separate a real circuit from a
 *      scribble: isoperimetric quotient, longest straight, tightest radius,
 *      corner count, aspect ratio and enclosed area.
 *   4. Refine the winner with a minimum-norm closed-loop adjustment (the
 *      surveyor's method): straight lengths and corner sweeps absorb the
 *      closure error with the smallest possible changes, so straights stay
 *      straight and the lap closes in position *and* heading.
 *
 * The winner is scaled uniformly to its target lap length (which preserves
 * every angle) and written out with its statistics.
 *
 * Run: node scripts/gen-tracks.mjs
 */
import { writeFileSync } from 'node:fs';

/* --------------------------------------------------------------- rng --- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rad = (d) => (d * Math.PI) / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const range = (rng, lo, hi) => lo + rng() * (hi - lo);

/* ----------------------------------------------------------- circuits --- */
const CIRCUITS = [
  {
    id: 'volkovo',
    seed: 20240117,
    name: 'Volkovo Circuit',
    city: 'Minsk',
    country: 'Belarus',
    countryCode: 'BY',
    direction: 'cw',
    targetLengthM: 3480,
    widthM: 12,
    elevationM: 18,
    rotateDeg: 4,
    cornerRange: [12, 15],
    radiusRange: [22, 90],
    straightRange: [480, 720],
    straightBias: 0.45,
    chicaneBias: 0.2,
  },
  {
    id: 'aurelia',
    seed: 5170042,
    name: 'Aurelia Park',
    city: 'Tuscany',
    country: 'Italy',
    countryCode: 'IT',
    direction: 'cw',
    targetLengthM: 5240,
    widthM: 13,
    elevationM: 62,
    rotateDeg: -7,
    cornerRange: [12, 15],
    radiusRange: [45, 160],
    straightRange: [600, 900],
    straightBias: 0.5,
    chicaneBias: 0.1,
  },
  {
    id: 'nordkap',
    seed: 77120,
    name: 'Nordkap Ring',
    city: 'Nordland',
    country: 'Norway',
    countryCode: 'NO',
    direction: 'ccw',
    targetLengthM: 4060,
    widthM: 11,
    elevationM: 44,
    rotateDeg: 16,
    cornerRange: [14, 17],
    radiusRange: [18, 45],
    straightRange: [300, 450],
    straightBias: 0.25,
    chicaneBias: 0.45,
  },
  {
    id: 'sable-ridge',
    seed: 660213,
    name: 'Sable Ridge',
    city: 'Nevada',
    country: 'United States',
    countryCode: 'US',
    direction: 'cw',
    targetLengthM: 6180,
    widthM: 14,
    elevationM: 96,
    rotateDeg: 2,
    cornerRange: [10, 13],
    radiusRange: [40, 150],
    straightRange: [900, 1300],
    straightBias: 0.6,
    chicaneBias: 0.1,
  },
  {
    id: 'kestrel-bay',
    seed: 918273,
    name: 'Kestrel Bay',
    city: 'Victoria',
    country: 'Australia',
    countryCode: 'AU',
    direction: 'ccw',
    targetLengthM: 2890,
    widthM: 10.5,
    elevationM: 12,
    rotateDeg: -12,
    cornerRange: [13, 16],
    radiusRange: [16, 38],
    straightRange: [330, 520],
    straightBias: 0.3,
    chicaneBias: 0.35,
  },
];

/* ---------------------------------------------------------- geometry --- */
const STEP = 2; // integration step during search, metres

/** Build samples {x, z, s, heading} from authored segments. */
function integrate(segs, rotateDeg) {
  const pts = [{ x: 0, z: 0, s: 0, heading: rad(rotateDeg) }];
  let s = 0;
  for (const [kind, a, b] of segs) {
    const length = kind === 's' ? a : Math.abs(rad(a)) * b;
    const steps = Math.max(2, Math.round(length / STEP));
    const ds = length / steps;
    let heading = pts[pts.length - 1].heading;
    for (let i = 0; i < steps; i++) {
      if (kind === 't') heading += rad(a) / steps;
      const prev = pts[pts.length - 1];
      s += ds;
      pts.push({ x: prev.x + Math.cos(heading) * ds, z: prev.z + Math.sin(heading) * ds, s, heading });
    }
  }
  return pts;
}

function perimeterOf(pts) {
  const px = (o) => (Array.isArray(o) ? o[0] : o.x);
  const pz = (o) => (Array.isArray(o) ? o[1] : o.z);
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    p += Math.hypot(px(b) - px(a), pz(b) - pz(a));
  }
  return p;
}

function gapOf(pts) {
  const end = pts[pts.length - 1];
  return [end.x - pts[0].x, end.z - pts[0].z];
}

/** Re-integrate from the start with a heading correction field δ(s). */
function reclose(pts, deltaFn) {
  const out = [{ x: 0, z: 0, s: 0, heading: pts[0].heading + deltaFn(0) }];
  for (let i = 1; i < pts.length; i++) {
    const ds = pts[i].s - pts[i - 1].s;
    const prev = out[out.length - 1];
    const heading = pts[i].heading + deltaFn(pts[i].s);
    out.push({ x: prev.x + Math.cos(heading) * ds, z: prev.z + Math.sin(heading) * ds, s: pts[i].s, heading });
  }
  return out;
}

/**
 * Fast closure used during the search: Newton iterations on a periodic
 * two-parameter heading field that vanishes at s = 0 and s = L. It produces a
 * closed, C1 shape — good enough to test and score — but leaves gentle
 * curvature everywhere, which the refinement stage removes.
 */
function closeLoop(pts, L) {
  for (let iter = 0; iter < 16; iter++) {
    const gap = gapOf(pts);
    if (Math.hypot(gap[0], gap[1]) < 0.05) break;
    let p1x = 0, p1z = 0, p2x = 0, p2z = 0;
    for (let i = 1; i < pts.length; i++) {
      const ds = pts[i].s - pts[i - 1].s;
      const phi = (2 * Math.PI * pts[i].s) / L;
      const f1 = Math.sin(phi);
      const f2 = 1 - Math.cos(phi);
      const nx = -Math.sin(pts[i].heading);
      const nz = Math.cos(pts[i].heading);
      p1x += f1 * nx * ds; p1z += f1 * nz * ds;
      p2x += f2 * nx * ds; p2z += f2 * nz * ds;
    }
    const det = p1x * p2z - p1z * p2x;
    if (Math.abs(det) < 1e-9) break;
    const alpha = ((-gap[0] * p2z + gap[1] * p2x) / det) * 0.85;
    const beta = ((-p1x * gap[1] + p1z * gap[0]) / det) * 0.85;
    pts = reclose(pts, (s) => {
      const phi = (2 * Math.PI * s) / L;
      return alpha * Math.sin(phi) + beta * (1 - Math.cos(phi));
    });
  }
  return pts;
}

/**
 * Closed-loop adjustment (the surveyor's method).
 *
 * Variables: every straight length, every corner sweep, plus one global turn
 * correction distributed proportionally across all corners. Three constraints:
 * endpoint X, endpoint Z and the heading across the start line. We take the
 * minimum-norm solution, so the layout changes as little as possible: straights
 * stay perfectly straight (their length absorbs the error) and corners open or
 * tighten by fractions of a degree.
 *
 * The Jacobian is built numerically: nudge one variable, re-integrate, measure
 * how the endpoint and heading move.
 */
function refineClosure(segs, rotateDeg, rounds = 14) {
  const startHeading = rad(rotateDeg);
  const adjusted = segs.map((s) => s.slice());
  const wrapPi = (a) => {
    let d = a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  };

  const measure = (probe) => {
    const pts = integrate(probe, rotateDeg);
    const end = pts[pts.length - 1];
    return { x: end.x, z: end.z, heading: end.heading - startHeading, pts };
  };

  /** Min-norm weights y = (A Aᵀ + λI)⁻¹ b for d = 1..3 constraints. */
  const leastNorm = (columns, b, d) => {
    const m = Array.from({ length: d }, () => new Array(d).fill(0));
    for (const c of columns) {
      for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) m[i][j] += c[i] * c[j];
    }
    let trace = 0;
    for (let i = 0; i < d; i++) trace += m[i][i];
    for (let i = 0; i < d; i++) m[i][i] += 1e-9 * (trace || 1);
    const a = m.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < d; col++) {
      let pivot = col;
      for (let row = col + 1; row < d; row++) {
        if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
      }
      if (Math.abs(a[pivot][col]) < 1e-14) return null;
      [a[col], a[pivot]] = [a[pivot], a[col]];
      for (let row = 0; row < d; row++) {
        if (row === col) continue;
        const factor = a[row][col] / a[col][col];
        for (let k = col; k <= d; k++) a[row][k] -= factor * a[col][k];
      }
    }
    return Array.from({ length: d }, (_, i) => a[i][d] / a[i][i]);
  };

  const cornerIndexes = adjusted.map((seg, i) => (seg[0] === 't' ? i : -1)).filter((i) => i >= 0);
  const cornerWeight = new Map(cornerIndexes.map((i) => [i, Math.abs(adjusted[i][1])]));
  const weightSum = [...cornerWeight.values()].reduce((a, b) => a + b, 0) || 1;

  /** Stage 1: uniform turn correction across all corners. */
  const fixHeading = () => {
    for (let iter = 0; iter < 12; iter++) {
      const current = measure(adjusted);
      const err = wrapPi(current.heading);
      if (Math.abs(err) < 2e-6) break;
      const unit = 0.5;
      const probe = adjusted.map((seg) => seg.slice());
      for (const i of cornerIndexes) {
        probe[i][1] += ((unit * cornerWeight.get(i)) / weightSum) * (180 / Math.PI);
      }
      const moved = measure(probe);
      const sensitivity = wrapPi(moved.heading - current.heading) / unit;
      if (Math.abs(sensitivity) < 1e-9) break;
      const delta = (-err / sensitivity) * 0.95;
      let changed = 0;
      for (const i of cornerIndexes) {
        const deg = clamp((delta * cornerWeight.get(i) * 180) / (weightSum * Math.PI), -1.2, 1.2);
        adjusted[i][1] = Number((adjusted[i][1] + deg).toFixed(4));
        changed = Math.max(changed, Math.abs(deg));
      }
      if (changed < 1e-6) break;
    }
  };

  /** Stage 2: min-norm position correction using straight lengths + sweeps. */
  const fixPosition = () => {
    for (let iter = 0; iter < 16; iter++) {
      const current = measure(adjusted);
      if (Math.hypot(current.x, current.z) < 0.01) break;
      const vars = adjusted.map((seg, index) => ({ index, type: seg[0] === 's' ? 'len' : 'angle', unit: 0.5 }));
      const columns = vars.map((v) => {
        const probe = adjusted.map((seg) => seg.slice());
        if (v.type === 'len') probe[v.index][1] += v.unit;
        else probe[v.index][1] += (v.unit / probe[v.index][2]) * (180 / Math.PI);
        const moved = measure(probe);
        return [(moved.x - current.x) / v.unit, (moved.z - current.z) / v.unit];
      });
      const y = leastNorm(columns, [-current.x, -current.z], 2);
      if (!y) break;
      let changed = 0;
      vars.forEach((v, k) => {
        const delta = (columns[k][0] * y[0] + columns[k][1] * y[1]) * 0.9;
        if (v.type === 'len') {
          const before = adjusted[v.index][1];
          const next = clamp(before + clamp(delta, -30, 30), 40, 2200);
          adjusted[v.index][1] = Number(next.toFixed(2));
          changed = Math.max(changed, Math.abs(next - before));
        } else {
          const deg = clamp((delta / adjusted[v.index][2]) * (180 / Math.PI), -2, 2);
          adjusted[v.index][1] = Number((adjusted[v.index][1] + deg).toFixed(4));
          changed = Math.max(changed, Math.abs(deg));
        }
      });
      if (changed < 1e-5) break;
    }
  };

  for (let round = 0; round < rounds; round++) {
    fixHeading();
    fixPosition();
    const state = measure(adjusted);
    if (Math.hypot(state.x, state.z) < 0.01 && Math.abs(wrapPi(state.heading)) < 2e-6) break;
  }
  // Finish on heading, then absorb the residual gap in straight lengths only:
  // changing a straight's length translates everything downstream along that
  // straight's direction, so the heading is preserved exactly.
  fixHeading();
  for (let iter = 0; iter < 8; iter++) {
    const current = measure(adjusted);
    if (Math.hypot(current.x, current.z) < 1e-3) break;
    const vars = adjusted
      .map((seg, index) => ({ seg, index }))
      .filter((v) => v.seg[0] === 's');
    const columns = vars.map((v) => {
      const probe = adjusted.map((seg) => seg.slice());
      probe[v.index][1] += 0.5;
      const moved = measure(probe);
      return [(moved.x - current.x) / 0.5, (moved.z - current.z) / 0.5];
    });
    const y = leastNorm(columns, [-current.x, -current.z], 2);
    if (!y) break;
    vars.forEach((v, k) => {
      const delta = columns[k][0] * y[0] + columns[k][1] * y[1];
      adjusted[v.index][1] = Number(clamp(adjusted[v.index][1] + delta, 40, 2500).toFixed(3));
    });
  }

  const final = measure(adjusted);
  const netTurn = adjusted.filter((s) => s[0] === 't').reduce((a, s) => a + s[1], 0);
  return {
    segs: adjusted,
    pts: final.pts,
    gap: Math.hypot(final.x, final.z),
    headingError: Math.abs(wrapPi(final.heading)),
    netTurn,
  };
}

/** Uniformly resample a closed sample list into [x, z] pairs. */
function resample(pts, spacingM) {
  const closed = pts.slice(0, -1);
  const total = pts[pts.length - 1].s;
  const count = Math.round(total / spacingM);
  const step = total / count;
  const out = [];
  let j = 0;
  for (let k = 0; k < count; k++) {
    const target = k * step;
    while (j < closed.length - 2 && closed[j + 1].s < target) j++;
    const a = closed[j];
    const b = closed[(j + 1) % closed.length];
    const segS = b.s > a.s ? b.s - a.s : total - a.s;
    const t = segS <= 0 ? 0 : (target - a.s) / segS;
    out.push([a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t]);
  }
  return out;
}

/** Self-intersection test with a uniform spatial grid. */
function hasSelfIntersection(pts, cell = 60) {
  const cells = new Map();
  const key = (ix, iz) => `${ix},${iz}`;
  const segs = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const minX = Math.min(a[0], b[0]);
    const maxX = Math.max(a[0], b[0]);
    const minZ = Math.min(a[1], b[1]);
    const maxZ = Math.max(a[1], b[1]);
    segs.push({ i, a, b, minX, maxX, minZ, maxZ });
    for (let ix = Math.floor(minX / cell); ix <= Math.floor(maxX / cell); ix++) {
      for (let iz = Math.floor(minZ / cell); iz <= Math.floor(maxZ / cell); iz++) {
        const k = key(ix, iz);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(i);
      }
    }
  }
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const n = pts.length;
  for (const idxs of cells.values()) {
    for (let m = 0; m < idxs.length; m++) {
      for (let k = m + 1; k < idxs.length; k++) {
        const i = idxs[m];
        const j = idxs[k];
        if (i === j) continue;
        if (Math.abs(i - j) < 3 || Math.abs(i - j) > n - 3) continue;
        const A = segs[i];
        const B = segs[j];
        if (A.maxX < B.minX || B.maxX < A.minX || A.maxZ < B.minZ || B.maxZ < A.minZ) continue;
        const d1 = cross(A.a, A.b, B.a);
        const d2 = cross(A.a, A.b, B.b);
        const d3 = cross(B.a, B.b, A.a);
        const d4 = cross(B.a, B.b, A.b);
        if (d1 * d2 < 0 && d3 * d4 < 0) return [i, j];
      }
    }
  }
  return null;
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function minRadiusOf(pts) {
  const n = pts.length;
  const spacing = perimeterOf(pts) / n;
  const W = Math.max(1, Math.round(6 / spacing));
  let minR = Infinity;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - W + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + W) % n];
    const a = [p1[0] - p0[0], p1[1] - p0[1]];
    const b = [p2[0] - p1[0], p2[1] - p1[1]];
    const la = Math.hypot(a[0], a[1]);
    const lb = Math.hypot(b[0], b[1]);
    const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
    if (Math.abs(turn) > 1e-5) minR = Math.min(minR, (la + lb) / 2 / Math.abs(turn));
  }
  return minR;
}

function curvatureProfile(pts) {
  const n = pts.length;
  const spacing = perimeterOf(pts) / n;
  const W = Math.max(1, Math.round(8 / spacing));
  const kappa = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - W + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + W) % n];
    const a = [p1[0] - p0[0], p1[1] - p0[1]];
    const b = [p2[0] - p1[0], p2[1] - p1[1]];
    const la = Math.hypot(a[0], a[1]);
    const lb = Math.hypot(b[0], b[1]);
    const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
    kappa[i] = turn / ((la + lb) / 2);
  }
  return { kappa, spacing };
}

/** Longest run of near-zero curvature, in metres. */
function longestStraightOf(pts) {
  const { kappa, spacing } = curvatureProfile(pts);
  const threshold = 1 / 1200;
  const n = kappa.length;
  const straight = kappa.map((k) => Math.abs(k) < threshold);
  const start = straight.findIndex((f) => !f);
  if (start < 0) return perimeterOf(pts);
  let best = 0;
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (straight[(start + i) % n]) run++;
    else {
      best = Math.max(best, run * spacing);
      run = 0;
    }
  }
  return Math.max(best, run * spacing);
}

/**
 * Score a candidate. Lower is better; null means invalid. All lengths are
 * measured after uniform scaling to the target lap length.
 */
function scoreCandidate(cfg, pts, scale) {
  const sampled = resample(
    pts.map((p, index) => ({ x: p.x * scale, z: p.z * scale, s: index * STEP * scale })),
    5,
  );
  if (hasSelfIntersection(sampled)) return null;

  const L = perimeterOf(sampled);
  const area = Math.abs(signedArea(sampled));
  const q = (4 * Math.PI * area) / (L * L);
  const minR = minRadiusOf(sampled);
  const longest = longestStraightOf(sampled);

  const xs = sampled.map((p) => p[0]);
  const zs = sampled.map((p) => p[1]);
  const bboxX = Math.max(...xs) - Math.min(...xs);
  const bboxZ = Math.max(...zs) - Math.min(...zs);
  const aspect = Math.max(bboxX, bboxZ) / Math.max(1, Math.min(bboxX, bboxZ));

  const straightMid = (cfg.straightRange[0] + cfg.straightRange[1]) / 2;
  const score =
    Math.abs(q - 0.34) * 5 +
    Math.max(0, q - 0.5) * 14 +
    Math.abs(Math.log(longest / straightMid)) * 2.4 +
    Math.max(0, cfg.radiusRange[0] * 0.85 - minR) / 6 +
    Math.max(0, minR - cfg.radiusRange[1] * 1.6) / 50 +
    Math.max(0, aspect - 2.1) * 3 +
    Math.max(0, 1.6 - bboxX / bboxZ) * 0.2 +
    Math.max(0, 1.6 - bboxZ / bboxX) * 0.2 +
    Math.max(0, 0.9 - Math.sqrt(Math.abs(area)) / 260) * 2;

  return { score, q, minR, longest, area, sampled, bbox: [bboxX, bboxZ], aspect };
}

/* ----------------------------------------------------------- authoring --- */
function proposeSegments(cfg, rng) {
  const cornerTarget = Math.round(range(rng, cfg.cornerRange[0], cfg.cornerRange[1]));
  const angles = [];
  for (let i = 0; i < cornerTarget; i++) {
    const roll = rng();
    let angle;
    if (roll < 0.1) angle = range(rng, 140, 180);
    else if (roll < 0.25) angle = range(rng, 100, 140);
    else if (roll < 0.75) angle = range(rng, 50, 100);
    else angle = range(rng, 25, 50);
    angles.push((rng() < 0.28 ? -1 : 1) * angle);
  }
  const sum = angles.reduce((a, b) => a + b, 0);
  const fix = 360 - sum;
  for (let i = 0; i < angles.length; i++) angles[i] += fix / angles.length;
  for (let i = 0; i < angles.length; i++) {
    angles[i] = Math.round(angles[i] * 2) / 2;
    if (Math.abs(angles[i]) < 12) angles[i] = Math.sign(angles[i] || 1) * 12;
  }

  const straightTarget = cfg.targetLengthM * range(rng, 0.42, 0.6);
  const straights = [];
  for (let i = 0; i < angles.length; i++) straights.push(range(rng, 0.35, 1.0));
  const totalW = straights.reduce((a, b) => a + b, 0);
  const longestIdx = Math.floor(rng() * angles.length);
  for (let i = 0; i < straights.length; i++) {
    straights[i] = (straightTarget * straights[i]) / totalW;
    if (i === longestIdx) straights[i] += straightTarget * cfg.straightBias * 0.9;
    if (rng() < cfg.chicaneBias) straights[i] *= 0.45;
    straights[i] = clamp(straights[i], 45, 1400);
  }

  const radiusBase = range(rng, cfg.radiusRange[0], cfg.radiusRange[1]);
  const segs = [];
  for (let i = 0; i < angles.length; i++) {
    const flat = Math.min(Math.abs(angles[i]), 120);
    let r = radiusBase * range(rng, 0.6, 1.5);
    if (flat > 140) r *= 0.45;
    segs.push(['s', Number(straights[i].toFixed(1))]);
    segs.push(['t', angles[i], Number(clamp(r, 12, 900).toFixed(1))]);
  }
  return segs;
}

/* -------------------------------------------------------------- search --- */
const results = [];

for (const cfg of CIRCUITS) {
  const rng = mulberry32(cfg.seed);
  let best = null;
  let valid = 0;
  const attempts = 900;

  for (let attempt = 0; attempt < attempts; attempt++) {
    const segs = proposeSegments(cfg, rng);
    let pts = integrate(segs, cfg.rotateDeg);
    const rawGap = Math.hypot(...gapOf(pts));
    const rawLength = perimeterOf(pts);
    if (rawGap > rawLength * 0.35) continue;
    pts = closeLoop(pts, rawLength);
    const gap = Math.hypot(...gapOf(pts));
    if (gap > 1.5) continue;

    const scale = cfg.targetLengthM / perimeterOf(pts);
    const scored = scoreCandidate(cfg, pts, scale);
    if (!scored) continue;
    valid++;
    if (!best || scored.score < best.score) best = { ...scored, segs, pts, scale, gap };
  }

  if (!best) throw new Error(`no valid layout found for ${cfg.id}`);

  // Refine the winner: minimal corrections keep straights straight and close
  // the loop in position and heading.
  const refined = refineClosure(best.segs, cfg.rotateDeg);
  const refinedScale = cfg.targetLengthM / perimeterOf(refined.pts);
  const refinedScored = scoreCandidate(cfg, refined.pts, refinedScale);
  const accepted = refined.gap < 1.5 && refined.headingError < 0.01 && refinedScored !== null;
  if (accepted) {
    best = { ...refinedScored, segs: refined.segs, pts: refined.pts, scale: refinedScale, gap: refined.gap };
  }

  // Final geometry at target length, centred on the origin.
  const metricPts = best.pts.map((p) => ({ ...p, x: p.x * best.scale, z: p.z * best.scale, s: p.s * best.scale }));
  const sampled = resample(metricPts, 4);
  const xs = sampled.map((p) => p[0]);
  const zs = sampled.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const controlPoints = sampled.map(([x, z]) => [Number((x - cx).toFixed(1)), Number((z - cz).toFixed(1))]);

  const finalMetrics = scoreCandidate(cfg, best.pts, best.scale);
  const corners = best.segs.filter((s) => s[0] === 't').length;
  const lengthM = perimeterOf(controlPoints);
  const bboxX = Math.max(...xs) - Math.min(...xs);
  const bboxZ = Math.max(...zs) - Math.min(...zs);

  results.push({
    cfg,
    controlPoints,
    stats: {
      lengthM,
      corners,
      minRadiusM: finalMetrics.minR,
      longestStraightM: finalMetrics.longest,
      quotient: finalMetrics.q,
      bboxM: [bboxX, bboxZ],
      validCandidates: valid,
      closureGapM: best.gap,
      refinementAccepted: accepted,
      netTurnDeg: refined.netTurn,
      headingErrorDeg: (refined.headingError * 180) / Math.PI,
    },
  });

  console.log(
    `✓ ${cfg.id.padEnd(13)} ${(lengthM / 1000).toFixed(2)} km · ${corners} corners · ` +
      `Rmin ${finalMetrics.minR.toFixed(0)} m · straight ${finalMetrics.longest.toFixed(0)} m · ` +
      `Q ${finalMetrics.q.toFixed(2)} · ${bboxX.toFixed(0)}×${bboxZ.toFixed(0)} m · ` +
      `turn ${refined.netTurn.toFixed(2)}° · gap ${(best.gap).toFixed(2)} m · hdg ${((refined.headingError * 180) / Math.PI).toFixed(3)}° · ` +
      `${accepted ? 'refined' : 'field'} · ${valid}/${attempts}`,
  );
}

/* --------------------------------------------------------------- output --- */
const layouts = {};
for (const r of results) layouts[r.cfg.id] = { targetLengthM: r.cfg.targetLengthM, controlPoints: r.controlPoints };

const preview = results.map((r) => ({
  id: r.cfg.id,
  name: r.cfg.name,
  city: r.cfg.city,
  direction: r.cfg.direction,
  ...r.stats,
  points: r.controlPoints,
}));

writeFileSync(new URL('../src/data/track-layouts.json', import.meta.url), JSON.stringify(layouts, null, 1) + '\n');
writeFileSync(new URL('../tmp/track-preview.json', import.meta.url), JSON.stringify(preview, null, 1));
