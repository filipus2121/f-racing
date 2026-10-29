import type { WeatherPreset, WeatherPresetId } from '../core/types';

/**
 * Weather presets. `gripMultiplier` is the aggregate effect on the tyre
 * contact patch: a wet track does not simply scale μ, but for the first
 * vertical slice this is the number the physics core consumes, and it is kept
 * physically plausible (standing water roughly halves peak grip).
 */
export const WEATHER: WeatherPreset[] = [
  {
    id: 'dry-clear',
    airTempC: 24,
    trackTempC: 38,
    rainMmH: 0,
    standingWater: 0,
    humidityPct: 42,
    windKph: 9,
    windDirDeg: 210,
    cloudPct: 8,
    stability: 0.95,
    gripMultiplier: 1,
  },
  {
    id: 'dry-overcast',
    airTempC: 17,
    trackTempC: 22,
    rainMmH: 0,
    standingWater: 0,
    humidityPct: 68,
    windKph: 15,
    windDirDeg: 300,
    cloudPct: 88,
    stability: 0.9,
    gripMultiplier: 1,
  },
  {
    id: 'damp',
    airTempC: 15,
    trackTempC: 17,
    rainMmH: 0.4,
    standingWater: 0.12,
    humidityPct: 84,
    windKph: 12,
    windDirDeg: 260,
    cloudPct: 96,
    stability: 0.7,
    gripMultiplier: 0.86,
  },
  {
    id: 'light-rain',
    airTempC: 13,
    trackTempC: 14,
    rainMmH: 2.2,
    standingWater: 0.34,
    humidityPct: 92,
    windKph: 18,
    windDirDeg: 240,
    cloudPct: 100,
    stability: 0.55,
    gripMultiplier: 0.68,
  },
  {
    id: 'heavy-rain',
    airTempC: 11,
    trackTempC: 12,
    rainMmH: 8.5,
    standingWater: 0.72,
    humidityPct: 97,
    windKph: 26,
    windDirDeg: 220,
    cloudPct: 100,
    stability: 0.35,
    gripMultiplier: 0.5,
  },
  {
    id: 'storm',
    airTempC: 9,
    trackTempC: 10,
    rainMmH: 22,
    standingWater: 0.96,
    humidityPct: 99,
    windKph: 48,
    windDirDeg: 200,
    cloudPct: 100,
    stability: 0.15,
    gripMultiplier: 0.38,
  },
];

export function getWeather(id: WeatherPresetId): WeatherPreset {
  return WEATHER.find((w) => w.id === id) ?? WEATHER[0]!;
}

/** Is the session wet enough to require wet tyres and trigger flag logic? */
export function isWet(weather: WeatherPreset): boolean {
  return weather.standingWater > 0.2 || weather.rainMmH > 0.5;
}

/** 0 = night, 1 = noon. Used to pick sky colours and headlights. */
export function daylightFactor(timeOfDay: string): number {
  const [h, m] = timeOfDay.split(':').map(Number);
  const hours = (h ?? 12) + (m ?? 0) / 60;
  if (hours <= 5 || hours >= 21) return 0;
  if (hours < 7) return (hours - 5) / 2;
  if (hours > 19) return (21 - hours) / 2;
  return Math.min(1, 0.55 + Math.sin(((hours - 7) / 12) * Math.PI) * 0.45);
}
