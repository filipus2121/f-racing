import { setLanguage, setUnits, store, updateAssists, updateSettings } from '../../core/state';
import { card, h, icon, sectionHeader, segmented, slider, toggle } from '../dom';
import type { UiContext } from '../app';

export function renderSettings(context: UiContext): HTMLElement {
  const { state, t } = context;
  const settings = state.settings;

  const interfaceCard = card({
    title: t('screen.settings.interface'),
    children: [
      segmented({
        label: t('screen.settings.language'),
        value: settings.language,
        items: [
          { value: 'ru', label: 'Русский' },
          { value: 'en', label: 'English' },
        ],
        onChange: (language) => setLanguage(language as 'ru' | 'en'),
      }),
      segmented({
        label: t('screen.settings.units'),
        value: settings.units,
        items: [
          { value: 'metric', label: t('screen.settings.units.metric') },
          { value: 'imperial', label: t('screen.settings.units.imperial') },
        ],
        onChange: (units) => setUnits(units as 'metric' | 'imperial'),
      }),
      toggle({
        label: t('screen.settings.hud'),
        value: settings.showTelemetryHud,
        onChange: (showTelemetryHud) => updateSettings({ showTelemetryHud }),
      }),
      toggle({
        label: t('screen.settings.reducedMotion'),
        value: settings.reducedMotion,
        onChange: (reducedMotion) => updateSettings({ reducedMotion }),
      }),
    ],
  });

  const simulationCard = card({
    title: t('screen.settings.simulation'),
    children: [
      segmented({
        label: t('screen.settings.physicsHz'),
        value: settings.physicsHz,
        items: [
          { value: 500, label: '500 Hz' },
          { value: 1000, label: '1000 Hz' },
          { value: 2000, label: '2000 Hz' },
        ],
        onChange: (hz) => updateSettings({ physicsHz: hz as 500 | 1000 | 2000 }),
      }),
      h('div', { class: 'field-hint', text: t('screen.settings.physicsHint') }),
      segmented({
        label: t('screen.settings.renderQuality'),
        value: settings.renderQuality,
        items: [
          { value: 'low', label: t('screen.settings.quality.low') },
          { value: 'medium', label: t('screen.settings.quality.medium') },
          { value: 'high', label: t('screen.settings.quality.high') },
        ],
        onChange: (quality) => updateSettings({ renderQuality: quality as 'low' | 'medium' | 'high' }),
      }),
      slider({
        label: t('screen.settings.fov'),
        focusKey: 'set-fov',
        value: settings.fovDeg,
        min: 40,
        max: 90,
        step: 1,
        format: (v) => `${Math.round(v)}°`,
        onCommit: (fovDeg) => updateSettings({ fovDeg }),
      }),
      slider({
        label: t('screen.settings.cameraShake'),
        focusKey: 'set-shake',
        value: settings.cameraShakePct,
        min: 0,
        max: 100,
        format: (v) => `${Math.round(v)}%`,
        onCommit: (cameraShakePct) => updateSettings({ cameraShakePct }),
      }),
    ],
  });

  const assistsCard = card({
    title: t('screen.settings.assists'),
    subtitle: state.settings.language === 'ru'
      ? 'Только то, что реально есть в машине. Всё остальное — читерство.'
      : 'Only what the car actually has. Everything else is cheating.',
    children: [
      toggle({
        label: t('screen.settings.assist.autoClutch'),
        value: settings.assists.autoClutch,
        onChange: (autoClutch) => updateAssists({ autoClutch }),
      }),
      toggle({
        label: t('screen.settings.assist.autoBlip'),
        value: settings.assists.autoBlip,
        onChange: (autoBlip) => updateAssists({ autoBlip }),
      }),
      toggle({
        label: t('screen.settings.assist.stabilityControl'),
        value: settings.assists.stabilityControl,
        onChange: (stabilityControl) => updateAssists({ stabilityControl }),
      }),
      toggle({
        label: t('screen.settings.assist.antiLockBrakes'),
        value: settings.assists.antiLockBrakes,
        onChange: (antiLockBrakes) => updateAssists({ antiLockBrakes }),
      }),
      toggle({
        label: t('screen.settings.assist.tractionControl'),
        value: settings.assists.tractionControl,
        onChange: (tractionControl) => updateAssists({ tractionControl }),
      }),
    ],
  });

  const audioCard = card({
    title: t('screen.settings.audio'),
    children: [
      slider({
        label: t('screen.settings.master'),
        focusKey: 'set-master',
        value: settings.masterVolume,
        min: 0,
        max: 100,
        format: (v) => `${Math.round(v)}%`,
        onCommit: (masterVolume) => updateSettings({ masterVolume }),
      }),
      slider({
        label: t('screen.settings.engine'),
        focusKey: 'set-engine',
        value: settings.engineVolume,
        min: 0,
        max: 100,
        format: (v) => `${Math.round(v)}%`,
        onCommit: (engineVolume) => updateSettings({ engineVolume }),
      }),
      slider({
        label: t('screen.settings.tyre'),
        focusKey: 'set-tyre',
        value: settings.tyreVolume,
        min: 0,
        max: 100,
        format: (v) => `${Math.round(v)}%`,
        onCommit: (tyreVolume) => updateSettings({ tyreVolume }),
      }),
      slider({
        label: t('screen.settings.spotter'),
        focusKey: 'set-spotter',
        value: settings.spotterVolume,
        min: 0,
        max: 100,
        format: (v) => `${Math.round(v)}%`,
        onCommit: (spotterVolume) => updateSettings({ spotterVolume }),
      }),
    ],
  });

  const dataCard = card({
    title: t('screen.settings.data'),
    subtitle: t('screen.settings.storage'),
    children: [
      h('div', { class: 'issue issue-warning' }, [
        icon('alert'),
        h('span', { text: t('screen.settings.resetHint') }),
      ]),
      h('div', { style: { marginTop: '12px' } }, [
        h('button', {
          class: 'ghost-button is-danger',
          attrs: { type: 'button' },
          on: {
            click: () => {
              store.reset();
            },
          },
        }, [icon('reload'), h('span', { text: t('screen.settings.reset') })]),
      ]),
    ],
  });

  return h('div', { class: 'screen' }, [
    sectionHeader({
      eyebrow: 'SYSTEM / SETTINGS',
      title: t('screen.settings.title'),
      subtitle: t('screen.settings.subtitle'),
    }),
    h('div', { class: 'grid grid-2' }, [
      h('div', { class: 'stack' }, [interfaceCard, audioCard]),
      h('div', { class: 'stack' }, [simulationCard, assistsCard, dataCard]),
    ]),
  ]);
}
