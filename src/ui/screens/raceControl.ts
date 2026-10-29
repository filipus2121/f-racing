import type { PenaltySeverity, Ruleset, RulesetPresetId } from '../../core/types';
import { applyRulesetPreset, setRuleset, updateRulesetGroup } from '../../core/state';
import { isRulesetDirty } from '../../data/rulesets';
import { validateConfig } from '../../core/session';
import {
  card, chip, h, icon, numberField, sectionHeader, segmented, selectField, toggle,
} from '../dom';
import type { UiContext } from '../app';
import { issuesList } from './quickRace';

const SEVERITY_ORDER: PenaltySeverity[] = ['warning', 'time-penalty', 'drive-through', 'stop-go', 'disqualify'];

function severityLabel(context: UiContext, id: PenaltySeverity): string {
  return context.t(`penalty.${id}`);
}

/** Toggle that flips a boolean inside one rule group. */
function ruleToggle<K extends keyof Ruleset>(
  context: UiContext,
  group: K,
  field: keyof Ruleset[K],
  label: string,
  hint?: string,
): HTMLElement {
  const { state } = context;
  const value = Boolean((state.ruleset[group] as unknown as Record<string, unknown>)[field as string]);
  return toggle({
    label,
    hint,
    value,
    onChange: (next) => updateRulesetGroup(group, { [field]: next } as Partial<Ruleset[K]>),
  });
}

function ruleNumber<K extends keyof Ruleset>(
  context: UiContext,
  group: K,
  field: keyof Ruleset[K],
  label: string,
  min: number,
  max: number,
  step = 1,
): HTMLElement {
  const { state } = context;
  const value = (state.ruleset[group] as unknown as Record<string, unknown>)[field as string];
  return numberField({
    label,
    focusKey: `rule-${String(group)}-${String(field)}`,
    value: Number(value ?? 0),
    min,
    max,
    step,
    onCommit: (next) => updateRulesetGroup(group, { [field]: next } as Partial<Ruleset[K]>),
  });
}

/** Numbers that live one level down, e.g. contact.scale.contact. */
function incidentScaleNumber(
  context: UiContext,
  field: 'contact' | 'offTrack' | 'heavy',
  label: string,
  min: number,
  max: number,
): HTMLElement {
  const { state } = context;
  return numberField({
    label,
    focusKey: `rule-contact-scale-${field}`,
    value: state.ruleset.contact.scale[field],
    min,
    max,
    onCommit: (next) =>
      updateRulesetGroup('contact', { scale: { ...state.ruleset.contact.scale, [field]: next } }),
  });
}

function groupCard(
  context: UiContext,
  options: {
    group: keyof Ruleset;
    titleKey: string;
    hintKey: string;
    /** Which field of the group is the master on/off switch, if any. */
    enabledField?: string;
    children: (HTMLElement | null)[];
  },
): HTMLElement {
  const { state, t } = context;
  const group = state.ruleset[options.group] as unknown as Record<string, unknown>;
  const enabled = options.enabledField ? Boolean(group[options.enabledField]) : true;

  return card({
    title: t(options.titleKey),
    subtitle: t(options.hintKey),
    className: 'rule-group',
    children: [
      options.enabledField
        ? h('div', { style: { marginBottom: '10px' } }, [
            toggle({
              label: t('screen.raceControl.enabled'),
              value: enabled,
              onChange: (next) =>
                updateRulesetGroup(
                  options.group,
                  { [options.enabledField!]: next } as Partial<Ruleset[typeof options.group]>,
                ),
            }),
          ])
        : null,
      h('div', {
        class: 'rule-grid',
        style: { opacity: enabled ? '1' : '0.4', pointerEvents: enabled ? 'auto' : 'none' },
      }, options.children),
    ],
  });
}

export function renderRaceControl(context: UiContext): HTMLElement {
  const { state, t } = context;
  const rules = state.ruleset;
  const dirty = isRulesetDirty(rules);
  const issues = validateConfig(state, 'quick-race');

  const presets: Array<{ id: RulesetPresetId; title: string; hint: string }> = [
    { id: 'club', title: t('screen.raceControl.preset.club'), hint: t('screen.raceControl.preset.clubHint') },
    { id: 'pro', title: t('screen.raceControl.preset.pro'), hint: t('screen.raceControl.preset.proHint') },
    { id: 'hardcore', title: t('screen.raceControl.preset.hardcore'), hint: t('screen.raceControl.preset.hardcoreHint') },
    { id: 'custom', title: t('screen.raceControl.preset.custom'), hint: t('screen.raceControl.preset.customHint') },
  ];

  const presetCard = card({
    title: t('screen.raceControl.preset'),
    subtitle: dirty ? t('screen.raceControl.preset.customHint') : t(`screen.raceControl.preset.${rules.presetId}Hint`),
    actions: [chip(dirty ? t('common.edited') : t('common.preset'), dirty ? 'warn' : 'accent')],
    children: [
      h('div', { class: 'preset-grid' }, presets.map((preset) =>
        h('button', {
          class: `preset-card${rules.presetId === preset.id ? ' is-active' : ''}`,
          attrs: { type: 'button' },
          on: { click: () => applyRulesetPreset(preset.id) },
        }, [
          h('span', { class: 'preset-name', text: preset.title }),
          h('span', { class: 'preset-hint', text: preset.hint }),
        ]),
      )),
    ],
  });

  const summary = card({
    title: t('screen.raceControl.summary'),
    children: [
      h('div', { class: 'grid grid-2' }, [
        h('div', {}, [
          h('div', { class: 'micro', text: t('screen.raceControl.summary.limits') }),
          h('div', { style: { marginTop: '6px' } }, [
            chip(
              rules.trackLimits.enabled
                ? `${rules.trackLimits.toleranceCm} cm · ${rules.trackLimits.warningsBeforePenalty} → ${severityLabel(context, rules.trackLimits.severity)}`
                : t('common.off'),
              rules.trackLimits.enabled ? 'accent' : 'neutral',
            ),
          ]),
          h('div', { class: 'micro', style: { marginTop: '14px' }, text: t('screen.raceControl.summary.yellow') }),
          h('div', { style: { marginTop: '6px' } }, [
            chip(
              rules.yellowFlags.enabled
                ? `${t(`rule.mode.${rules.yellowFlags.mode}`)} · ${rules.yellowFlags.speedLimitKph} km/h`
                : t('common.off'),
              rules.yellowFlags.enabled ? 'accent' : 'neutral',
            ),
          ]),
        ]),
        h('div', {}, [
          h('div', { class: 'micro', text: t('screen.raceControl.summary.sc') }),
          h('div', { style: { marginTop: '6px' } }, [
            chip(
              rules.safetyCar.enabled
                ? `${rules.safetyCar.minLaps}–${rules.safetyCar.maxLaps} L · ${t(`rule.restart.${rules.safetyCar.restartType}`)}`
                : t('common.off'),
              rules.safetyCar.enabled ? 'accent' : 'neutral',
            ),
          ]),
          h('div', { class: 'micro', style: { marginTop: '14px' }, text: t('screen.raceControl.summary.red') }),
          h('div', { style: { marginTop: '6px' } }, [
            chip(
              rules.redFlag.enabled
                ? `${rules.redFlag.minStoppageS} s · ${t(`rule.restart.${rules.redFlag.restartType}`)}`
                : t('common.off'),
              rules.redFlag.enabled ? 'accent' : 'neutral',
            ),
          ]),
        ]),
      ]),
    ],
  });

  const trackLimits = groupCard(context, {
    group: 'trackLimits',
    titleKey: 'screen.raceControl.group.trackLimits',
    hintKey: 'screen.raceControl.hint.trackLimits',
    enabledField: 'enabled',
    children: [
      ruleNumber(context, 'trackLimits', 'toleranceCm', t('rule.tolerance'), 0, 200),
      ruleNumber(context, 'trackLimits', 'warningsBeforePenalty', t('rule.warningsBeforePenalty'), 0, 10),
      selectField<PenaltySeverity>({
        label: t('screen.raceControl.severity'),
        focusKey: 'rule-limit-severity',
        value: rules.trackLimits.severity,
        items: SEVERITY_ORDER.map((id) => ({ value: id, label: severityLabel(context, id) })),
        onChange: (severity) => updateRulesetGroup('trackLimits', { severity }),
      }),
      ruleNumber(context, 'trackLimits', 'expiryLaps', t('rule.expiryLaps'), 0, 20),
      ruleToggle(context, 'trackLimits', 'applyAtRaceEnd', t('rule.applyAtRaceEnd')),
    ],
  });

  const yellow = groupCard(context, {
    group: 'yellowFlags',
    titleKey: 'screen.raceControl.group.yellowFlags',
    hintKey: 'screen.raceControl.hint.yellowFlags',
    enabledField: 'enabled',
    children: [
      segmented({
        label: t('rule.mode'),
        value: rules.yellowFlags.mode,
        compact: true,
        items: [
          { value: 'local', label: t('rule.mode.local') },
          { value: 'sector', label: t('rule.mode.sector') },
          { value: 'full-course', label: t('rule.mode.full-course') },
        ],
        onChange: (mode) => updateRulesetGroup('yellowFlags', { mode }),
      }),
      ruleNumber(context, 'yellowFlags', 'minDurationS', t('rule.minDuration'), 0, 300),
      ruleNumber(context, 'yellowFlags', 'speedLimitKph', t('rule.speedLimit'), 40, 160),
      ruleNumber(context, 'yellowFlags', 'reactionTimeS', t('rule.reactionTime'), 0, 10, 0.5),
      ruleToggle(context, 'yellowFlags', 'noOvertaking', t('rule.noOvertaking')),
    ],
  });

  const safetyCar = groupCard(context, {
    group: 'safetyCar',
    titleKey: 'screen.raceControl.group.safetyCar',
    hintKey: 'screen.raceControl.hint.safetyCar',
    enabledField: 'enabled',
    children: [
      ruleNumber(context, 'safetyCar', 'deployOnStoppedCars', t('rule.deployOnStoppedCars'), 1, 6),
      ruleNumber(context, 'safetyCar', 'minLaps', t('rule.minLaps'), 0, 10),
      ruleNumber(context, 'safetyCar', 'maxLaps', t('rule.maxLaps'), 1, 15),
      ruleNumber(context, 'safetyCar', 'restartWarningLaps', t('rule.restartWarningLaps'), 0, 4),
      ruleToggle(context, 'safetyCar', 'deployOnDebris', t('rule.deployOnDebris')),
      ruleToggle(context, 'safetyCar', 'deployOnMajorContact', t('rule.deployOnMajorContact')),
      ruleToggle(context, 'safetyCar', 'lappedCarsWaveAround', t('rule.waveAround')),
      segmented({
        label: t('rule.restartType'),
        value: rules.safetyCar.restartType,
        compact: true,
        items: [
          { value: 'rolling', label: t('rule.restart.rolling') },
          { value: 'standing', label: t('rule.restart.standing') },
        ],
        onChange: (restartType) => updateRulesetGroup('safetyCar', { restartType }),
      }),
    ],
  });

  const redFlag = groupCard(context, {
    group: 'redFlag',
    titleKey: 'screen.raceControl.group.redFlag',
    hintKey: 'screen.raceControl.hint.redFlag',
    enabledField: 'enabled',
    children: [
      ruleToggle(context, 'redFlag', 'onMajorCrash', t('rule.onMajorCrash')),
      ruleToggle(context, 'redFlag', 'onBarrierDamage', t('rule.onBarrierDamage')),
      ruleToggle(context, 'redFlag', 'onSevereWeather', t('rule.onSevereWeather')),
      ruleNumber(context, 'redFlag', 'stoppedCarsThreshold', t('rule.stoppedCarsThreshold'), 1, 10),
      ruleNumber(context, 'redFlag', 'minStoppageS', t('rule.minStoppage'), 0, 1800, 30),
      segmented({
        label: t('rule.restartType'),
        value: rules.redFlag.restartType,
        compact: true,
        items: [
          { value: 'standing', label: t('rule.restart.standing') },
          { value: 'rolling', label: t('rule.restart.rolling') },
          { value: 'resume', label: t('rule.restart.resume') },
        ],
        onChange: (restartType) => updateRulesetGroup('redFlag', { restartType }),
      }),
    ],
  });

  const contact = groupCard(context, {
    group: 'contact',
    titleKey: 'screen.raceControl.group.contact',
    hintKey: 'screen.raceControl.hint.contact',
    children: [
      segmented({
        label: t('rule.avoidableContact'),
        value: rules.contact.avoidableContact,
        compact: true,
        items: [
          { value: 'none', label: t('rule.avoidable.none') },
          { value: 'warning', label: t('rule.avoidable.warning') },
          { value: 'penalty', label: t('rule.avoidable.penalty') },
          { value: 'review', label: t('rule.avoidable.review') },
        ],
        onChange: (avoidableContact) => updateRulesetGroup('contact', { avoidableContact }),
      }),
      ruleNumber(context, 'contact', 'safetyRatingThreshold', t('rule.srThreshold'), 0, 4.99, 0.01),
      ruleToggle(context, 'contact', 'incidentPoints', t('rule.incidentPoints')),
      incidentScaleNumber(context, 'contact', t('rule.contact'), 0, 10),
      incidentScaleNumber(context, 'offTrack', t('rule.offTrack'), 0, 10),
      incidentScaleNumber(context, 'heavy', t('rule.heavy'), 0, 10),
    ],
  });

  const damage = groupCard(context, {
    group: 'damage',
    titleKey: 'screen.raceControl.group.damage',
    hintKey: 'screen.raceControl.hint.damage',
    children: [
      segmented({
        label: t('rule.damageMode'),
        value: rules.damage.mode,
        compact: true,
        items: [
          { value: 'off', label: t('rule.damage.off') },
          { value: 'cosmetic', label: t('rule.damage.cosmetic') },
          { value: 'mechanical', label: t('rule.damage.mechanical') },
          { value: 'full', label: t('rule.damage.full') },
        ],
        onChange: (mode) => updateRulesetGroup('damage', { mode }),
      }),
      ruleNumber(context, 'damage', 'dnfThresholdPct', t('rule.dnfThreshold'), 10, 100),
      ruleNumber(context, 'damage', 'repairPer10PctS', t('rule.repairPer10'), 0, 300, 5),
    ],
  });

  const stewards = groupCard(context, {
    group: 'stewards',
    titleKey: 'screen.raceControl.group.stewards',
    hintKey: 'screen.raceControl.hint.stewards',
    children: [
      segmented({
        label: t('rule.stewardMode'),
        value: rules.stewards.mode,
        compact: true,
        items: [
          { value: 'automatic', label: t('rule.steward.automatic') },
          { value: 'review-queue', label: t('rule.steward.review-queue') },
        ],
        onChange: (mode) => updateRulesetGroup('stewards', { mode }),
      }),
      ruleNumber(context, 'stewards', 'reviewWindowS', t('rule.reviewWindow'), 0, 300, 5),
      selectField<PenaltySeverity>({
        label: t('rule.autoCap'),
        focusKey: 'rule-auto-cap',
        value: rules.stewards.autoSeverityCap,
        items: SEVERITY_ORDER.map((id) => ({ value: id, label: severityLabel(context, id) })),
        onChange: (autoSeverityCap) => updateRulesetGroup('stewards', { autoSeverityCap }),
      }),
    ],
  });

  const formation = groupCard(context, {
    group: 'formationLap',
    titleKey: 'screen.raceControl.group.formationLap',
    hintKey: 'screen.raceControl.hint.formationLap',
    enabledField: 'enabled',
    children: [
      segmented({
        label: t('rule.startType'),
        value: rules.formationLap.startType,
        compact: true,
        items: [
          { value: 'standing', label: t('rule.restart.standing') },
          { value: 'rolling', label: t('rule.restart.rolling') },
          { value: 'indy', label: 'indy' },
        ],
        onChange: (startType) => updateRulesetGroup('formationLap', { startType }),
      }),
      ruleNumber(context, 'formationLap', 'minSpeedKph', t('rule.minSpeed'), 0, 160),
    ],
  });

  const pit = groupCard(context, {
    group: 'pit',
    titleKey: 'screen.raceControl.group.pit',
    hintKey: 'screen.raceControl.hint.pit',
    enabledField: 'enabled',
    children: [
      ruleNumber(context, 'pit', 'minStopS', t('rule.minStop'), 0, 120),
      ruleNumber(context, 'pit', 'pitLaneSpeedKph', t('rule.pitSpeed'), 20, 120),
      ruleToggle(context, 'pit', 'refuelling', t('rule.refuelling')),
      ruleToggle(context, 'pit', 'tyreChange', t('rule.tyreChange')),
      ruleToggle(context, 'pit', 'closedUnlessEmergency', t('rule.closedUnlessEmergency')),
    ],
  });

  return h('div', { class: 'screen' }, [
    sectionHeader({
      eyebrow: 'MODE 04 / RACE CONTROL',
      title: t('screen.raceControl.title'),
      subtitle: t('screen.raceControl.subtitle'),
      actions: [
        h('button', {
          class: 'ghost-button',
          attrs: { type: 'button' },
          on: { click: () => setRuleset(rules) },
          title: t('common.apply'),
        }, [icon('shield'), h('span', { text: t(`screen.raceControl.preset.${rules.presetId}`) })]),
      ],
    }),
    h('div', { class: 'stack' }, [
      presetCard,
      summary,
      h('div', { class: 'grid grid-2' }, [trackLimits, yellow]),
      h('div', { class: 'grid grid-2' }, [safetyCar, redFlag]),
      h('div', { class: 'grid grid-2' }, [contact, damage]),
      h('div', { class: 'grid grid-2' }, [stewards, formation]),
      pit,
      card({
        title: t('screen.quickRace.checklist'),
        children: [issuesList(context, issues)],
      }),
    ]),
  ]);
}
