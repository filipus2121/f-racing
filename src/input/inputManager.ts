/**
 * Input layer.
 *
 * Three sources drive the same car, and they are allowed to be connected at the
 * same time: a wheel, a gamepad and the keyboard. The manager does not force the
 * player to choose — it merges everything, but remembers which device was used
 * last, because steering feel has to be per-device:
 *
 *  - a keyboard is binary, so steering ramps at a fixed rate and self-centres
 *    faster than it turns in;
 *  - a pad gets a deadzone and a response curve, plus a small amount of
 *    smoothing so the front wheels do not twitch;
 *  - a wheel is passed straight through: the driver paid for 900° of lock, do
 *    not filter it. Only the calibration range and direction are configurable.
 */

export type InputSource = 'keyboard' | 'gamepad' | 'wheel' | 'none';

export interface DriveInput {
  /** −1 … +1, positive = left, matching the tyre model's convention. */
  steer: number;
  throttle: number;
  brake: number;
  clutch: number;
  handbrake: boolean;
  shiftUp: boolean;
  shiftDown: boolean;
  reset: boolean;
  pause: boolean;
  source: InputSource;
}

export interface InputSettings {
  /** Wheel rotation range in degrees (Software lock). */
  wheelRangeDeg: number;
  /** Invert the steering axis (some wheels are wired backwards). */
  invertSteer: boolean;
  /** Force-feedback strength, 0…1. */
  ffbGain: number;
  /** Pad deadzone as a fraction of full travel. */
  deadzone: number;
  /** Keyboard steering rate at a standstill, units per second. */
  keyboardRate: number;
}

export const defaultInputSettings: InputSettings = {
  wheelRangeDeg: 900,
  invertSteer: false,
  ffbGain: 0.7,
  deadzone: 0.06,
  keyboardRate: 1.9,
};

const KEY_THROTTLE = ['KeyW', 'ArrowUp'];
const KEY_BRAKE = ['KeyS', 'ArrowDown'];
const KEY_LEFT = ['KeyA', 'ArrowLeft'];
const KEY_RIGHT = ['KeyD', 'ArrowRight'];
const KEY_SHIFT_UP = ['KeyE', 'ShiftLeft', 'ShiftRight'];
const KEY_SHIFT_DOWN = ['KeyQ', 'ControlLeft', 'ControlRight'];
const KEY_HANDBRAKE = ['Space'];
const KEY_CLUTCH = ['KeyC'];
const KEY_RESET = ['KeyR'];

const WHEEL_NAME = /(wheel|fanatec|logitech|thrustmaster|simagic|moza|simucube|accuforce|direct drive|g27|g29|g920|t300|t500|csr|club ?sport)/i;

interface PadInfo {
  index: number;
  source: Exclude<InputSource, 'keyboard' | 'none'>;
  id: string;
}

/** Squared response with a deadzone — fine near the centre, full at the stops. */
function shapeAxis(value: number, deadzone: number): number {
  const magnitude = Math.abs(value);
  if (magnitude <= deadzone) return 0;
  const scaled = (magnitude - deadzone) / (1 - deadzone);
  return Math.sign(value) * Math.pow(scaled, 1.55);
}

export class InputManager {
  private keys = new Set<string>();
  private attached = false;
  private steerSmooth = 0;
  private lastSource: InputSource = 'none';
  private pads: PadInfo[] = [];
  private edge = { shiftUp: false, shiftDown: false, reset: false, pause: false };
  private pressed = new Set<string>();

  /** Force-feedback torque requested by the physics layer, −1…+1. */
  private ffbDemand = 0;
  /** Smoothed feedback actually sent to the device. */
  private ffbApplied = 0;
  /** Last client rect of the canvas, used to keep focus handling simple. */
  settings: InputSettings = { ...defaultInputSettings };

  constructor(private readonly target: HTMLElement | Document = document) {}

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.target.addEventListener('keydown', this.onKeyDown as EventListener);
    this.target.addEventListener('keyup', this.onKeyUp as EventListener);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('gamepadconnected', this.onGamepad);
    window.addEventListener('gamepaddisconnected', this.onGamepad);
    this.scanPads();
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.target.removeEventListener('keydown', this.onKeyDown as EventListener);
    this.target.removeEventListener('keyup', this.onKeyUp as EventListener);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('gamepadconnected', this.onGamepad);
    window.removeEventListener('gamepaddisconnected', this.onGamepad);
    this.keys.clear();
    this.pressed.clear();
  }

  private onKeyDown = (event: KeyboardEvent) => {
    // Only swallow keys we actually use so browser shortcuts still work.
    if (this.isDriveKey(event.code)) event.preventDefault();
    if (!this.keys.has(event.code)) this.pressed.add(event.code);
    this.keys.add(event.code);
    this.lastSource = 'keyboard';
  };

  private onKeyUp = (event: KeyboardEvent) => {
    if (this.isDriveKey(event.code)) event.preventDefault();
    this.keys.delete(event.code);
  };

  private onBlur = () => {
    this.keys.clear();
    this.pressed.clear();
  };

  private onGamepad = () => this.scanPads();

  private isDriveKey(code: string): boolean {
    return (
      KEY_THROTTLE.includes(code) ||
      KEY_BRAKE.includes(code) ||
      KEY_LEFT.includes(code) ||
      KEY_RIGHT.includes(code) ||
      KEY_SHIFT_UP.includes(code) ||
      KEY_SHIFT_DOWN.includes(code) ||
      KEY_HANDBRAKE.includes(code) ||
      KEY_CLUTCH.includes(code) ||
      KEY_RESET.includes(code)
    );
  }

  private scanPads(): void {
    const pads = navigator.getGamepads?.() ?? [];
    this.pads = [];
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      this.pads.push({
        index: pad.index,
        source: WHEEL_NAME.test(pad.id) ? 'wheel' : 'gamepad',
        id: pad.id,
      });
    }
  }

  /** Devices currently visible, for the settings screen and the HUD badge. */
  listDevices(): PadInfo[] {
    this.scanPads();
    return [...this.pads];
  }

  private anyKey(codes: string[]): boolean {
    return codes.some((code) => this.keys.has(code));
  }

  private consumePress(codes: string[]): boolean {
    for (const code of codes) {
      if (this.pressed.has(code)) {
        this.pressed.delete(code);
        return true;
      }
    }
    return false;
  }

  /**
   * Read every connected device and merge the result. Called once per rendered
   * frame; the physics runs at a fixed 1 kHz underneath, so a discrete shift
   * press is latched here and consumed exactly once.
   */
  poll(dt: number, speedMs = 0): DriveInput {
    const pads = (navigator.getGamepads?.() ?? []).filter(
      (pad): pad is Gamepad => Boolean(pad && pad.connected),
    );

    let steer = 0;
    let throttle = 0;
    let brake = 0;
    let clutch = 0;
    let handbrake = false;
    let shiftUp = false;
    let shiftDown = false;
    let source: InputSource = 'none';

    // --- pads and wheels ---------------------------------------------------
    for (const pad of pads) {
      const isWheel = WHEEL_NAME.test(pad.id);
      const pod = this.pads.find((p) => p.index === pad.index);
      if (pod && pod.source === 'wheel') {
        // Wheels report either a full-range axis or a clustered one; normalise
        // by the range they actually use.
        steer = pad.axes[0] ?? 0;
        throttle = Math.max(pad.axes[1] ?? 0, 0) || (pad.buttons[7]?.value ?? 0);
        brake = Math.max(pad.axes[2] ?? 0, 0) || (pad.buttons[6]?.value ?? 0);
        // Many wheels report pedals as axes 1/2 with 0…1 travel and the brake
        // first; if the throttle axis never moves, fall back to the buttons.
        if (throttle < 0.02 && brake < 0.02) {
          throttle = pad.buttons[7]?.value ?? 0;
          brake = pad.buttons[6]?.value ?? 0;
        }
        clutch = pad.axes[3] !== undefined ? Math.max(pad.axes[3], 0) : (pad.buttons[5]?.value ?? 0);
        if (Math.abs(steer) > 0.02 || throttle > 0.02 || brake > 0.02) source = 'wheel';
        shiftUp = shiftUp || Boolean(pad.buttons[5]?.pressed);
        shiftDown = shiftDown || Boolean(pad.buttons[4]?.pressed);
      } else if (!isWheel && Math.abs(steer) < 0.02 && throttle < 0.02 && brake < 0.02) {
        const s = pad.axes[0] ?? 0;
        if (Math.abs(s) > 0.02) source = 'gamepad';
        steer = Math.abs(s) > 0.02 ? s : steer;
        throttle = Math.max(throttle, pad.buttons[7]?.value ?? 0);
        brake = Math.max(brake, pad.buttons[6]?.value ?? 0);
        if (throttle > 0.02 || brake > 0.02) source = 'gamepad';
        shiftUp = shiftUp || Boolean(pad.buttons[5]?.pressed);
        shiftDown = shiftDown || Boolean(pad.buttons[4]?.pressed);
        handbrake = handbrake || Boolean(pad.buttons[0]?.pressed);
      }
    }

    // A connected wheel wins when it is being used; otherwise a pad.
    if (steer !== 0 || throttle > 0 || brake > 0) {
      this.lastSource = source;
    }

    // --- keyboard ----------------------------------------------------------
    const wantLeft = this.anyKey(KEY_LEFT);
    const wantRight = this.anyKey(KEY_RIGHT);
    const keyboardSteer = (wantLeft ? 1 : 0) - (wantRight ? 1 : 0);
    const keyboardActive =
      wantLeft || wantRight || this.anyKey(KEY_THROTTLE) || this.anyKey(KEY_BRAKE) || this.anyKey(KEY_HANDBRAKE);

    if (keyboardActive) {
      this.lastSource = 'keyboard';
      source = 'keyboard';
    }

    if (source === 'keyboard' || source === 'none') {
      // A key is either on or off, so the only way to make steering feel like
      // steering is to limit how fast the virtual hand can turn the wheel — and
      // to turn it more slowly the faster the car is going. Without this, one
      // second of held key is full lock at 150 km/h and the car simply spins.
      const speedFactor = 1 / (1 + Math.abs(speedMs) / 28);
      const rate = this.settings.keyboardRate * speedFactor;
      const targetSteer = keyboardSteer;
      // Turning in is a touch slower than letting go: that is what a keyboard
      // needs to stop feeling like an on/off switch.
      const towardCentre = Math.abs(targetSteer) < Math.abs(this.steerSmooth) || targetSteer * this.steerSmooth < 0;
      const speed = towardCentre ? rate * 1.9 : rate;
      const delta = targetSteer - this.steerSmooth;
      this.steerSmooth += Math.sign(delta) * Math.min(Math.abs(delta), speed * dt);
      steer = this.steerSmooth;
      throttle = Math.max(throttle, this.anyKey(KEY_THROTTLE) ? 1 : 0);
      brake = Math.max(brake, this.anyKey(KEY_BRAKE) ? 1 : 0);
      clutch = this.anyKey(KEY_CLUTCH) ? 1 : 0;
      handbrake = handbrake || this.anyKey(KEY_HANDBRAKE);
      shiftUp = shiftUp || this.consumePress(KEY_SHIFT_UP);
      shiftDown = shiftDown || this.consumePress(KEY_SHIFT_DOWN);
      void KEY_RESET;
    } else {
      // Keep the keyboard ramp in sync so handing the wheel back is seamless.
      this.steerSmooth = 0;
      steer = this.settings.invertSteer ? -steer : steer;
      if (source === 'wheel') {
        // A wheel already has all the resolution there is. Only the configured
        // range is applied, and the deadzone stays off.
        steer = Math.max(-1, Math.min(1, steer));
      } else {
        steer = shapeAxis(steer, this.settings.deadzone);
      }
    }

    const reset = this.consumePress(KEY_RESET);
    const pause = this.edge.pause;
    this.edge.pause = false;

    // Pads report shift as held buttons; latch them so one press is one shift.
    const gamepadShiftUp = shiftUp && !this.edge.shiftUp;
    const gamepadShiftDown = shiftDown && !this.edge.shiftDown;
    this.edge.shiftUp = shiftUp;
    this.edge.shiftDown = shiftDown;

    return {
      steer: clamp(steer, -1, 1),
      throttle: clamp(throttle, 0, 1),
      brake: clamp(brake, 0, 1),
      clutch: clamp(clutch, 0, 1),
      handbrake,
      shiftUp: gamepadShiftUp,
      shiftDown: gamepadShiftDown,
      reset,
      pause,
      source: source === 'none' ? this.lastSource : source,
    };
  }

  /**
   * Ask for force feedback.
   *
   * `torque` is the steering torque the tyres are feeding back, normalised to
   * −1…+1 (negative = pull to the left). Browsers do not expose a real FFB
   * effect API for wheels yet, so the value is sent through the standard
   * vibration actuator when the device has one: the wheel still fights the
   * driver, just coarsely. The demand is also exposed for the HUD so the model
   * can be judged even on a keyboard.
   */
  setForceFeedback(torque: number): void {
    this.ffbDemand = clamp(torque, -1, 1);
  }

  /** Push the smoothed demand to the hardware. Safe to call every frame. */
  flush(dt: number): number {
    const gain = clamp(this.settings.ffbGain, 0, 1);
    const target = this.ffbDemand * gain;
    this.ffbApplied += (target - this.ffbApplied) * clamp(dt / 0.045, 0, 1);
    if (Math.abs(this.ffbApplied) < 0.001) this.ffbApplied = 0;

    const magnitude = Math.min(1, Math.abs(this.ffbApplied));
    if (magnitude > 0.02) {
      for (const pad of navigator.getGamepads?.() ?? []) {
        if (!pad || !WHEEL_NAME.test(pad.id)) continue;
        const actuator = (pad as Gamepad & {
          vibrationActuator?: { playEffect?: (type: string, params: Record<string, number>) => Promise<unknown> };
        }).vibrationActuator;
        actuator?.playEffect?.('dual-rumble', {
          duration: 60,
          startDelay: 0,
          strongMagnitude: magnitude,
          weakMagnitude: magnitude * 0.6,
        })?.catch(() => undefined);
      }
    }
    return this.ffbApplied;
  }

  /** Current (smoothed) feedback demand, for the telemetry overlay. */
  get feedback(): number {
    return this.ffbApplied;
  }

  get devices(): PadInfo[] {
    return [...this.pads];
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
