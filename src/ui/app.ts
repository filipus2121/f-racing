import type { AppState, MenuSectionId } from '../core/types';
import { store, setLanguage, setSection } from '../core/state';
import { createTranslator, type I18nKey } from '../i18n';
import { MenuScene } from '../render/menuScene';
import { getTrackGeometry } from '../data/tracks';
import { getCar, getCarClass } from '../data/cars';
import { buildSessionRequest, describeSessionPlan, validateConfig } from '../core/session';
import { h, icon, clear } from './dom';
import { renderQuickRace } from './screens/quickRace';
import { renderWeekend } from './screens/weekend';
import { renderGarage } from './screens/garage';
import { renderRaceControl } from './screens/raceControl';
import { renderSettings } from './screens/settings';
import { renderProfile } from './screens/profile';
import { stopGarageShowroom } from './screens/garage';
import { openDriveMode, isDriveModeOpen } from './screens/drive';
import { engineAudio } from '../audio/engineAudio';

interface NavEntry {
  id: MenuSectionId;
  iconName: string;
  labelKey: I18nKey;
  hintKey: I18nKey;
  hotkey: string;
}

const NAV: NavEntry[] = [
  { id: 'quick-race', iconName: 'flag', labelKey: 'nav.quickRace', hintKey: 'nav.section.quickRace', hotkey: '1' },
  { id: 'weekend', iconName: 'calendar', labelKey: 'nav.weekend', hintKey: 'nav.section.weekend', hotkey: '2' },
  { id: 'garage', iconName: 'car', labelKey: 'nav.garage', hintKey: 'nav.section.garage', hotkey: '3' },
  { id: 'race-control', iconName: 'radio', labelKey: 'nav.raceControl', hintKey: 'nav.section.raceControl', hotkey: '4' },
  { id: 'settings', iconName: 'sliders', labelKey: 'nav.settings', hintKey: 'nav.section.settings', hotkey: '5' },
  { id: 'profile', iconName: 'user', labelKey: 'nav.profile', hintKey: 'nav.section.profile', hotkey: '6' },
];

/** Everything the screens need to render one frame. */
export interface UiContext {
  state: AppState;
  t: (key: I18nKey | string, params?: Record<string, string | number>) => string;
  focusKey: (name: string) => string;
  openModal: (node: HTMLElement) => void;
  launch: (mode: 'quick-race' | 'weekend') => void;
  /** Jump straight into the car with the current selection, no config modal. */
  driveNow: () => void;
  /** Force a re-render after screen-local (non-persisted) state changes. */
  rerender: () => void;
}

let menuScene: MenuScene | null = null;

/**
 * Re-render hook. The screens are plain functions of state, so leaving drive
 * mode simply asks the mounted app to paint the menu again.
 */
let requestRender: (() => void) | null = null;
let activeModal: HTMLElement | null = null;
let activeModalCleanup: (() => void) | null = null;

export function openModal(node: HTMLElement): void {
  closeModal();
  const backdrop = h('div', {
    class: 'modal-backdrop',
    on: {
      click: (event) => {
        if (event.target === backdrop) closeModal();
      },
    },
  }, [node]);
  activeModal = backdrop;
  document.body.append(backdrop);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', onKey);
  activeModalCleanup = () => document.removeEventListener('keydown', onKey);
  const firstButton = node.querySelector('button');
  if (firstButton instanceof HTMLElement) firstButton.focus();
}

export function closeModal(): void {
  activeModalCleanup?.();
  activeModalCleanup = null;
  activeModal?.remove();
  activeModal = null;
}

/**
 * Put the player in the car.
 *
 * Every path into the driving view goes through here so a failure can never be
 * silent: if the renderer or the session cannot start, the reason is shown on
 * screen instead of the button appearing to do nothing.
 */
function startDrive(
  state: AppState,
  t: (key: I18nKey | string, params?: Record<string, string | number>) => string,
  options: { carId?: string; trackId?: string; weatherId?: string; laps?: number } = {},
): void {
  closeModal();
  try {
    openDriveMode({
      state,
      t,
      carId: options.carId ?? state.selection.carId,
      trackId: options.trackId ?? state.selection.trackId,
      weatherId: options.weatherId ?? state.quickRace.weatherId,
      laps: options.laps ?? state.quickRace.laps,
      onExit: () => requestRender?.(),
    });
  } catch (error) {
    console.error('[f-racing] could not open the session', error);
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    openModal(
      h('div', { class: 'modal' }, [
        h('header', { class: 'modal-head' }, [
          h('div', {}, [
            h('h2', { class: 'modal-title', text: t('launch.failed') }),
            h('p', { class: 'modal-sub', text: message }),
          ]),
        ]),
        h('div', { class: 'modal-body' }, [
          h('p', { class: 'field-hint', text: t('drive.noWebgl') }),
        ]),
        h('footer', { class: 'modal-foot' }, [
          h('button', { class: 'ghost-button', attrs: { type: 'button' }, on: { click: closeModal } }, [
            icon('check'),
            h('span', { text: t('launch.close') }),
          ]),
        ]),
      ]),
    );
  }
}

/** Launch flow: validate, build the immutable request, show what was produced. */
function launchSession(state: AppState, mode: 'quick-race' | 'weekend'): void {
  const t = createTranslator(state.settings.language);
  const issues = validateConfig(state, mode);
  const blocking = issues.filter((issue) => issue.severity === 'error');
  const request = buildSessionRequest(state, mode);
  store.set((s) => ({ ...s, launchCount: s.launchCount + 1 }));

  const summary = [
    `mode      ${request.mode}`,
    `car       ${request.car.name} (${request.car.classId})`,
    `track     ${request.track.name} — ${(getTrackGeometry(request.track.id).lengthM / 1000).toFixed(2)} km`,
    `sessions  ${describeSessionPlan(request.sessions)}`,
    `weather   ${request.weather.id} · ${request.timeOfDay}`,
    `grid      ${request.opponents} cars · AI ${request.difficulty}% · discipline ${request.discipline}%`,
    `rules     ${request.ruleset.presetId}`,
    `seed      ${request.seed}`,
    `driver    #${request.driver.number} ${request.driver.name}`,
  ].join('\n');

  const node = h('div', { class: 'modal' }, [
    h('header', { class: 'modal-head' }, [
      h('div', {}, [
        h('h2', { class: 'modal-title', text: t('launch.title') }),
        h('p', { class: 'modal-sub', text: t('launch.subtitle') }),
      ]),
      h('button', {
        class: 'icon-button',
        attrs: { type: 'button', 'aria-label': t('common.close') },
        on: { click: closeModal },
      }, [icon('close')]),
    ]),
    h('div', { class: 'modal-body' }, [
      blocking.length
        ? h('div', { class: 'issue issue-error', style: { marginBottom: '14px' } }, [
            icon('alert'),
            h('span', { text: blocking.map((b) => t(b.key, b.params)).join(' ') }),
          ])
        : null,
      h('div', { class: 'drive-cta' }, [
        h('button', {
          class: 'drive-cta-button',
          attrs: { type: 'button' },
          on: { click: () => startDrive(state, t) },
        }, [icon('flag', 'icon launch-icon'), h('span', { text: t('launch.driveNow') })]),
        h('span', { class: 'field-hint', text: t('launch.driveHint') }),
      ]),
      h('pre', { class: 'code-block', text: summary }),
      h('p', { class: 'field-hint', text: t('launch.readyHint'), style: { marginTop: '14px' } }),
    ]),
    h('footer', { class: 'modal-foot' }, [
      h('span', { class: 'micro', text: `${t('launch.seed')} · ${request.seed.toString(16).toUpperCase()}` }),
      h('div', { class: 'row-actions' }, [
        h('button', { class: 'ghost-button', on: { click: closeModal }, attrs: { type: 'button' } }, [
          icon('check'),
          h('span', { text: t('launch.close') }),
        ]),
        h('button', {
          class: 'primary-button',
          attrs: { type: 'button' },
          on: {
            click: () =>
              startDrive(state, t, {
                carId: request.car.id,
                trackId: request.track.id,
                weatherId: request.weather.id,
                laps: request.mode === 'quick-race' ? state.quickRace.laps : 0,
              }),
          },
        }, [icon('flag'), h('span', { text: t('launch.driveNow') })]),
      ]),
    ]),
  ]);
  openModal(node);
}

function renderTopbar(state: AppState, t: UiContext['t']): HTMLElement {
  const car = getCar(state.selection.carId);
  const track = getTrackGeometry(state.selection.trackId);
  const initials = state.profile.driverName
    .split(' ')
    .map((part) => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const langButton = (lang: 'ru' | 'en', label: string) =>
    h('button', {
      class: state.settings.language === lang ? 'is-active' : '',
      text: label,
      attrs: { type: 'button', 'aria-label': label },
      on: { click: () => setLanguage(lang) },
    });

  return h('header', { class: 'topbar' }, [
    h('div', { class: 'topbar-context' }, [
      h('span', { class: 'micro', text: t('footer.selection', { car: car.shortName, track: track.spec.name }) }),
      h('span', { class: 'sep', text: '·' }),
      h('span', { class: 'micro', text: `${state.quickRace.laps} ${t('common.laps')}` }),
    ]),
    h('div', { class: 'topbar-actions' }, [
      h('div', { class: 'lang-toggle', attrs: { role: 'group', 'aria-label': t('screen.settings.language') } }, [
        langButton('ru', 'RU'),
        langButton('en', 'EN'),
      ]),
      h('div', { class: 'driver-chip' }, [
        h('span', { class: 'driver-avatar', text: initials || 'FR' }),
        h('span', { class: 'driver-meta' }, [
          h('span', { class: 'driver-name', text: state.profile.driverName }),
          h('span', {
            class: 'driver-sub',
            text:
              `#${state.profile.number} · ${t(`licence.${state.profile.licence}`)} · ` +
              `iR ${state.profile.irating} · SR ${state.profile.safetyRating.toFixed(2)}`,
          }),
        ]),
      ]),
    ]),
  ]);
}

function renderRail(state: AppState, t: UiContext['t']): HTMLElement {
  return h('nav', { class: 'rail' }, [
    h('div', { class: 'rail-label', text: 'MODE' }),
    ...NAV.map((entry) =>
      h('button', {
        class: `rail-item${state.section === entry.id ? ' is-active' : ''}`,
        attrs: { type: 'button', 'aria-current': state.section === entry.id ? 'page' : undefined },
        title: t(entry.hintKey),
        on: { click: () => setSection(entry.id) },
      }, [
        icon(entry.iconName),
        h('span', { text: t(entry.labelKey) }),
      ]),
    ),
    h('div', { class: 'rail-sep' }),
    h('div', { class: 'rail-foot' }, [
      h('div', {}, [h('span', { class: 'dot' }), h('span', { text: 'core · interface only' })]),
      h('div', { text: t('app.tagline') }),
    ]),
  ]);
}

function renderStatusbar(state: AppState, t: UiContext['t']): HTMLElement {
  const issues = validateConfig(state, 'quick-race');
  const car = getCar(state.selection.carId);
  const cls = getCarClass(car.classId);
  return h('footer', { class: 'statusbar' }, [
    h('div', { class: 'status-left' }, [
      h('span', {}, [h('span', { class: 'dot' }), h('span', { text: t('common.backendStub') })]),
    ]),
    h('div', { class: 'status-right' }, [
      h('span', { text: `${t('hud.physics')} ${state.settings.physicsHz} Hz` }),
      h('span', { text: `${t('footer.rules')}: ${t(`screen.raceControl.preset.${state.ruleset.presetId}`)}` }),
      h('strong', { text: `${issues.length} ${t('screen.quickRace.checklist').toLowerCase()}` }),
      h('span', { text: `${cls.code} · ${state.settings.units === 'metric' ? 'SI' : 'IMP'}` }),
      h('span', { text: t('footer.build') }),
    ]),
  ]);
}

function renderScreen(state: AppState, context: UiContext): HTMLElement {
  switch (state.section) {
    case 'weekend':
      return renderWeekend(context);
    case 'garage':
      return renderGarage(context);
    case 'race-control':
      return renderRaceControl(context);
    case 'settings':
      return renderSettings(context);
    case 'profile':
      return renderProfile(context);
    case 'quick-race':
    default:
      return renderQuickRace(context);
  }
}

export function mountApp(root: HTMLElement): void {
  const backdrop = h('div', { attrs: { id: 'backdrop' } });
  const canvas = h('canvas', { attrs: { 'aria-hidden': 'true' } });
  backdrop.append(canvas);

  const brand = h('div', { class: 'brand' }, [
    h('div', { class: 'brand-mark' }),
    h('div', { class: 'brand-text' }, [
      h('div', { class: 'brand-name', text: 'F-RACING' }),
      h('div', { class: 'brand-sub', text: 'alpha 0.7' }),
    ]),
  ]);

  const content = h('main', { class: 'content', attrs: { id: 'content', role: 'main' } });
  const shell = h('div', { class: 'app-shell' });
  root.append(backdrop, shell);

  // WebGL is optional: without it the backdrop falls back to the CSS gradient
  // and every screen still works. Never let a renderer take the app down.
  try {
    menuScene = new MenuScene(canvas);
    menuScene.start();
  } catch (error) {
    console.warn('[f-racing] 3D backdrop unavailable, using the static fallback', error);
    canvas.remove();
    menuScene = null;
  }

  // Menu feedback: one delegated listener rather than a handler in every
  // screen. Browsers only allow audio after a gesture, so the very click that
  // starts the sound is the gesture that unlocks the context.
  let lastHover: Element | null = null;
  const onMenuPointerDown = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.closest('button, [role="button"], .rail-item, .pick, .track-tile, input[type="range"]')) return;
    void engineAudio.ensure().then((ok) => {
      if (ok) engineAudio.uiClick('click');
    });
  };
  const onMenuHover = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const control = target.closest('button, .rail-item, .track-tile, .pick');
    if (!control || control === lastHover) return;
    lastHover = control;
    engineAudio.uiClick('hover');
  };
  document.addEventListener('pointerdown', onMenuPointerDown, true);
  document.addEventListener('pointerover', onMenuHover, true);

  let lastTrackId = '';
  let lastReduceMotion: boolean | null = null;

  const render = (state: AppState): void => {
    // The driving view owns the screen while it is open; the menu underneath is
    // left alone rather than being rebuilt every frame.
    if (isDriveModeOpen()) return;
    const t = createTranslator(state.settings.language);
    const context: UiContext = {
      state,
      t,
      focusKey: (name) => name,
      openModal,
      launch: (mode) => launchSession(store.get(), mode),
      driveNow: () => {
        const current = store.get();
        startDrive(current, createTranslator(current.settings.language));
      },
      rerender: () => render(store.get()),
    };

    // Focus + scroll survive the re-render, which keeps typing and dragging sane.
    const active = document.activeElement;
    let focusSelector: string | null = null;
    let selectionStart: number | null = null;
    let selectionEnd: number | null = null;
    if (active instanceof HTMLElement && content.contains(active)) {
      const key = active.dataset.focus;
      if (key) {
        focusSelector = `[data-focus="${CSS.escape(key)}"]`;
        if (active instanceof HTMLInputElement && active.type !== 'range') {
          selectionStart = active.selectionStart;
          selectionEnd = active.selectionEnd;
        }
      }
    }
    const scrollTop = content.scrollTop;

    if (state.section !== 'garage') stopGarageShowroom();

    document.body.classList.toggle('reduce-motion', state.settings.reducedMotion);
    clear(shell);
    shell.append(brand, renderTopbar(state, t), renderRail(state, t), content, renderStatusbar(state, t));
    clear(content);
    content.append(renderScreen(state, context));
    content.scrollTop = scrollTop;

    if (focusSelector) {
      const restored = content.querySelector<HTMLElement>(focusSelector);
      if (restored) {
        restored.focus({ preventScroll: true });
        if (restored instanceof HTMLInputElement && selectionStart !== null) {
          try {
            restored.setSelectionRange(selectionStart, selectionEnd ?? selectionStart);
          } catch {
            // inputs without selection support (number/range) throw; ignore.
          }
        }
      }
    }

    // The backdrop follows the selection: a new track gets a camera re-frame.
    if (state.selection.trackId !== lastTrackId) {
      const geometry = getTrackGeometry(state.selection.trackId);
      menuScene?.setTrack(geometry, geometry.spec.accent);
      lastTrackId = state.selection.trackId;
    }
    if (state.settings.reducedMotion !== lastReduceMotion) {
      menuScene?.setReduceMotion(state.settings.reducedMotion);
      lastReduceMotion = state.settings.reducedMotion;
    }
  };

  requestRender = () => render(store.get());
  store.subscribe((state) => render(state));
  render(store.get());

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA');
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    const entry = NAV.find((n) => n.hotkey === event.key);
    if (entry) {
      event.preventDefault();
      setSection(entry.id);
    }
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault();
      if (isDriveModeOpen()) return;
      const state = store.get();
      // Straight into the car: the whole point of a launch shortcut is not to
      // land on a config sheet that needs a second click.
      startDrive(state, createTranslator(state.settings.language));
    }
  });
}
