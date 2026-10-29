import type { LicenceId } from '../../core/types';
import { updateProfile } from '../../core/state';
import { card, chip, h, icon, numberField, sectionHeader, statRows, textField } from '../dom';
import type { UiContext } from '../app';

const LICENCE_ORDER: LicenceId[] = ['rookie', 'd', 'c', 'b', 'a', 'pro'];

/** Licences advance on safety rating; this mirrors how real ladders gate entry. */
function licenceProgress(safetyRating: number, licence: LicenceId): { next: LicenceId | null; progress: number } {
  const index = LICENCE_ORDER.indexOf(licence);
  const next = LICENCE_ORDER[Math.min(index + 1, LICENCE_ORDER.length - 1)] ?? null;
  if (!next || next === licence) return { next: null, progress: 1 };
  const thresholds: Record<LicenceId, number> = { rookie: 2.0, d: 2.5, c: 3.0, b: 3.5, a: 4.0, pro: 4.99 };
  const from = thresholds[licence];
  const to = thresholds[next];
  const progress = Math.max(0, Math.min(1, (safetyRating - from) / (to - from)));
  return { next, progress };
}

export function renderProfile(context: UiContext): HTMLElement {
  const { state, t } = context;
  const profile = state.profile;
  const { next, progress } = licenceProgress(profile.safetyRating, profile.licence);

  const identityCard = card({
    title: t('screen.profile.title'),
    subtitle: `${t('screen.profile.licence')}: ${t(`licence.${profile.licence}`)}`,
    actions: [chip(`#${profile.number}`, 'accent')],
    children: [
      h('div', { class: 'grid grid-2' }, [
        textField({
          label: t('screen.profile.name'),
          focusKey: 'profile-name',
          value: profile.driverName,
          onCommit: (driverName) => updateProfile({ driverName: driverName || profile.driverName }),
        }),
        textField({
          label: t('screen.profile.team'),
          focusKey: 'profile-team',
          value: profile.team,
          onCommit: (team) => updateProfile({ team }),
        }),
        textField({
          label: t('screen.profile.country'),
          focusKey: 'profile-country',
          value: profile.countryCode,
          maxLength: 3,
          onCommit: (countryCode) => updateProfile({ countryCode: countryCode.toUpperCase() }),
        }),
        numberField({
          label: t('screen.profile.number'),
          focusKey: 'profile-number',
          value: profile.number,
          min: 1,
          max: 999,
          onCommit: (number) => updateProfile({ number: Math.round(number) }),
        }),
      ]),
    ],
  });

  const licenceCard = card({
    title: t('screen.profile.licence'),
    subtitle: t('screen.profile.licenceHint'),
    children: [
      h('div', { class: 'licence-card' }, [
        h('div', { class: 'licence-seal', text: profile.licence.toUpperCase() }),
        h('div', { class: 'grow' }, [
          h('div', { class: 'row-between' }, [
            h('span', { class: 'field-label', text: t(`licence.${profile.licence}`) }),
            h('span', { class: 'mono small', text: `SR ${profile.safetyRating.toFixed(2)}` }),
          ]),
          h('div', { class: 'progress-track', style: { marginTop: '8px' } }, [
            h('div', { class: 'progress-fill', style: { width: `${(progress * 100).toFixed(1)}%` } }),
          ]),
          h('div', { class: 'micro', style: { marginTop: '8px' } },
            next
              ? [h('span', { text: `${t('screen.profile.nextLicence')}: ${t(`licence.${next}`)}` })]
              : [h('span', { text: 'MAX' })]),
        ]),
      ]),
      h('div', { class: 'divider' }),
      statRows([
        { label: t('screen.profile.irating'), value: String(profile.irating), mono: true },
        { label: t('screen.profile.safetyRating'), value: profile.safetyRating.toFixed(2), mono: true },
      ]),
      h('div', { class: 'grid grid-4', style: { marginTop: '16px' } }, [
        h('div', { class: 'metric' }, [h('div', { class: 'metric-value', text: String(profile.starts) }), h('div', { class: 'metric-label', text: t('screen.profile.starts') })]),
        h('div', { class: 'metric' }, [h('div', { class: 'metric-value', text: String(profile.wins) }), h('div', { class: 'metric-label', text: t('screen.profile.wins') })]),
        h('div', { class: 'metric' }, [h('div', { class: 'metric-value', text: String(profile.podiums) }), h('div', { class: 'metric-label', text: t('screen.profile.podiums') })]),
        h('div', { class: 'metric' }, [h('div', { class: 'metric-value', text: String(profile.poles) }), h('div', { class: 'metric-label', text: t('screen.profile.poles') })]),
      ]),
    ],
  });

  const milestonesCard = card({
    title: t('common.details'),
    children: [
      h('div', { class: 'micro', text: t('screen.settings.data') }),
      h('div', { class: 'divider' }),
      h('div', { class: 'issues' }, [
        h('div', { class: 'issue issue-info' }, [
          icon('info'),
          h('span', {
            text: state.settings.language === 'ru'
              ? 'Профиль, регламент и сетапы хранятся локально. В будущем этот же объект станет аккаунтом на сервере.'
              : 'Profile, rule book and setups are stored locally. Later this same object becomes a server-side account.',
          }),
        ]),
      ]),
      h('div', { class: 'divider' }),
      h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '6px' } }, LICENCE_ORDER.map((id) =>
        chip(t(`licence.${id}`), id === profile.licence ? 'accent' : 'neutral'),
      )),
    ],
  });

  return h('div', { class: 'screen' }, [
    sectionHeader({
      eyebrow: 'DRIVER / PROFILE',
      title: profile.driverName,
      subtitle: t('screen.profile.subtitle'),
      actions: [chip(`${t('screen.profile.licence')} ${t(`licence.${profile.licence}`)}`, 'accent')],
    }),
    h('div', { class: 'grid grid-2' }, [identityCard, licenceCard]),
    h('div', { style: { marginTop: '16px' } }, [milestonesCard]),
  ]);
}
