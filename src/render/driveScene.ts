import * as THREE from 'three';
import type { CarSpec, TrackGeometry } from '../core/types';
import {
  buildKerbGeometry,
  buildTrackRibbon,
  buildChequerGeometry,
  buildTerrainGeometry,
  makeBoardTexture,
  makeGrassTexture,
  sampleNormal,
  toRenderZ,
} from './trackMesh';

/**
 * The driving view.
 *
 * Deliberately built from primitives: the point of this stage is to make the
 * physics *drivable* and judgeable — the camera, the road surface and the sense
 * of speed are what tell you whether the car is behaving. Hand-made car models
 * and lighting come later; everything here is disposable.
 */
export interface DriveSceneOptions {
  geometry: TrackGeometry;
  car: CarSpec;
}

const CAR_ACCENT: Record<string, number> = {
  road: 0xd8dde3,
  f4: 0x2f7ce0,
  tcr: 0xe0b23a,
  gt4: 0x39b26a,
  gt3: 0xd9432a,
  prototype: 0x8b5cf6,
};

/** Placeholder body proportions, derived from the wheelbase and track width. */
export function bodyProportions(car: CarSpec): { lengthM: number; widthM: number; heightM: number } {
  const wheelbase = car.wheelbaseMm / 1000;
  const track = car.trackWidthMm / 1000;
  const heightByClass: Record<string, number> = {
    road: 1.22,
    tcr: 1.35,
    gt4: 1.2,
    gt3: 1.16,
    f4: 0.98,
    prototype: 1.02,
  };
  return {
    lengthM: wheelbase * 1.62,
    widthM: track + 0.16,
    heightM: heightByClass[car.classId] ?? 1.2,
  };
}

export class DriveScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private carGroup = new THREE.Group();
  private wheels: THREE.Object3D[] = [];
  private wheelPivots: THREE.Object3D[] = [];
  private brakeLights: THREE.Mesh[] = [];
  private chaseYaw = 0;
  private chasePosition = new THREE.Vector3();

  private disposed = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private options: DriveSceneOptions,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene.fog = new THREE.Fog(0x9fb7cd, 260, 1100);
    this.scene.background = new THREE.Color(0x8ea9c2);

    this.camera = new THREE.PerspectiveCamera(62, 1, 0.3, 4000);

    const hemi = new THREE.HemisphereLight(0xdce9ff, 0x30402c, 0.95);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff2dd, 2.4);
    sun.position.set(-160, 220, 120);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 700;
    const shadowSize = 120;
    sun.shadow.camera.left = -shadowSize;
    sun.shadow.camera.right = shadowSize;
    sun.shadow.camera.top = shadowSize;
    sun.shadow.camera.bottom = -shadowSize;
    this.scene.add(sun);
    this.scene.add(sun.target);

    this.buildTerrain();
    this.buildTrack();
    this.buildCar();
    this.scene.add(this.carGroup);

    this.sun = sun;
    this.resize();
  }

  private sun: THREE.DirectionalLight;

  private buildTerrain(): void {
    // The ground follows the circuit's elevation profile. A flat plane looks
    // fine until you check where the road actually is: with ±6 m of elevation
    // it swallows every downhill section whole.
    const grassTexture = makeGrassTexture();
    const terrainGeometry = buildTerrainGeometry(this.options.geometry);
    const grass = new THREE.Mesh(
      terrainGeometry,
      new THREE.MeshStandardMaterial({
        color: grassTexture ? 0xffffff : 0x51663c,
        map: grassTexture ?? null,
        roughness: 0.98,
        metalness: 0,
      }),
    );
    grass.receiveShadow = true;
    this.scene.add(grass);

    // Beyond the heightfield, a huge flat plane at the height the terrain
    // settles to. Without it the world simply ends 320 m away and you look at
    // the sky below the horizon.
    const farTexture = grassTexture?.clone() ?? null;
    if (farTexture) {
      farTexture.needsUpdate = true;
      farTexture.repeat.set(200, 200);
    }
    const span = Math.max(1, (terrainGeometry.userData.spanM as number) ?? 1000);
    const far = new THREE.Mesh(
      new THREE.PlaneGeometry(span * 12, span * 12),
      new THREE.MeshStandardMaterial({
        color: farTexture ? 0xffffff : 0x51663c,
        map: farTexture,
        roughness: 1,
        metalness: 0,
      }),
    );
    far.rotation.x = -Math.PI / 2;
    far.position.set(
      (this.options.geometry.bounds.minX + this.options.geometry.bounds.maxX) / 2,
      // A little below the heightfield's edge: at the same height the two
      // surfaces z-fight into a white shimmer along the horizon.
      ((terrainGeometry.userData.edgeElevationM as number) ?? 0) - 0.35,
      toRenderZ((this.options.geometry.bounds.minZ + this.options.geometry.bounds.maxZ) / 2),
    );
    this.scene.add(far);
  }

  private buildTrack(): void {
    const { geometry } = this.options;
    const width = geometry.spec.widthM;

    // Run-off either side. Real circuits have asphalt or gravel here, and it is
    // the first thing that tells the eye where the circuit ends: without it the
    // asphalt and the grass meet with nothing in between.
    // A strip of grass between the white line and the run-off keeps the two
    // greys from merging into one wide road.
    const runOff = new THREE.MeshStandardMaterial({ color: 0x76786e, roughness: 0.96 });
    for (const side of [-1, 1]) {
      const surface = new THREE.Mesh(
        buildTrackRibbon(geometry, {
          widthM: 8,
          offsetM: side * (width / 2 + 2.2 + 4),
          liftM: 0.015,
        }),
        runOff,
      );
      surface.receiveShadow = true;
      this.scene.add(surface);
    }

    const asphalt = new THREE.Mesh(
      buildTrackRibbon(geometry, { widthM: width, liftM: 0.05 }),
      new THREE.MeshStandardMaterial({ color: 0x3b3f45, roughness: 0.94, metalness: 0.02 }),
    );
    asphalt.receiveShadow = true;
    this.scene.add(asphalt);

    // White edge lines. These are the single most useful thing on the screen
    // when you cannot see the road ahead: they bound the drivable surface for
    // the whole lap, including round blind corners.
    const lineMaterial = new THREE.MeshStandardMaterial({
      color: 0xf3f6f9,
      roughness: 0.6,
      emissive: 0x1a1d21,
      emissiveIntensity: 0.4,
    });
    for (const side of [-1, 1]) {
      const line = new THREE.Mesh(
        buildTrackRibbon(geometry, {
          widthM: 0.34,
          offsetM: side * (width / 2 - 0.34),
          liftM: 0.062,
        }),
        lineMaterial,
      );
      this.scene.add(line);
    }

    // Kerbs at the corners, red and white in two-metre blocks.
    const kerbs = new THREE.Mesh(
      buildKerbGeometry(geometry, width),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }),
    );
    kerbs.receiveShadow = true;
    this.scene.add(kerbs);

    // Start / finish: a chequered strip across the full width.
    const startLine = new THREE.Mesh(
      buildChequerGeometry(geometry, { widthM: width, depthM: 1.6 }),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }),
    );
    this.scene.add(startLine);

    // Braking boards: 150 / 100 / 50 m before every corner, on the outside of
    // the turn, facing back down the track. On a circuit you cannot see across,
    // these are what make a braking point a number instead of a guess.
    const boardMaterialCache = new Map<number, THREE.Material>();
    for (const corner of geometry.corners) {
      const outside = corner.direction === 'left' ? -1 : 1;
      for (const distance of [150, 100, 50]) {
        const s = corner.startS - distance;
        if (s < 10) continue;
        const index = Math.min(geometry.samples.length - 1, Math.max(0, Math.round(s / (geometry.samples[1]!.s - geometry.samples[0]!.s))));
        const sample = geometry.samples[index]!;
        const { nx, nz } = sampleNormal(sample);
        const offset = outside * (width / 2 + 3.4);
        let material = boardMaterialCache.get(distance);
        if (!material) {
          const texture = makeBoardTexture(String(distance));
          material = new THREE.MeshStandardMaterial({
            map: texture ?? null,
            color: texture ? 0xffffff : 0xe8eef6,
            roughness: 0.75,
          });
          boardMaterialCache.set(distance, material);
        }
        const board = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.35, 0.1), material);
        board.position.set(
          sample.x + nx * offset,
          sample.elevationM + 1.1,
          toRenderZ(sample.z + nz * offset),
        );
        // Face back down the track, towards the car that is about to brake.
        board.rotation.y = sample.heading - Math.PI / 2;
        board.castShadow = true;
        this.scene.add(board);
      }
    }

    // Distance markers every 250 m on the left, so a driver can count down to a
    // corner without a HUD.
    const markerMaterial = new THREE.MeshStandardMaterial({ color: 0xe8eef6, roughness: 0.8 });
    const step = geometry.samples[1]!.s - geometry.samples[0]!.s;
    for (let s = 250; s < geometry.lengthM; s += 250) {
      const sample = geometry.samples[Math.round(s / step) % geometry.samples.length]!;
      const { nx, nz } = sampleNormal(sample);
      const marker = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.6, 0.22), markerMaterial);
      marker.position.set(
        sample.x + nx * (width / 2 + 2.2),
        sample.elevationM + 0.8,
        toRenderZ(sample.z + nz * (width / 2 + 2.2)),
      );
      marker.castShadow = true;
      this.scene.add(marker);
    }
  }

  private buildCar(): void {
    const car = this.options.car;
    const accent = CAR_ACCENT[car.classId] ?? 0xcccccc;
    const bodyMaterial = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.35, metalness: 0.45 });
    const darkMaterial = new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.55, metalness: 0.3 });
    const glassMaterial = new THREE.MeshStandardMaterial({
      color: 0x0d1620,
      roughness: 0.12,
      metalness: 0.85,
      transparent: true,
      opacity: 0.85,
    });

    // The spec sheet has wheelbase and track width; body proportions are derived
    // from them by class, which is enough for a placeholder shape.
    const proportions = bodyProportions(car);
    const length = proportions.lengthM;
    const widthBody = proportions.widthM;
    const height = proportions.heightM;

    const hull = new THREE.Mesh(new THREE.BoxGeometry(length, height * 0.55, widthBody), bodyMaterial);
    hull.position.y = height * 0.42;
    hull.castShadow = true;
    this.carGroup.add(hull);

    const nose = new THREE.Mesh(new THREE.BoxGeometry(length * 0.34, height * 0.32, widthBody * 0.82), bodyMaterial);
    nose.position.set(length * 0.42, height * 0.3, 0);
    nose.castShadow = true;
    this.carGroup.add(nose);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(length * 0.36, height * 0.42, widthBody * 0.7), glassMaterial);
    cabin.position.set(-length * 0.04, height * 0.78, 0);
    this.carGroup.add(cabin);

    // Rear wing — on every car in the garage it is the biggest visual cue of class.
    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, widthBody * 1.02), darkMaterial);
    wing.position.set(-length * 0.46, height * 0.95, 0);
    wing.castShadow = true;
    this.carGroup.add(wing);

    for (const side of [-1, 1]) {
      const stay = new THREE.Mesh(new THREE.BoxGeometry(0.1, height * 0.42, 0.05), darkMaterial);
      stay.position.set(-length * 0.46, height * 0.72, side * widthBody * 0.38);
      this.carGroup.add(stay);
    }

    // Wheels: pivot (steering) with a spinning cylinder inside.
    const radius = 0.34;
    const tyreMaterial = new THREE.MeshStandardMaterial({ color: 0x121316, roughness: 0.95 });
    const rimMaterial = new THREE.MeshStandardMaterial({ color: 0x9aa4b0, roughness: 0.35, metalness: 0.85 });
    const wheelGeometry = new THREE.CylinderGeometry(radius, radius, 0.28, 20);
    wheelGeometry.rotateX(Math.PI / 2);
    const rimGeometry = new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, 0.29, 12);
    rimGeometry.rotateX(Math.PI / 2);

    const trackWidth = car.trackWidthMm / 1000;
    const wheelbase = car.wheelbaseMm / 1000;
    const positions: Array<[number, number]> = [
      [wheelbase * 0.5, 1],
      [wheelbase * 0.5, -1],
      [-wheelbase * 0.5, 1],
      [-wheelbase * 0.5, -1],
    ];
    for (const [x, side] of positions) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, radius, (side * trackWidth) / 2);
      const wheel = new THREE.Mesh(wheelGeometry, tyreMaterial);
      wheel.castShadow = true;
      const rim = new THREE.Mesh(rimGeometry, rimMaterial);
      wheel.add(rim);
      pivot.add(wheel);
      this.carGroup.add(pivot);
      this.wheels.push(wheel);
      this.wheelPivots.push(pivot);
    }

    // Brake lights: an emissive strip at the back.
    const lightMaterial = new THREE.MeshStandardMaterial({ color: 0x3a0a06, emissive: 0xff2a12, emissiveIntensity: 0.4 });
    for (const side of [-1, 1]) {
      const light = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.26), lightMaterial.clone());
      light.position.set(-length * 0.5, height * 0.5, side * widthBody * 0.28);
      this.carGroup.add(light);
      this.brakeLights.push(light);
    }

    this.chasePosition.set(0, 3, -7);
  }

  resize(): void {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Draw one frame. `state` comes straight from the simulation; nothing here is
   * allowed to influence the physics.
   */
  render(state: {
    x: number;
    z: number;
    yaw: number;
    speedMs: number;
    steerRad: number;
    elevationM: number;
    throttle: number;
    brake: number;
    wheels: Array<{ angularSpeedRad: number; radiusM: number }>;
    gear: number;
    rpm: number;
  }, dt: number): void {
    if (this.disposed) return;

    this.carGroup.position.set(state.x, state.elevationM, toRenderZ(state.z));
    this.carGroup.rotation.y = state.yaw;
    // Pitch the body with longitudinal load for a little life (visual only).
    const pitch = Math.max(-0.06, Math.min(0.06, (state.brake - state.throttle) * 0.035));
    this.carGroup.rotation.z = 0;
    this.carGroup.rotation.x = pitch;

    for (let i = 0; i < 4; i++) {
      const wheel = this.wheels[i]!;
      const info = state.wheels[i];
      if (info) wheel.rotation.z -= (info.angularSpeedRad * dt) % (Math.PI * 2) * (i % 2 === 0 ? 1 : 1);
      const pivot = this.wheelPivots[i]!;
      if (i < 2) pivot.rotation.y = -state.steerRad;
    }
    for (const light of this.brakeLights) {
      const material = light.material as THREE.MeshStandardMaterial;
      material.emissiveIntensity = state.brake > 0.05 ? 2.4 : 0.35;
    }

    // Chase camera: follows the car's heading with lag, so a slide still reads
    // as a slide instead of the camera snapping to the nose.
    const targetYaw = state.yaw;
    let delta = targetYaw - this.chaseYaw;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    this.chaseYaw += delta * Math.min(1, dt * 4.5);

    const speed = Math.abs(state.speedMs);
    const distance = 7.2 + speed * 0.05;
    const height = 3.1 + speed * 0.012;
    const desired = new THREE.Vector3(
      state.x - Math.cos(this.chaseYaw) * distance,
      state.elevationM + height,
      toRenderZ(state.z) + Math.sin(this.chaseYaw) * distance,
    );
    this.chasePosition.lerp(desired, Math.min(1, dt * 9));
    this.camera.position.copy(this.chasePosition);

    const lookAhead = 12 + speed * 0.16;
    this.camera.lookAt(
      state.x + Math.cos(this.chaseYaw) * lookAhead,
      state.elevationM + 1.1,
      toRenderZ(state.z) - Math.sin(this.chaseYaw) * lookAhead,
    );
    const targetFov = 62 + Math.min(14, speed * 0.26);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 2);
    this.camera.updateProjectionMatrix();

    // Keep the shadow frustum around the car — a full-track shadow map is waste.
    this.sun.position.set(state.x - 160, 220, toRenderZ(state.z) + 120);
    this.sun.target.position.set(state.x, state.elevationM, toRenderZ(state.z));
    this.sun.target.updateMatrixWorld();

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material.dispose();
      }
    });
    this.renderer.dispose();
  }
}
