import type { CarSetup, CarSpec } from '../../core/types';
import { selectCar, setSetup, setSection } from '../../core/state';
import { defaultSetup, setupKey } from '../../core/setup';
import { CARS, getCar, getCarClass } from '../../data/cars';
import { getTrackGeometry } from '../../data/tracks';
import {
  formatMass, formatPower, formatSpeed, formatTemp, formatTorque,
} from '../../core/format';
import {
  card, chip, h, icon, lineChart, numberField, sectionHeader, segmented, slider, statRows,
} from '../dom';
import type { UiContext } from '../app';
import { Showroom } from '../../render/showroom';

/* The showroom keeps its WebGL context across re-renders: the canvas node is
   detached and re-attached rather than recreated, which would leak contexts. */
let showroom: Showroom | null = null;
let showroomCanvas: HTMLCanvasElement | null = null;
let showroomCarId = '';
let showroomUnavailable = false;

export function stopGarageShowroom(): void {
  showroom?.stop();
}

function staticCarFallback(car: CarSpec): HTMLElement {
  return h('div', {
    class: 'empty-state',
    text: `${car.name} · ${car.manufacturer}`,
    style: { height: '100%', display: 'grid', placeItems: 'center' },
  });
}

function ensureShowroom(car: CarSpec): HTMLElement {
  if (showroomUnavailable) return staticCarFallback(car);
  if (!showroomCanvas) {
    showroomCanvas = h('canvas', { attrs: { 'aria-label': car.name } });
    try {
      showroom = new Showroom(showroomCanvas);
    } catch (error) {
      showroomUnavailable = true;
      showroomCanvas = null;
      showroom = null;
      console.warn('[f-racing] showroom unavailable, using the static fallback', error);
      return staticCarFallback(car);
    }
  }
  if (showroomCarId !== car.id) {
    showroom?.setCar(car);
    showroomCarId = car.id;
  }
  showroom?.start();
  // The canvas is not in the document yet when the screen is built, so its
  // first bounding box would be 1×1. Re-measure on the next frame.
  requestAnimationFrame(() => showroom?.resize());
  return showroomCanvas;
}

let activeTab: 'specs' | 'setup' = 'specs';

function setupOf(state: UiContext['state'], car: CarSpec): CarSetup {
  const key = setupKey(car.id, state.selection.trackId);
  return state.setups[key] ?? defaultSetup(car, getTrackGeometry(state.selection.trackId));
}

function setupSlider(
  context: UiContext,
  car: CarSpec,
  setup: CarSetup,
  field: keyof CarSetup,
  label: string,
  min: number,
  max: number,
  step: number,
  unit = '',
): HTMLElement {
  const { state } = context;
  const value = setup[field];
  return slider({
    label: unit ? `${label}, ${unit}` : label,
    focusKey: `setup-${car.id}-${String(field)}`,
    value: typeof value === 'number' ? value : 0,
    min,
    max,
    step,
    format: (v) => (Number.isInteger(step) ? String(Math.round(v)) : v.toFixed(step < 0.1 ? 2 : 1)),
    onCommit: (v) => {
      const next: CarSetup = { ...setup, [field]: v } as CarSetup;
      setSetup(setupKey(car.id, state.selection.trackId), next);
    },
  });
}

function specsTab(context: UiContext, car: CarSpec): HTMLElement {
  const { state, t } = context;
  const units = state.settings.units;
  const peak = car.engine.curve.reduce((best, point) => (point.nm > best.nm ? point : best), car.engine.curve[0]!);

  return h('div', { class: 'stack' }, [
    card({
      title: t('screen.garage.engine'),
      subtitle: `${car.engine.layout} · ${car.engine.displacementCc} cc · ${car.engine.aspiration}`,
      actions: [chip(car.engine.aspiration.toUpperCase(), 'accent')],
      children: [
        h('div', { class: 'grid grid-3' }, [
          h('div', { class: 'metric' }, [
            h('div', { class: 'metric-value', text: formatPower(car.engine.peakPowerKw, units) }),
            h('div', { class: 'metric-label', text: `${t('screen.garage.power')} @ ${car.engine.peakPowerRpm} rpm` }),
          ]),
          h('div', { class: 'metric' }, [
            h('div', { class: 'metric-value', text: formatTorque(peak.nm, units) }),
            h('div', { class: 'metric-label', text: `${t('screen.garage.torque')} @ ${peak.rpm} rpm` }),
          ]),
          h('div', { class: 'metric' }, [
            h('div', { class: 'metric-value', text: String(car.engine.redlineRpm) }),
            h('div', { class: 'metric-label', text: t('screen.garage.redline') }),
          ]),
        ]),
        h('div', { class: 'micro', style: { marginTop: '6px' }, text: t('screen.garage.torqueCurve') }),
        lineChart({
          points: car.engine.curve.map((point) => ({ x: point.rpm, y: point.nm })),
          markers: [{ x: peak.rpm, y: peak.nm, label: 'peak' }],
          accent: car.accentHex,
          fill: true,
          height: 110,
        }),
        h('div', { class: 'row-between' }, [
          h('span', { class: 'micro', text: `${car.engine.idleRpm} rpm` }),
          h('span', { class: 'micro', text: `${car.engine.redlineRpm} rpm` }),
        ]),
      ],
    }),
    h('div', { class: 'grid grid-2' }, [
      card({
        title: t('screen.garage.chassis'),
        children: [
          statRows([
            { label: t('screen.garage.mass'), value: formatMass(car.massKg + car.driverMassKg, units), mono: true },
            { label: t('screen.garage.weightDist'), value: `${car.weightDistFrontPct} / ${100 - car.weightDistFrontPct}`, mono: true },
            { label: t('screen.garage.wheelbase'), value: `${car.wheelbaseMm}`, mono: true },
            { label: t('screen.garage.trackWidth'), value: `${car.trackWidthMm}`, mono: true },
            { label: t('screen.garage.fuel'), value: `${car.fuelCapacityL} L`, mono: true },
          ]),
        ],
      }),
      card({
        title: t('screen.garage.aero'),
        children: [
          statRows([
            { label: t('screen.garage.downforce'), value: `${car.aero.downforceKgAt200} kg`, mono: true },
            { label: t('screen.garage.drag'), value: car.aero.dragCoefficient.toFixed(2), mono: true },
            { label: t('screen.garage.frontArea'), value: `${car.aero.frontalAreaM2} m²`, mono: true },
            { label: t('screen.garage.aeroBalance'), value: `${car.aero.balanceFrontPct} / ${100 - car.aero.balanceFrontPct}`, mono: true },
            { label: t('screen.garage.topSpeed'), value: formatSpeed(car.topSpeedKph, units), mono: true },
          ]),
        ],
      }),
      card({
        title: t('screen.garage.tyres'),
        subtitle: `${t(`tyre.${car.tyre.compound}`)} · ${car.tyre.rimIn}″`,
        children: [
          statRows([
            { label: t('screen.garage.frontWidth'), value: `${car.tyre.frontWidthMm} mm`, mono: true },
            { label: t('screen.garage.rearWidth'), value: `${car.tyre.rearWidthMm} mm`, mono: true },
            { label: t('screen.garage.peakMu'), value: car.tyre.peakMu.toFixed(2), mono: true },
            { label: t('screen.garage.peakSlip'), value: `${car.tyre.peakSlipAngleDeg.toFixed(1)}°`, mono: true },
            {
              label: t('screen.garage.opWindow'),
              value: `${formatTemp(car.tyre.operatingTempC[0], units)} – ${formatTemp(car.tyre.operatingTempC[1], units)}`,
              mono: true,
            },
            { label: t('screen.garage.wear'), value: `${(car.tyre.wearPerKm * 1000).toFixed(2)} ‰/km`, mono: true },
          ]),
        ],
      }),
      card({
        title: t('screen.garage.drivetrain'),
        children: [
          statRows([
            { label: t('screen.garage.drive'), value: car.drivetrain.toUpperCase(), mono: true },
            { label: t('screen.garage.gearCount'), value: `${car.gearbox.gears} · ${car.gearbox.type}`, mono: true },
            { label: t('screen.garage.shiftTime'), value: `${(car.gearbox.shiftTimeS * 1000).toFixed(0)} ms`, mono: true },
            { label: `${t('screen.garage.brakes')} · ${t('screen.garage.bias')}`, value: `${car.brakes.biasFrontPct}%`, mono: true },
            { label: t('screen.garage.aids'), value: car.aids.join(' · '), mono: true },
          ]),
        ],
      }),
    ]),
    card({
      title: t('screen.garage.setup'),
      subtitle: state.settings.language === 'ru' ? car.blurbRu : car.blurbEn,
      actions: [
        h('button', {
          class: 'ghost-button',
          attrs: { type: 'button' },
          on: { click: () => { activeTab = 'setup'; context.rerender(); } },
        }, [icon('sliders'), h('span', { text: t('screen.garage.tab.setup') })]),
      ],
      children: [
        h('div', { class: 'grid grid-3' }, [
          h('div', { class: 'metric' }, [
            h('div', { class: 'metric-value', text: String(getTrackGeometry(state.selection.trackId).spec.name) }),
            h('div', { class: 'metric-label', text: t('screen.quickRace.track') }),
          ]),
          h('div', { class: 'metric' }, [
            h('div', { class: 'metric-value', text: car.zeroToHundredS.toFixed(1) }),
            h('div', { class: 'metric-label', text: `${t('screen.garage.accel')}, s` }),
          ]),
          h('div', { class: 'metric' }, [
            h('div', { class: 'metric-value', text: `${Math.round((car.massKg / car.engine.peakPowerKw) * 10) / 10}` }),
            h('div', { class: 'metric-label', text: 'kg / kW' }),
          ]),
        ]),
      ],
    }),
  ]);
}

function setupTab(context: UiContext, car: CarSpec): HTMLElement {
  const { state, t } = context;
  const key = setupKey(car.id, state.selection.trackId);
  const geometry = getTrackGeometry(state.selection.trackId);
  const setup = setupOf(state, car);

  const reset = h('button', {
    class: 'ghost-button',
    attrs: { type: 'button' },
    on: {
      click: () => {
        setSetup(key, defaultSetup(car, geometry));
      },
    },
  }, [icon('reload'), h('span', { text: t('screen.garage.setup.default') })]);

  return h('div', { class: 'stack' }, [
    card({
      title: `${t('screen.garage.setup.tyres')} · ${geometry.spec.name}`,
      subtitle: t('screen.garage.setupHint'),
      actions: [reset],
      children: [
        segmented({
          label: t('setup.compound'),
          value: setup.compound,
          items: (['slick-soft', 'slick-medium', 'slick-hard', 'semi-slick', 'treaded', 'road'] as const).map((id) => ({
            value: id,
            label: t(`tyre.${id}`),
          })),
          onChange: (compound) => setSetup(key, { ...setup, compound }),
        }),
        h('div', { class: 'rule-grid' }, [
          setupSlider(context, car, setup, 'pressureFrontKpa', t('screen.garage.setup.pressureFront'), 100, 300, 1),
          setupSlider(context, car, setup, 'pressureRearKpa', t('screen.garage.setup.pressureRear'), 100, 300, 1),
          setupSlider(context, car, setup, 'camberFrontDeg', t('screen.garage.setup.camberFront'), -5, 0, 0.1),
          setupSlider(context, car, setup, 'camberRearDeg', t('screen.garage.setup.camberRear'), -4, 0, 0.1),
        ]),
      ],
    }),
    h('div', { class: 'grid grid-2' }, [
      card({
        title: t('screen.garage.setup.suspension'),
        children: [
          h('div', { class: 'rule-grid' }, [
            setupSlider(context, car, setup, 'springFrontNmm', t('screen.garage.setup.springFront'), 20, 220, 1),
            setupSlider(context, car, setup, 'springRearNmm', t('screen.garage.setup.springRear'), 20, 220, 1),
            setupSlider(context, car, setup, 'arbFront', t('screen.garage.setup.arbFront'), 1, 10, 1),
            setupSlider(context, car, setup, 'arbRear', t('screen.garage.setup.arbRear'), 1, 10, 1),
            setupSlider(context, car, setup, 'rideFrontMm', t('screen.garage.setup.rideFront'), 20, 160, 1),
            setupSlider(context, car, setup, 'rideRearMm', t('screen.garage.setup.rideRear'), 20, 170, 1),
          ]),
        ],
      }),
      card({
        title: t('screen.garage.setup.aero'),
        children: [
          h('div', { class: 'rule-grid' }, [
            setupSlider(context, car, setup, 'rearWing', t('screen.garage.setup.wing'), 0, 10, 1),
            setupSlider(context, car, setup, 'brakeBiasPct', t('screen.garage.setup.brakeBias'), 40, 75, 0.5),
          ]),
          h('div', { class: 'divider' }),
          h('div', { class: 'micro', text: t('screen.garage.setup.diff') }),
          h('div', { class: 'rule-grid', style: { marginTop: '10px' } }, [
            setupSlider(context, car, setup, 'diffPreload', t('screen.garage.setup.preload'), 0, 100, 1),
            setupSlider(context, car, setup, 'diffPowerLock', t('screen.garage.setup.power'), 0, 100, 1),
            setupSlider(context, car, setup, 'diffCoastLock', t('screen.garage.setup.coast'), 0, 100, 1),
          ]),
        ],
      }),
    ]),
    card({
      title: t('screen.garage.setup.fuelGroup'),
      children: [
        h('div', { class: 'grid grid-2' }, [
          h('div', { class: 'metric' }, [
            h('div', { class: 'metric-value', text: `${setup.fuelL} L` }),
            h('div', { class: 'metric-label', text: `${t('screen.garage.fuel')} · ${car.fuelCapacityL} L` }),
          ]),
          numberField({
            label: t('screen.garage.setup.fuel'),
            focusKey: `setup-fuel-${car.id}`,
            value: setup.fuelL,
            min: 5,
            max: car.fuelCapacityL,
            step: 1,
            onCommit: (value) => setSetup(key, { ...setup, fuelL: value }),
          }),
        ]),
      ],
    }),
  ]);
}

export function renderGarage(context: UiContext): HTMLElement {
  const { state, t } = context;
  const car = getCar(state.selection.carId);
  const carClass = getCarClass(car.classId);
  const canvas = ensureShowroom(car);

  const carList = card({
    title: t('screen.quickRace.car'),
    subtitle: `${CARS.length} · ${t('screen.garage.showroom')}`,
    children: [
      h('div', { class: 'car-list' }, CARS.map((item) => {
        const itemClass = getCarClass(item.classId);
        return h('button', {
          class: `car-row${item.id === car.id ? ' is-active' : ''}`,
          attrs: { type: 'button' },
          style: { '--pick-accent': item.accentHex } as Partial<CSSStyleDeclaration>,
          on: { click: () => selectCar(item.id) },
        }, [
          h('span', { class: 'badge', text: itemClass.code, style: { '--badge': item.accentHex } as Partial<CSSStyleDeclaration> }),
          h('span', {}, [
            h('span', { class: 'car-row-name', text: item.name }),
            h('span', { class: 'car-row-meta', text: `${formatPower(item.engine.peakPowerKw, state.settings.units)} · ${item.massKg} kg` }),
          ]),
          icon('chevron'),
        ]);
      })),
    ],
  });

  const showroomCard = card({
    title: t('screen.garage.showroom'),
    subtitle: `${car.manufacturer} · ${car.model}`,
    actions: [chip(carClass.code, 'accent')],
    children: [
      h('div', { class: 'showroom' }, [canvas, h('span', { class: 'showroom-label', text: 'DRAG TO ROTATE' })]),
      h('div', { class: 'row-between', style: { marginTop: '12px' } }, [
        h('span', { class: 'micro', text: `${t('screen.garage.topSpeed')} ${formatSpeed(car.topSpeedKph, state.settings.units)}` }),
        h('span', { class: 'micro', text: `${t('screen.garage.accel')} ${car.zeroToHundredS.toFixed(1)} s` }),
        h('span', { class: 'micro', text: `${t('screen.garage.mass')} ${formatMass(car.massKg, state.settings.units)}` }),
      ]),
    ],
  });

  const tabs = segmented({
    value: activeTab,
    items: [
      { value: 'specs', label: t('screen.garage.tab.specs') },
      { value: 'setup', label: t('screen.garage.tab.setup') },
    ],
    onChange: (tab) => {
      activeTab = tab as 'specs' | 'setup';
      context.rerender();
    },
  });

  return h('div', { class: 'screen' }, [
    sectionHeader({
      eyebrow: 'MODE 03 / GARAGE',
      title: t('screen.garage.title'),
      subtitle: t('screen.garage.subtitle'),
      actions: [tabs],
    }),
    h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0, 320px) minmax(0, 1fr)' } }, [
      h('div', { class: 'stack' }, [carList, showroomCard, card({
        title: t('screen.garage.aids'),
        subtitle: car.aids.join(' · '),
        children: [
          h('button', {
            class: 'ghost-button',
            attrs: { type: 'button' },
            on: { click: () => setSection('settings') },
          }, [icon('sliders'), h('span', { text: t('screen.settings.assists') })]),
        ],
      })]),
      activeTab === 'specs' ? specsTab(context, car) : setupTab(context, car),
    ]),
  ]);
}
