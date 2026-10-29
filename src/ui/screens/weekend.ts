import type { SessionKind, SessionPlan } from '../../core/types';
import { estimateLapTime, raceDistanceKm, validateConfig } from '../../core/session';
import { updateWeekend } from '../../core/state';
import { getCar } from '../../data/cars';
import { getTrackGeometry } from '../../data/tracks';
import { WEATHER, getWeather } from '../../data/weather';
import { formatLapTime } from '../../core/format';
import {
  card, chip, h, icon, iconButton, numberField, pick, sectionHeader, segmented, slider, textField, toggle,
} from '../dom';
import type { UiContext } from '../app';
import { issuesList } from './quickRace';

const KIND_ICON: Record<SessionKind, string> = {
  practice: 'timer',
  qualifying: 'gauge',
  warmup: 'reload',
  race: 'flag',
};

/** Rough wall-clock length of a session, in minutes, for the timeline bar. */
function sessionMinutes(session: SessionPlan, lapSeconds: number): number {
  if (session.limit === 'time') return Math.max(1, session.durationMin);
  return Math.max(1, (session.laps * lapSeconds) / 60);
}

function updateSessions(sessions: SessionPlan[]): void {
  // Keep ordinals and ids coherent after any edit.
  const counters = new Map<SessionKind, number>();
  const normalised = sessions.map((session) => {
    const next = (counters.get(session.kind) ?? 0) + 1;
    counters.set(session.kind, next);
    return { ...session, ordinal: next, id: `${session.kind}-${next}` };
  });
  updateWeekend({ sessions: normalised });
}

export function renderWeekend(context: UiContext): HTMLElement {
  const { state, t } = context;
  const car = getCar(state.selection.carId);
  const geometry = getTrackGeometry(state.selection.trackId);
  const lapSeconds = estimateLapTime(car, geometry);
  const weather = getWeather(state.weekend.weatherId);
  const issues = validateConfig(state, 'weekend');
  const sessions = state.weekend.sessions;

  const addSession = (kind: SessionKind): void => {
    const plan: SessionPlan =
      kind === 'race'
        ? { id: 'race', kind, ordinal: 1, durationMin: 0, laps: 15, limit: 'laps', feeds: 'none' }
        : {
            id: kind,
            kind,
            ordinal: 1,
            durationMin: kind === 'qualifying' ? 10 : 20,
            laps: 0,
            limit: 'time',
            feeds: kind === 'qualifying' ? 'grid' : 'none',
          };
    updateSessions([...sessions, plan]);
  };

  const sessionList = card({
    title: t('screen.weekend.sessions'),
    subtitle: `${sessions.length} · ${t('screen.weekend.timeline')}`,
    className: 'card-sessions',
    actions: [
      h('button', { class: 'ghost-button', attrs: { type: 'button' }, on: { click: () => addSession('practice') } }, [
        icon('plus'), h('span', { text: t('screen.weekend.addPractice') }),
      ]),
      h('button', { class: 'ghost-button', attrs: { type: 'button' }, on: { click: () => addSession('qualifying') } }, [
        icon('plus'), h('span', { text: t('screen.weekend.addQualifying') }),
      ]),
      h('button', { class: 'ghost-button', attrs: { type: 'button' }, on: { click: () => addSession('warmup') } }, [
        icon('plus'), h('span', { text: t('screen.weekend.addWarmup') }),
      ]),
    ],
    children: [
      h('div', { class: 'card-body is-flush' }, [
        sessions.length === 0
          ? h('div', { class: 'empty-state', text: t('screen.weekend.addSession') })
          : h('div', {}, sessions.map((session, index) =>
              h('div', { class: 'session-row' }, [
                h('span', { class: 'session-index', text: String(index + 1).padStart(2, '0') }),
                h('div', {}, [
                  h('div', { class: 'row', style: { gap: '8px' } }, [
                    icon(KIND_ICON[session.kind], 'icon'),
                    h('span', { class: 'session-kind', text: t(`session.kind.${session.kind}`) }),
                    session.kind === 'race' ? chip(`#${session.ordinal}`, 'accent') : null,
                  ]),
                  h('div', {
                    class: 'session-meta',
                    text:
                      session.limit === 'time'
                        ? `${session.durationMin} ${t('common.minutes')}`
                        : `${session.laps} ${t('common.laps')}`,
                  }),
                ]),
                segmented({
                  value: session.limit,
                  compact: true,
                  items: [
                    { value: 'time', label: t('screen.weekend.limit.time') },
                    { value: 'laps', label: t('screen.weekend.limit.laps') },
                  ],
                  onChange: (limit) =>
                    updateSessions(
                      sessions.map((item) =>
                        item.id === session.id
                          ? {
                              ...item,
                              limit,
                              durationMin: limit === 'time' ? Math.max(5, item.durationMin || 15) : 0,
                              laps: limit === 'laps' ? item.laps || 15 : 0,
                            }
                          : item,
                      ),
                    ),
                }),
                h('div', { style: { width: '118px' } }, [
                  numberField({
                    label: session.limit === 'time' ? t('screen.weekend.sessionTime') : t('screen.weekend.sessionLaps'),
                    focusKey: `wk-${session.id}-limit`,
                    value: session.limit === 'time' ? session.durationMin : session.laps,
                    min: 1,
                    max: session.limit === 'time' ? 180 : 300,
                    onCommit: (value) =>
                      updateSessions(
                        sessions.map((item) =>
                          item.id === session.id
                            ? session.limit === 'time'
                              ? { ...item, durationMin: value }
                              : { ...item, laps: value }
                            : item,
                        ),
                      ),
                  }),
                ]),
                h('div', { class: 'row', style: { gap: '4px' } }, [
                  iconButton({
                    iconName: 'arrowUp',
                    title: t('common.up'),
                    disabled: index === 0,
                    onClick: () => {
                      const next = [...sessions];
                      const tmp = next[index - 1]!;
                      next[index - 1] = next[index]!;
                      next[index] = tmp;
                      updateSessions(next);
                    },
                  }),
                  iconButton({
                    iconName: 'arrowDown',
                    title: t('common.down'),
                    disabled: index === sessions.length - 1,
                    onClick: () => {
                      const next = [...sessions];
                      const tmp = next[index + 1]!;
                      next[index + 1] = next[index]!;
                      next[index] = tmp;
                      updateSessions(next);
                    },
                  }),
                  iconButton({
                    iconName: 'trash',
                    title: t('common.remove'),
                    tone: 'danger',
                    disabled: sessions.length <= 1,
                    onClick: () => updateSessions(sessions.filter((item) => item.id !== session.id)),
                  }),
                ]),
              ]),
            )),
      ]),
    ],
  });

  const totalMinutes = sessions.reduce((sum, session) => sum + sessionMinutes(session, lapSeconds), 0);
  const timeline = h('div', { class: 'timeline' }, sessions.map((session, index) => {
    const minutes = sessionMinutes(session, lapSeconds);
    const background = session.kind === 'race' ? '#ff3d1f' : session.kind === 'qualifying' ? '#ffc53d' : '#38d6e6';
    return h('div', {
      class: 'timeline-seg',
      text: `${t(`session.kind.${session.kind}`)} · ${Math.round(minutes)}′`,
      attrs: { title: `${t(`session.kind.${session.kind}`)} ${index + 1} — ${Math.round(minutes)} min` },
      style: { flex: String(minutes), background },
    });
  }));

  const raceSession = sessions.find((session) => session.kind === 'race');
  const raceLaps = raceSession?.laps || raceSession?.durationMin || 0;

  const settingsCard = card({
    title: t('screen.weekend.weather'),
    subtitle: `${weather.airTempC}° / ${weather.trackTempC}° · ${t('weather.stability')} ${Math.round(weather.stability * 100)}%`,
    children: [
      h('div', { class: 'pick-list' }, WEATHER.map((preset) =>
        pick({
          active: preset.id === weather.id,
          accent: preset.standingWater > 0.5 ? '#38d6e6' : '#ffc53d',
          className: 'weather-tile',
          onClick: () => updateWeekend({ weatherId: preset.id }),
          children: [
            h('span', { class: 'pick-name', text: t(`weather.${preset.id}`) }),
            h('span', { class: 'pick-meta', text: `${preset.rainMmH.toFixed(1)} mm/h` }),
          ],
        }),
      )),
      h('div', { class: 'divider' }),
      toggle({
        label: t('screen.weekend.dynamicWeather'),
        value: state.weekend.dynamicWeather,
        hint: t('screen.weekend.dynamicWeatherHint'),
        onChange: (value) => updateWeekend({ dynamicWeather: value }),
      }),
      numberField({
        label: t('screen.weekend.seed'),
        focusKey: 'wk-seed',
        value: state.weekend.seed,
        min: 1,
        max: 99999999,
        onCommit: (value) => updateWeekend({ seed: Math.round(value) }),
      }),
      h('div', { class: 'field-hint', text: t('screen.weekend.seedHint') }),
      slider({
        label: t('screen.quickRace.timeOfDay'),
        focusKey: 'wk-time',
        value: Number(state.weekend.timeOfDay.slice(0, 2)) * 60 + Number(state.weekend.timeOfDay.slice(3)),
        min: 0,
        max: 23 * 60 + 45,
        step: 15,
        format: (value) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`,
        onCommit: (value) =>
          updateWeekend({
            timeOfDay: `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`,
          }),
      }),
    ],
  });

  const entryCard = card({
    title: t('screen.quickRace.car'),
    subtitle: `${t('screen.weekend.timeline')}: ${Math.round(totalMinutes)} ${t('common.minutes')}`,
    actions: [chip(state.quickRace.opponents > 0 ? `${state.quickRace.opponents} AI` : 'SOLO', 'accent')],
    children: [
      h('div', { class: 'grid grid-2' }, [
        h('div', { class: 'metric' }, [
          h('div', { class: 'metric-value', text: geometry.spec.name }),
          h('div', { class: 'metric-label', text: `${(geometry.lengthM / 1000).toFixed(2)} km · ${geometry.corners.length} ${t('track.corners').toLowerCase()}` }),
        ]),
        h('div', { class: 'metric' }, [
          h('div', { class: 'metric-value', text: car.shortName }),
          h('div', { class: 'metric-label', text: `${formatLapTime(lapSeconds)} ${t('screen.quickRace.estLap').toLowerCase()}` }),
        ]),
      ]),
      timeline,
      h('div', { class: 'divider' }),
      h('div', { class: 'grid grid-2' }, [
        h('div', { class: 'metric' }, [
          h('div', { class: 'metric-value', text: raceLaps ? String(raceLaps) : '—' }),
          h('div', { class: 'metric-label', text: t('screen.quickRace.laps') }),
        ]),
        h('div', { class: 'metric' }, [
          h('div', { class: 'metric-value', text: raceLaps ? raceDistanceKm(raceLaps, geometry).toFixed(1) : '—' }),
          h('div', { class: 'metric-label', text: `${t('screen.weekend.raceDistance')}, km` }),
        ]),
      ]),
      h('div', { class: 'field' }, [
        h('span', { class: 'field-label', text: t('common.summary') }),
        h('span', { class: 'field-hint', text: sessions.map((s) => t(`session.kind.${s.kind}`)).join(' → ') }),
      ]),
      textField({
        label: t('screen.profile.team'),
        focusKey: 'wk-team',
        value: state.profile.team,
        onCommit: () => undefined,
      }),
    ],
  });

  const launch = h('div', { class: 'launch-wrap' }, [
    h('button', {
      class: 'launch-button',
      attrs: { type: 'button' },
      on: { click: () => context.launch('weekend') },
    }, [icon('calendar', 'icon launch-icon'), h('span', { text: t('screen.weekend.launch') })]),
    h('span', { class: 'launch-hint', text: 'SHIFT + ENTER' }),
  ]);

  return h('div', { class: 'screen' }, [
    sectionHeader({
      eyebrow: 'MODE 02 / WEEKEND',
      title: t('screen.weekend.title'),
      subtitle: t('screen.weekend.subtitle'),
      actions: [launch],
    }),
    h('div', { class: 'stack' }, [
      sessionList,
      h('div', { class: 'grid grid-2' }, [settingsCard, entryCard]),
      card({
        title: t('screen.quickRace.checklist'),
        subtitle: `${getWeather(state.weekend.weatherId).id} · ${state.weekend.timeOfDay}`,
        children: [issuesList(context, issues)],
      }),
    ]),
  ]);
}
