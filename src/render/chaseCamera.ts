import * as THREE from 'three';

/** Everything the chase camera needs to know about the car, in render space. */
export interface ChaseTarget {
  /** Car position, render space (z already flipped by toRenderZ). */
  x: number;
  z: number;
  /** Car heading, radians, render space. */
  yaw: number;
  /** Road height under the car, metres. */
  elevationM: number;
  /** Signed speed, m/s. */
  speedMs: number;
}

export interface ChasePose {
  position: THREE.Vector3;
  /** Heading the camera is following, radians. */
  yaw: number;
}

/**
 * Follow camera for the driving view.
 *
 * Two things matter and they pull in opposite directions: the camera has to
 * follow the car's *heading* (so a slide reads as a slide instead of the view
 * snapping to the nose), but it must never be behind where the driver is
 * looking. Lag on the yaw gives the first; a long look-ahead point gives the
 * second.
 *
 * It also has a rule that cost a playtest to learn: **it starts on the car**.
 * The camera used to begin at the world origin and interpolate towards the car,
 * which is several hundred metres away on a circuit whose infield is the
 * origin — so the first second of every session, and of every reset back to the
 * start line, was a flight over empty grass with no road in sight until the
 * camera arrived. It now snaps on the first update and after any teleport.
 */
export class ChaseCamera {
  readonly position = new THREE.Vector3();
  yaw = 0;

  private placed = false;
  private carPosition = new THREE.Vector3();
  private desired = new THREE.Vector3();

  /** Nearest the camera ever gets, metres behind the car. */
  static readonly MIN_DISTANCE_M = 6.6;
  /** Height above the road when stationary, metres. */
  static readonly MIN_HEIGHT_M = 2.75;
  /** A jump bigger than this means the car was teleported (reset, restart). */
  static readonly TELEPORT_M = 25;

  update(car: ChaseTarget, dt: number): ChasePose {
    const speed = Math.abs(car.speedMs);
    const distance = ChaseCamera.MIN_DISTANCE_M + speed * 0.05;
    const height = ChaseCamera.MIN_HEIGHT_M + speed * 0.011;

    this.carPosition.set(car.x, car.elevationM, car.z);
    const teleported = this.position.distanceTo(this.carPosition) > ChaseCamera.TELEPORT_M;
    const snap = !this.placed || teleported;

    if (snap) {
      this.yaw = car.yaw;
    } else {
      let delta = car.yaw - this.yaw;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      this.yaw += delta * Math.min(1, dt * 4.5);
    }

    this.desired.set(
      car.x - Math.cos(this.yaw) * distance,
      car.elevationM + height,
      car.z + Math.sin(this.yaw) * distance,
    );

    if (snap) this.position.copy(this.desired);
    else this.position.lerp(this.desired, Math.min(1, dt * 9));
    this.placed = true;

    return { position: this.position, yaw: this.yaw };
  }

  /** Look-ahead point in front of the car, which the camera aims at. */
  lookAt(car: ChaseTarget, target = new THREE.Vector3()): THREE.Vector3 {
    const lookAhead = 12 + Math.abs(car.speedMs) * 0.16;
    return target.set(
      car.x + Math.cos(this.yaw) * lookAhead,
      car.elevationM + 1.1,
      car.z - Math.sin(this.yaw) * lookAhead,
    );
  }
}
