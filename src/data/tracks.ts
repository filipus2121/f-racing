import type { TrackGeometry, TrackSpec } from '../core/types';
import { buildTrackGeometry } from '../core/track';
import layouts from './track-layouts.json';

interface LayoutFile {
  targetLengthM: number;
  controlPoints: number[][];
}

const LAYOUTS = layouts as unknown as Record<string, LayoutFile>;

/**
 * Our own circuits. Layouts are designed by scripts/gen-tracks.mjs (deterministic
 * search, validated for closure, self-intersection and corner radii); this file
 * supplies the sporting metadata.
 */
const SPECS: TrackSpec[] = [
  {
    id: 'volkovo',
    name: 'Volkovo Circuit',
    city: 'Minsk',
    countryRu: 'Беларусь',
    countryEn: 'Belarus',
    countryCode: 'BY',
    widthM: 12,
    direction: 'cw',
    controlPoints: [],
    elevationM: 18,
    sectorSplits: [0.34, 0.67, 1],
    referenceLapS: 95.4,
    accent: '#38d6e6',
    tagsRu: ['Техничная', 'Средняя скорость', 'Домашняя трасса'],
    tagsEn: ['Technical', 'Medium speed', 'Home track'],
  },
  {
    id: 'aurelia',
    name: 'Aurelia Park',
    city: 'Tuscany',
    countryRu: 'Италия',
    countryEn: 'Italy',
    countryCode: 'IT',
    widthM: 13,
    direction: 'cw',
    controlPoints: [],
    elevationM: 62,
    sectorSplits: [0.31, 0.66, 1],
    referenceLapS: 138.2,
    accent: '#ff4a1c',
    tagsRu: ['Быстрые повороты', 'Перепад высот', 'Классика'],
    tagsEn: ['Fast corners', 'Elevation', 'Classic'],
  },
  {
    id: 'nordkap',
    name: 'Nordkap Ring',
    city: 'Nordland',
    countryRu: 'Норвегия',
    countryEn: 'Norway',
    countryCode: 'NO',
    widthM: 11,
    direction: 'ccw',
    controlPoints: [],
    elevationM: 44,
    sectorSplits: [0.36, 0.7, 1],
    referenceLapS: 108.9,
    accent: '#b18cff',
    tagsRu: ['Тесная', 'Шиканы', 'Обочины близко'],
    tagsEn: ['Narrow', 'Chicanes', 'Barriers close'],
  },
  {
    id: 'sable-ridge',
    name: 'Sable Ridge',
    city: 'Nevada',
    countryRu: 'США',
    countryEn: 'United States',
    countryCode: 'US',
    widthM: 14,
    direction: 'cw',
    controlPoints: [],
    elevationM: 96,
    sectorSplits: [0.33, 0.68, 1],
    referenceLapS: 152.6,
    accent: '#ffc53d',
    tagsRu: ['Длинные прямые', 'Пустыня', 'Высокая скорость'],
    tagsEn: ['Long straights', 'Desert', 'High speed'],
  },
  {
    id: 'monza',
    name: 'Autodromo di Monza',
    city: 'Monza',
    countryRu: 'Италия',
    countryEn: 'Italy',
    countryCode: 'IT',
    widthM: 13,
    direction: 'cw',
    controlPoints: [],
    elevationM: 14,
    sectorSplits: [0.33, 0.66, 1],
    // Long straights, only nine corners: the lap lives on straight-line speed,
    // and without the Rettifilo chicane the run from Parabolica to Curva Grande
    // is over 1.4 km.
    referenceLapS: 103.5,
    accent: '#e01b2b',
    tagsRu: ['Без Реттифило', 'Длинные прямые', 'Высокая скорость'],
    tagsEn: ['No Rettifilo', 'Long straights', 'High speed'],
    // Named after the real corners. With the Rettifilo chicane gone, Curva
    // Grande is the first corner of the lap, so the numbering would lie anyway.
    // Names are proper nouns, so they stay the same in both languages; whether
    // the corner goes left or right is already shown by the HUD arrow.
    cornerNames: [
      'Curva Grande',
      'Roggia 1',
      'Roggia 2',
      'Lesmo 1',
      'Lesmo 2',
      'Ascari 1',
      'Ascari 2',
      'Ascari 3',
      'Parabolica',
    ],
  },
  {
    id: 'kestrel-bay',
    name: 'Kestrel Bay',
    city: 'Victoria',
    countryRu: 'Австралия',
    countryEn: 'Australia',
    countryCode: 'AU',
    widthM: 10.5,
    direction: 'ccw',
    controlPoints: [],
    elevationM: 12,
    sectorSplits: [0.35, 0.69, 1],
    referenceLapS: 84.7,
    accent: '#7ee787',
    tagsRu: ['Городская', 'Стены', 'Короткая'],
    tagsEn: ['Street', 'Walls', 'Short lap'],
  },
];

export const TRACK_SPECS: TrackSpec[] = SPECS.map((spec) => {
  const layout = LAYOUTS[spec.id];
  if (!layout) throw new Error(`missing layout for track "${spec.id}"`);
  return {
    ...spec,
    controlPoints: layout.controlPoints.map(([x, z]) => ({ x: x ?? 0, z: z ?? 0 })),
  };
});

const geometryCache = new Map<string, TrackGeometry>();

export function getTrackGeometry(id: string): TrackGeometry {
  const cached = geometryCache.get(id);
  if (cached) return cached;
  const spec = TRACK_SPECS.find((s) => s.id === id) ?? TRACK_SPECS[0]!;
  const geometry = buildTrackGeometry(spec);
  geometryCache.set(spec.id, geometry);
  return geometry;
}

export function getTrackSpec(id: string): TrackSpec {
  return TRACK_SPECS.find((s) => s.id === id) ?? TRACK_SPECS[0]!;
}
