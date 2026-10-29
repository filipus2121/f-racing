import type { UnitSystem } from './types';

/** Presentation-layer formatting. The simulation only ever sees SI units. */

export function formatLapTime(seconds: number, compact = false): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return compact ? '--.-' : '--:--.---';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  if (compact || minutes === 0) {
    return minutes > 0 ? `${minutes}:${rest.toFixed(3).padStart(6, '0')}` : rest.toFixed(3);
  }
  return `${minutes}:${rest.toFixed(3).padStart(6, '0')}`;
}

export function formatDelta(seconds: number): string {
  const sign = seconds >= 0 ? '+' : '−';
  return `${sign}${Math.abs(seconds).toFixed(3)}`;
}

export function formatDistance(m: number, units: UnitSystem): string {
  if (units === 'imperial') {
    const miles = m / 1609.344;
    return miles >= 0.1 ? `${miles.toFixed(2)} mi` : `${Math.round(m * 3.28084)} ft`;
  }
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} м`;
}

export function formatSpeed(kph: number, units: UnitSystem): string {
  return units === 'imperial' ? `${Math.round(kph * 0.621371)} mph` : `${Math.round(kph)} км/ч`;
}

export function formatMass(kg: number, units: UnitSystem): string {
  return units === 'imperial' ? `${Math.round(kg * 2.20462)} lb` : `${Math.round(kg)} кг`;
}

export function formatPower(kw: number, units: UnitSystem): string {
  return units === 'imperial' ? `${Math.round(kw * 1.34102)} hp` : `${Math.round(kw * 1.35962)} л.с.`;
}

export function formatTorque(nm: number, units: UnitSystem): string {
  return units === 'imperial' ? `${Math.round(nm * 0.737562)} lb·ft` : `${Math.round(nm)} Н·м`;
}

export function formatTemp(celsius: number, units: UnitSystem): string {
  return units === 'imperial' ? `${Math.round((celsius * 9) / 5 + 32)} °F` : `${Math.round(celsius)} °C`;
}

export function titleCase(value: string): string {
  return value.replace(/(^|\s|-)(\p{L})/gu, (m) => m.toUpperCase());
}

/** Monospace-friendly fixed column, used in tables. */
export function pad(value: string, length: number): string {
  return value.length >= length ? value : value + ' '.repeat(length - value.length);
}
