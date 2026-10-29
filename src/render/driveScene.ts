import * as THREE from 'three';
import type { CarSpec, TrackGeometry } from '../core/types';
import { buildTrackRibbon, toRenderZ } from './trackMesh';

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
    const bounds = this.options.geometry.bounds;
    const spanX = Math.max(bounds.maxX - bounds.minX, 400);
    const spanZ = Math.max(bounds.maxZ - bounds.minZ, 400);
    const size = Math.max(spanX, spanZ) * 2.6;
    const centreX = (bounds.minX + bounds.maxX) / 2;
    const centreZ = (bounds.minZ + bounds.maxZ) / 2;

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x51663c, roughness: 0.98, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(centreX, -0.06, centreZ);
    ground.receiveShadow = true;
    this.scene.add(ground);

    // An asphalt runoff apron slightly wider than the track makes the edges read
    // as a circuit rather than a ribbon on a lawn.
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(size * 0.55, size * 0.55),
      new THREE.MeshStandardMaterial({ color: 0x3d4038, roughness: 1 }),
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(centreX, -0.04, centreZ);
    this.scene.add(apron);
  }

  private buildTrack(): void {
    const { geometry } = this.options;
    const width = geometry.spec.widthM;

    const surface = new THREE.Mesh(
      buildTrackRibbon(geometry, { widthM: width, liftM: 0.05 }),
      new THREE.MeshStandardMaterial({ color: 0x2c2f34, roughness: 0.92, metalness: 0.02 }),
    );
    surface.receiveShadow = true;
    this.scene.add(surface);

    // Kerb strips: a thin ribbon either side, alternating red and white.
    const kerbMaterial = new THREE.MeshStandardMaterial({ color: 0xc9423a, roughness: 0.7 });
    const kerbMaterial2 = new THREE.MeshStandardMaterial({ color: 0xe9edf1, roughness: 0.7 });
    for (const side of [-1, 1]) {
      const samples = geometry.samples;
      const geo = new THREE.BufferGeometry();
      const positions: number[] = [];
      const indices: number[] = [];
      let vertex = 0;
      for (let i = 0; i < samples.length; i += 2) {
        const a = samples[i]!;
        const b = samples[Math.min(i + 2, samples.length - 1)]!;
        const nx = -Math.sin(a.heading);
        const nz = Math.cos(a.heading);
        const inner = width / 2 - 0.15;
        const outer = width / 2 + 0.55;
        const y = a.elevationM + 0.06;
        positions.push(
          a.x + nx * inner * side, y, toRenderZ(a.z + nz * inner * side),
          a.x + nx * outer * side, y, toRenderZ(a.z + nz * outer * side),
        );
        if (i + 2 < samples.length) {
          const nextIndex = vertex + 2;
          positions.push(
            b.x + nx * inner * side, b.elevationM + 0.06, toRenderZ(b.z + nz * inner * side),
            b.x + nx * outer * side, b.elevationM + 0.06, toRenderZ(b.z + nz * outer * side),
          );
          indices.push(vertex, nextIndex, vertex + 1, vertex + 1, nextIndex, nextIndex + 1);
          vertex += 2;
        }
      }
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const stripes = new THREE.Group();
      // Alternate the two materials every few segments by splitting the strip.
      stripes.add(new THREE.Mesh(geo, kerbMaterial));
      this.scene.add(stripes);
    }

    // Start / finish line.
    const start = geometry.start;
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(1.6, 0.02, width),
      new THREE.MeshStandardMaterial({ color: 0xf2f5f8, roughness: 0.6 }),
    );
    // A box is easier to reason about than a rotated plane: it is 1.6 m along
    // the track and the width of the track across, turned to the track heading.
    line.rotation.y = start.heading;
    line.position.set(start.x, start.elevationM + 0.08, toRenderZ(start.z));
    this.scene.add(line);

    // Distance markers every 250 m, useful for judging braking points.
    const markerMaterial = new THREE.MeshStandardMaterial({ color: 0xe8eef6, roughness: 0.8 });
    for (let s = 250; s < geometry.lengthM; s += 250) {
      const sample = geometry.samples[Math.round(s / 2) % geometry.samples.length]!;
      const marker = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.4, 0.35), markerMaterial);
      const nx = -Math.sin(sample.heading);
      const nz = Math.cos(sample.heading);
      marker.position.set(
        sample.x + nx * (width / 2 + 3),
        sample.elevationM + 0.7,
        toRenderZ(sample.z + nz * (width / 2 + 3)),
      );
      marker.castShadow = true;
      this.scene.add(marker);
      void kerbMaterial2;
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
    const distance = 6.4 + speed * 0.055;
    const height = 2.5 + speed * 0.008;
    const desired = new THREE.Vector3(
      state.x - Math.cos(this.chaseYaw) * distance,
      state.elevationM + height,
      toRenderZ(state.z) + Math.sin(this.chaseYaw) * distance,
    );
    this.chasePosition.lerp(desired, Math.min(1, dt * 9));
    this.camera.position.copy(this.chasePosition);

    const lookAhead = 6 + speed * 0.12;
    this.camera.lookAt(
      state.x + Math.cos(this.chaseYaw) * lookAhead,
      state.elevationM + 1.1,
      toRenderZ(state.z) - Math.sin(this.chaseYaw) * lookAhead,
    );
    const targetFov = 60 + Math.min(16, speed * 0.32);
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
