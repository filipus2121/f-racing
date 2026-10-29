import type { CarSpec } from '../core/types';
import type { AeroDamage } from './aero';

/**
 * Damage, modelled part by part.
 *
 * The brief was "like iRacing": a heavy shunt is the easy part, the hard part is
 * that a *grazing* contact has to leave a mark. So this is not a single health
 * bar. There are body panels, four corners of suspension, four wheels, an
 * engine, a gearbox and a set of bolt-on aerodynamic parts, and every one of
 * them gets worse in its own way:
 *
 *  - A light kiss against the Armco folds nothing, but it scuffs the paint and
 *    adds to `scuffs` — which is what you see and what the stewards note.
 *  - A proper hit dents a panel and bends the nearest corner of the suspension.
 *  - A wheel that takes the impact square on loses grip and, past a threshold,
 *    punctures.
 *  - Aerodynamic parts *hang on* after damage and then let go: integrity falls
 *    with speed and vibration, so a car that keeps lapping with a bent wing will
 *    eventually lose it — and the handling changes the instant it goes.
 *
 * Everything is deterministic. There is no `Math.random()` in here: the same
 * sequence of contacts always produces the same damage, or a replay is fiction.
 */

export type PanelId = 'nose' | 'frontLeft' | 'frontRight' | 'sideLeft' | 'sideRight' | 'rear' | 'floor';

export type ImpactPoint =
  | 'front'
  | 'front-left'
  | 'front-right'
  | 'left'
  | 'right'
  | 'rear'
  | 'rear-left'
  | 'rear-right';

export type DetachableId =
  | 'splitter'
  | 'front-endplate-left'
  | 'front-endplate-right'
  | 'rear-wing'
  | 'diffuser'
  | 'mirror-left'
  | 'mirror-right';

export interface DamageSnapshot {
  total: number;
  panels: Record<PanelId, number>;
  suspension: [number, number, number, number];
  wheels: [number, number, number, number];
  aero: AeroDamage;
  engine: number;
  gearbox: number;
  scuffs: number;
  /** Paint wear, 0…1: what the bodywork looks like. */
  bodyWear: number;
  detached: DetachableId[];
  punctures: [boolean, boolean, boolean, boolean];
  /** True when a corner has lost its wheel: the car cannot be driven. */
  wheelOff: boolean;
}

export interface Impact {
  /** Kinetic energy the car gave up in the contact, joules. */
  energyJ: number;
  /** Closing speed into the object, m/s. What folds metal is speed, not energy. */
  closingSpeedMs: number;
  point: ImpactPoint;
  /** Speed along the wall, m/s — scrapes are long and shallow. */
  alongSpeedMs: number;
  /** Multiplier for what was hit: tyres absorb, concrete does not. */
  severity: number;
}

/**
 * Energy thresholds, joules.
 *
 * 1290 kg at 3 m/s into a wall is 5.8 kJ — a mistake you drive away from with a
 * scuffed corner. At 15 m/s it is 145 kJ — the car is done for the day.
 */
const SCUFF_J = 2000; // 1.8 m/s into a wall: paint, not metal
const DENT_J = 12000; // 4.3 m/s: a folded corner and a bent bracket
const HEAVY_J = 60000; // 9.6 m/s: suspension and aero parts
const CATASTROPHIC_J = 200000; // 17.6 m/s: the car is done

interface PanelSpec {
  id: PanelId;
  /** Fraction of the impact energy this panel soaks up for a given hit. */
  share: Record<ImpactPoint, number>;
}

/** Which panel takes how much of a hit, by where it landed. */
const PANELS: PanelSpec[] = [
  {
    id: 'nose',
    share: { front: 1, 'front-left': 0.7, 'front-right': 0.7, left: 0.1, right: 0.1, rear: 0.05, 'rear-left': 0.05, 'rear-right': 0.05 },
  },
  {
    id: 'frontLeft',
    share: { front: 0.35, 'front-left': 1, 'front-right': 0.1, left: 0.7, right: 0.05, rear: 0.05, 'rear-left': 0.1, 'rear-right': 0.02 },
  },
  {
    id: 'frontRight',
    share: { front: 0.35, 'front-left': 0.1, 'front-right': 1, left: 0.05, right: 0.7, rear: 0.05, 'rear-left': 0.02, 'rear-right': 0.1 },
  },
  {
    id: 'sideLeft',
    share: { front: 0.15, 'front-left': 0.4, 'front-right': 0.05, left: 1, right: 0.1, rear: 0.15, 'rear-left': 0.4, 'rear-right': 0.05 },
  },
  {
    id: 'sideRight',
    share: { front: 0.15, 'front-left': 0.05, 'front-right': 0.4, left: 0.1, right: 1, rear: 0.15, 'rear-left': 0.05, 'rear-right': 0.4 },
  },
  {
    id: 'rear',
    share: { front: 0.05, 'front-left': 0.05, 'front-right': 0.05, left: 0.15, right: 0.15, rear: 1, 'rear-left': 0.7, 'rear-right': 0.7 },
  },
  {
    id: 'floor',
    share: { front: 0.25, 'front-left': 0.15, 'front-right': 0.15, left: 0.25, right: 0.25, rear: 0.3, 'rear-left': 0.2, 'rear-right': 0.2 },
  },
];

/**
 * How much of a hit each corner takes, by where the car was struck.
 * Order is front-left, front-right, rear-left, rear-right.
 */
const CORNERS: Record<ImpactPoint, [number, number, number, number]> = {
  front: [0.45, 0.45, 0.05, 0.05],
  'front-left': [1, 0.25, 0.1, 0.02],
  'front-right': [0.25, 1, 0.02, 0.1],
  left: [0.45, 0.2, 0.35, 0.1],
  right: [0.2, 0.45, 0.1, 0.35],
  rear: [0.05, 0.05, 0.45, 0.45],
  'rear-left': [0.05, 0.02, 1, 0.15],
  'rear-right': [0.02, 0.05, 0.15, 1],
};

interface DetachableSpec {
  id: DetachableId;
  panel: PanelId;
  /** Mirrors only lose the side that was hit. */
  side?: 'left' | 'right';
  /** The panel has to be this damaged before the bolts start to go. */
  threshold: number;
  /** A single hit above this energy takes it off immediately, joules. */
  snapEnergyJ: number;
  aeroFront: number;
  aeroRear: number;
  aeroFloor: number;
}

const DETACHABLES: DetachableSpec[] = [
  { id: 'splitter', panel: 'nose', threshold: 0.35, snapEnergyJ: 45000, aeroFront: 0.3, aeroRear: 0, aeroFloor: 0.12 },
  { id: 'front-endplate-left', panel: 'frontLeft', threshold: 0.5, snapEnergyJ: 70000, aeroFront: 0.1, aeroRear: 0, aeroFloor: 0 },
  { id: 'front-endplate-right', panel: 'frontRight', threshold: 0.5, snapEnergyJ: 70000, aeroFront: 0.1, aeroRear: 0, aeroFloor: 0 },
  { id: 'rear-wing', panel: 'rear', threshold: 0.45, snapEnergyJ: 55000, aeroFront: 0, aeroRear: 0.5, aeroFloor: 0 },
  { id: 'diffuser', panel: 'floor', threshold: 0.55, snapEnergyJ: 80000, aeroFront: 0, aeroRear: 0.05, aeroFloor: 0.25 },
  { id: 'mirror-left', panel: 'frontLeft', side: 'left', threshold: 0.3, snapEnergyJ: 26000, aeroFront: 0.02, aeroRear: 0, aeroFloor: 0 },
  { id: 'mirror-right', panel: 'frontRight', side: 'right', threshold: 0.3, snapEnergyJ: 26000, aeroFront: 0.02, aeroRear: 0, aeroFloor: 0 },
];

const EMPTY_PANELS = (): Record<PanelId, number> => ({
  nose: 0,
  frontLeft: 0,
  frontRight: 0,
  sideLeft: 0,
  sideRight: 0,
  rear: 0,
  floor: 0,
});

export class DamageModel {
  /** Scuffs are not damage in the performance sense, but they are damage. */
  scuffs = 0;
  /** 0…1, how filthy and scratched the paintwork looks. */
  bodyWear = 0;

  private panels = EMPTY_PANELS();
  private suspension: [number, number, number, number] = [0, 0, 0, 0];
  private wheelDamage: [number, number, number, number] = [0, 0, 0, 0];
  private punctures: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private engineDamage = 0;
  private gearboxDamage = 0;
  private engineHeat = 0;
  private integrity: Record<DetachableId, number> = {
    splitter: 1,
    'front-endplate-left': 1,
    'front-endplate-right': 1,
    'rear-wing': 1,
    diffuser: 1,
    'mirror-left': 1,
    'mirror-right': 1,
  };
  private detached: DetachableId[] = [];
  private lastDetached: DetachableId | null = null;
  private timeS = 0;

  /** Dry mass, used to turn an impact energy into a closing speed. */
  readonly massKg: number;

  constructor(car: CarSpec) {
    this.massKg = car.massKg + car.driverMassKg;
  }

  reset(): void {
    this.scuffs = 0;
    this.bodyWear = 0;
    this.panels = EMPTY_PANELS();
    this.suspension = [0, 0, 0, 0];
    this.wheelDamage = [0, 0, 0, 0];
    this.punctures = [false, false, false, false];
    this.engineDamage = 0;
    this.gearboxDamage = 0;
    this.engineHeat = 0;
    this.integrity = {
      splitter: 1,
      'front-endplate-left': 1,
      'front-endplate-right': 1,
      'rear-wing': 1,
      diffuser: 1,
      'mirror-left': 1,
      'mirror-right': 1,
    };
    this.detached = [];
    this.lastDetached = null;
    this.timeS = 0;
  }

  /**
   * A contact with something solid.
   *
   * Returns what happened so the caller can make a noise about it: the HUD, the
   * crash sound and the "you just lost your wing" message all hang off this.
   */
  impact(hit: Impact): { detached: DetachableId[]; scuffOnly: boolean; severity: number } {
    const energy = Math.max(0, hit.energyJ) * hit.severity;
    // A long shallow scrape along a wall is a scuff even when the total energy
    // is large: it is the closing speed that folds metal, not the distance.
    const closing = clamp(hit.closingSpeedMs / 12, 0, 1);

    if (energy < SCUFF_J) {
      this.addScuff(energy / SCUFF_J);
      return { detached: [], scuffOnly: true, severity: energy / SCUFF_J };
    }

    const scale =
      energy < DENT_J
        ? 0.28 * (energy / DENT_J)
        : energy < HEAVY_J
          ? 0.28 + 0.5 * ((energy - DENT_J) / (HEAVY_J - DENT_J))
          : energy < CATASTROPHIC_J
            ? 0.78 + 0.17 * ((energy - HEAVY_J) / (CATASTROPHIC_J - HEAVY_J))
            : 0.97;

    for (const panel of PANELS) {
      const share = panel.share[hit.point];
      if (share <= 0) continue;
      // Same energy does less to a big panel than to a small one, and repeated
      // hits accumulate.
      this.panels[panel.id] = clamp(this.panels[panel.id] + scale * share * (0.55 + 0.45 * closing), 0, 1);
    }

    // Suspension: the corner that took the hit, and a little of its neighbour.
    const corners = CORNERS[hit.point];
    for (let index = 0; index < 4; index += 1) {
      const share = corners[index]!;
      if (share <= 0) continue;
      const bend = scale * share * (energy >= HEAVY_J ? 1.15 : 0.8);
      this.suspension[index] = clamp(this.suspension[index]! + bend, 0, 1);
      this.wheelDamage[index] = clamp(this.wheelDamage[index]! + bend * 0.7, 0, 1);
      if (this.wheelDamage[index]! >= 0.92) this.punctures[index] = true;
    }

    // Engine and gearbox live in different places: a rear hit hurts the gearbox,
    // a square front hit hurts the cooling pack.
    if (hit.point === 'front' || hit.point === 'front-left' || hit.point === 'front-right') {
      this.engineDamage = clamp(this.engineDamage + scale * 0.55, 0, 1);
    }
    if (hit.point === 'rear' || hit.point === 'rear-left' || hit.point === 'rear-right') {
      this.gearboxDamage = clamp(this.gearboxDamage + scale * 0.45, 0, 1);
    }

    // Bolt-on parts: an immediate snap on a big hit, otherwise integrity loss.
    const detachedNow: DetachableId[] = [];
    const hitSide = hit.point.includes('left') ? 'left' : hit.point.includes('right') ? 'right' : null;
    for (const part of DETACHABLES) {
      if (this.detached.includes(part.id)) continue;
      if (part.side && hitSide !== part.side) continue;
      const panelDamage = this.panels[part.panel];
      if (panelDamage > part.threshold) {
        this.integrity[part.id] = Math.max(0, this.integrity[part.id] - scale * 0.35 * (panelDamage - part.threshold) * 3.2);
      }
      // A single hit only snaps a part it actually hit hard: the rear wing does
      // not fall off because the nose went into a wall.
      const panelShare = PANELS.find((panel) => panel.id === part.panel)?.share[hit.point] ?? 0;
      const snapped = energy * panelShare >= part.snapEnergyJ && panelDamage > part.threshold + 0.12;
      if (snapped || this.integrity[part.id] <= 0) {
        this.detach(part.id, false);
        detachedNow.push(part.id);
      }
    }

    this.bodyWear = clamp(this.bodyWear + scale * 0.4, 0, 1);
    this.addScuff(Math.max(0.25, scale));
    if (scale < 0.05) return { detached: detachedNow, scuffOnly: true, severity: scale };
    return { detached: detachedNow, scuffOnly: false, severity: scale };
  }

  /** Paint, not metal: a kerb strike, a cone, a long scrape down the Armco. */
  addScuff(amount = 1): void {
    this.scuffs += Math.max(1, Math.round(amount * 3));
    this.bodyWear = clamp(this.bodyWear + 0.015 * amount, 0, 1);
  }

  /** Progressive effects: heat, parts working loose. Called every frame. */
  update(dt: number, speedMs: number): void {
    this.timeS += dt;
    const speed = Math.abs(speedMs);

    // A damaged cooling pack overheats and then derates: it is not the crash
    // that ends the race, it is the twenty laps after it.
    if (this.engineDamage > 0.35) {
      this.engineHeat = clamp(this.engineHeat + dt * (0.004 + this.engineDamage * 0.01) * (0.4 + speed / 60), 0, 1);
    } else {
      this.engineHeat = clamp(this.engineHeat - dt * 0.02, 0, 1);
    }

    // Loose parts fall off at speed, eventually.
    for (const part of DETACHABLES) {
      if (this.detached.includes(part.id)) continue;
      const panelDamage = this.panels[part.panel];
      if (panelDamage <= part.threshold) continue;
      const looseness = (panelDamage - part.threshold) / Math.max(0.05, 1 - part.threshold);
      const vibration = 0.25 + speed / 90;
      this.integrity[part.id] = clamp(this.integrity[part.id] - dt * looseness * vibration * 0.4, 0, 1);
      if (this.integrity[part.id] <= 0) this.detach(part.id, true);
    }
  }

  /** `notify` is for parts that let go on their own, which the HUD announces. */
  private detach(id: DetachableId, notify: boolean): void {
    if (this.detached.includes(id)) return;
    this.detached.push(id);
    if (notify) this.lastDetached = id;
    this.integrity[id] = 0;
  }

  /** Remove and return the last part that came off, for the HUD banner. */
  takeDetachedNotice(): DetachableId | null {
    const notice = this.lastDetached;
    this.lastDetached = null;
    return notice;
  }

  /* ------------------------------------------------------------ effects -- */

  get aeroDamage(): AeroDamage {
    let front = 0.55 * this.panels.nose + 0.25 * this.panels.frontLeft + 0.25 * this.panels.frontRight + 0.15 * this.panels.floor;
    let rear = 0.5 * this.panels.rear;
    let floor = 0.7 * this.panels.floor;
    for (const id of this.detached) {
      const part = DETACHABLES.find((candidate) => candidate.id === id);
      if (!part) continue;
      front += part.aeroFront;
      rear += part.aeroRear;
      floor += part.aeroFloor;
    }
    return { front: clamp(front, 0, 1), rear: clamp(rear, 0, 1), floor: clamp(floor, 0, 1) };
  }

  /** Engine still makes this much of its power. */
  get powerMultiplier(): number {
    return clamp((1 - 0.62 * this.engineDamage) * (1 - 0.45 * this.engineHeat), 0.08, 1);
  }

  get shiftTimeMultiplier(): number {
    return 1 + 1.4 * this.gearboxDamage;
  }

  /** Per-wheel grip scale, 1 = like new. */
  gripMultiplier(index: number): number {
    const bend = this.suspension[index]!;
    // A corner bent to the stop has lost its wheel: it carries the car on the
    // brake disc, and the car does not drive away from that.
    if (bend >= 0.95) return 0.05;
    const wheel = this.wheelDamage[index]!;
    const puncture = this.punctures[index] ? 0.45 : 1;
    return clamp((1 - 0.42 * bend) * (1 - 0.35 * wheel) * puncture, 0.12, 1);
  }

  /** A bent corner pulls the steering: radians of trim. */
  get steerBias(): number {
    const front = this.suspension[0]! - this.suspension[1]!;
    const rear = this.suspension[2]! - this.suspension[3]!;
    return 0.035 * front + 0.012 * rear;
  }

  /** Ride height lost to a bent floor, metres (positive = lower). */
  get rideHeightDrop(): number {
    return 0.012 * this.panels.floor + (this.detached.includes('splitter') ? 0.006 : 0);
  }

  get wheelOff(): boolean {
    return this.suspension.some((value) => value >= 0.98);
  }

  /** True when the car is too bent to continue; the session decides what to do. */
  get isWriteOff(): boolean {
    return this.wheelOff || this.total >= 0.96;
  }

  get total(): number {
    const panels = Object.values(this.panels);
    const panelAverage = panels.reduce((sum, value) => sum + value, 0) / panels.length;
    const suspensionAverage = this.suspension.reduce((sum, value) => sum + value, 0) / 4;
    const aero = this.aeroDamage;
    const aeroAverage = (aero.front + aero.rear + aero.floor) / 3;
    const worstCorner = Math.max(...this.suspension);
    const summary =
      0.38 * panelAverage + 0.28 * suspensionAverage + 0.2 * aeroAverage + 0.14 * Math.max(this.engineDamage, this.gearboxDamage);
    // A corner that is bent to the stop is a dead car, and the average must not
    // be allowed to hide it.
    return clamp(Math.max(summary, worstCorner * 0.9 + summary * 0.1), 0, 1);
  }

  snapshot(): DamageSnapshot {
    return {
      total: this.total,
      panels: { ...this.panels },
      suspension: [...this.suspension],
      wheels: [...this.wheelDamage],
      aero: this.aeroDamage,
      engine: this.engineDamage,
      gearbox: this.gearboxDamage,
      scuffs: this.scuffs,
      bodyWear: this.bodyWear,
      detached: [...this.detached],
      punctures: [...this.punctures],
      wheelOff: this.wheelOff,
    };
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
