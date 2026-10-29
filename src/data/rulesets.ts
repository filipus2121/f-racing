import type { Ruleset, RulesetPresetId, SessionPlan } from '../core/types';

/**
 * Rule books. Three presets that correspond to how real series are run, and a
 * custom preset that starts from `club` and is edited by the user.
 *
 * These values are what the race director's logic will execute, so they are
 * written as concrete numbers, not vibes: a track-limits tolerance in
 * centimetres, a speed cap under yellow in km/h, a minimum safety-car period
 * in laps.
 */

const club: Ruleset = {
  presetId: 'club',
  trackLimits: {
    enabled: true,
    toleranceCm: 30,
    warningsBeforePenalty: 3,
    severity: 'warning',
    applyAtRaceEnd: false,
    expiryLaps: 3,
  },
  yellowFlags: {
    enabled: true,
    mode: 'sector',
    minDurationS: 15,
    speedLimitKph: 80,
    noOvertaking: true,
    reactionTimeS: 1.5,
  },
  safetyCar: {
    enabled: false,
    deployOnStoppedCars: 1,
    deployOnDebris: false,
    deployOnMajorContact: false,
    minLaps: 1,
    maxLaps: 4,
    lappedCarsWaveAround: true,
    restartType: 'rolling',
    restartWarningLaps: 1,
  },
  redFlag: {
    enabled: true,
    onMajorCrash: true,
    onBarrierDamage: false,
    onSevereWeather: true,
    stoppedCarsThreshold: 3,
    minStoppageS: 120,
    restartType: 'standing',
  },
  contact: {
    avoidableContact: 'review',
    incidentPoints: true,
    scale: { contact: 2, offTrack: 1, heavy: 4 },
    safetyRatingThreshold: 2.5,
  },
  damage: {
    mode: 'mechanical',
    dnfThresholdPct: 85,
    repairPer10PctS: 35,
  },
  stewards: {
    mode: 'automatic',
    reviewWindowS: 30,
    autoSeverityCap: 'time-penalty',
  },
  formationLap: {
    enabled: true,
    startType: 'standing',
    minSpeedKph: 60,
  },
  pit: {
    enabled: true,
    minStopS: 4,
    refuelling: true,
    tyreChange: true,
    closedUnlessEmergency: false,
    pitLaneSpeedKph: 60,
  },
};

const pro: Ruleset = {
  presetId: 'pro',
  trackLimits: {
    enabled: true,
    toleranceCm: 0,
    warningsBeforePenalty: 1,
    severity: 'time-penalty',
    applyAtRaceEnd: false,
    expiryLaps: 3,
  },
  yellowFlags: {
    enabled: true,
    mode: 'sector',
    minDurationS: 20,
    speedLimitKph: 80,
    noOvertaking: true,
    reactionTimeS: 1,
  },
  safetyCar: {
    enabled: true,
    deployOnStoppedCars: 1,
    deployOnDebris: true,
    deployOnMajorContact: true,
    minLaps: 2,
    maxLaps: 5,
    lappedCarsWaveAround: true,
    restartType: 'rolling',
    restartWarningLaps: 1,
  },
  redFlag: {
    enabled: true,
    onMajorCrash: true,
    onBarrierDamage: true,
    onSevereWeather: true,
    stoppedCarsThreshold: 2,
    minStoppageS: 180,
    restartType: 'standing',
  },
  contact: {
    avoidableContact: 'penalty',
    incidentPoints: true,
    scale: { contact: 2, offTrack: 1, heavy: 4 },
    safetyRatingThreshold: 3,
  },
  damage: {
    mode: 'full',
    dnfThresholdPct: 80,
    repairPer10PctS: 45,
  },
  stewards: {
    mode: 'review-queue',
    reviewWindowS: 20,
    autoSeverityCap: 'drive-through',
  },
  formationLap: {
    enabled: true,
    startType: 'rolling',
    minSpeedKph: 70,
  },
  pit: {
    enabled: true,
    minStopS: 6,
    refuelling: true,
    tyreChange: true,
    closedUnlessEmergency: false,
    pitLaneSpeedKph: 60,
  },
};

const hardcore: Ruleset = {
  presetId: 'hardcore',
  trackLimits: {
    enabled: true,
    toleranceCm: 0,
    warningsBeforePenalty: 0,
    severity: 'drive-through',
    applyAtRaceEnd: false,
    expiryLaps: 2,
  },
  yellowFlags: {
    enabled: true,
    mode: 'full-course',
    minDurationS: 25,
    speedLimitKph: 70,
    noOvertaking: true,
    reactionTimeS: 0.5,
  },
  safetyCar: {
    enabled: true,
    deployOnStoppedCars: 1,
    deployOnDebris: true,
    deployOnMajorContact: true,
    minLaps: 2,
    maxLaps: 6,
    lappedCarsWaveAround: true,
    restartType: 'rolling',
    restartWarningLaps: 2,
  },
  redFlag: {
    enabled: true,
    onMajorCrash: true,
    onBarrierDamage: true,
    onSevereWeather: true,
    stoppedCarsThreshold: 1,
    minStoppageS: 240,
    restartType: 'standing',
  },
  contact: {
    avoidableContact: 'penalty',
    incidentPoints: true,
    scale: { contact: 3, offTrack: 2, heavy: 6 },
    safetyRatingThreshold: 3.5,
  },
  damage: {
    mode: 'full',
    dnfThresholdPct: 70,
    repairPer10PctS: 60,
  },
  stewards: {
    mode: 'review-queue',
    reviewWindowS: 15,
    autoSeverityCap: 'stop-go',
  },
  formationLap: {
    enabled: true,
    startType: 'standing',
    minSpeedKph: 70,
  },
  pit: {
    enabled: true,
    minStopS: 8,
    refuelling: true,
    tyreChange: true,
    closedUnlessEmergency: true,
    pitLaneSpeedKph: 50,
  },
};

export const RULESET_PRESETS: Record<Exclude<RulesetPresetId, 'custom'>, Ruleset> = {
  club,
  pro,
  hardcore,
};

export function rulesetForPreset(id: RulesetPresetId): Ruleset {
  if (id === 'custom') return structuredClone(club);
  return structuredClone(RULESET_PRESETS[id]);
}

export function isRulesetDirty(ruleset: Ruleset): boolean {
  if (ruleset.presetId === 'custom') return true;
  const base = RULESET_PRESETS[ruleset.presetId as Exclude<RulesetPresetId, 'custom'>];
  return JSON.stringify({ ...ruleset, presetId: '' }) !== JSON.stringify({ ...base, presetId: '' });
}

/** Default weekend template: practice, two qualifying runs, race. */
export function defaultWeekendSessions(laps: number): SessionPlan[] {
  return [
    { id: 'fp1', kind: 'practice', ordinal: 1, durationMin: 20, laps: 0, limit: 'time', feeds: 'none' },
    { id: 'q1', kind: 'qualifying', ordinal: 1, durationMin: 8, laps: 0, limit: 'time', feeds: 'none' },
    { id: 'q2', kind: 'qualifying', ordinal: 2, durationMin: 6, laps: 0, limit: 'time', feeds: 'grid' },
    { id: 'race', kind: 'race', ordinal: 1, durationMin: 0, laps, limit: 'laps', feeds: 'none' },
  ];
}
