import * as THREE from 'three';
import type { TrackGeometry } from '../core/types';

/**
 * The living backdrop behind the menu.
 *
 * It renders the selected circuit as a real 3D ribbon (correct width, elevation
 * and kerbs) with a ghost car lapping at reference pace. It is deliberately
 * quiet: low contrast, slow camera drift, no UI-beating motion. The point is
 * that the menu is always showing *your* track, not a stock image.
 */

const KERB_WIDTH_M = 0.9;

function ribbonGeometry(
  geometry: TrackGeometry,
  halfWidth: number,
  offset: number,
  yOffset: number,
): THREE.BufferGeometry {
  const samples = geometry.samples;
  const n = samples.length;
  const positions = new Float32Array(n * 2 * 3);
  const indices: number[] = [];

  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    // Left normal of the direction of travel.
    const nx = -Math.sin(s.heading);
    const nz = Math.cos(s.heading);
    const lx = s.x + nx * (halfWidth + offset);
    const lz = s.z + nz * (halfWidth + offset);
    const rx = s.x - nx * (halfWidth + offset);
    const rz = s.z - nz * (halfWidth + offset);
    positions[i * 6 + 0] = lx;
    positions[i * 6 + 1] = s.elevationM + yOffset;
    positions[i * 6 + 2] = lz;
    positions[i * 6 + 3] = rx;
    positions[i * 6 + 4] = s.elevationM + yOffset;
    positions[i * 6 + 5] = rz;

    const next = (i + 1) % n;
    const a = i * 2;
    const b = i * 2 + 1;
    const c = next * 2;
    const d = next * 2 + 1;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Alternating red/white kerbs as vertex-coloured strips. */
function kerbGeometry(geometry: TrackGeometry, side: 1 | -1): THREE.BufferGeometry {
  const samples = geometry.samples;
  const n = samples.length;
  const halfWidth = geometry.spec.widthM / 2;
  const positions = new Float32Array(n * 2 * 3);
  const colors = new Float32Array(n * 2 * 3);
  const indices: number[] = [];
  const red = new THREE.Color('#e8402a');
  const white = new THREE.Color('#d9dde4');
  const blockLength = 6; // metres per colour block

  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    const nx = -Math.sin(s.heading) * side;
    const nz = Math.cos(s.heading) * side;
    const inner = halfWidth;
    const outer = halfWidth + KERB_WIDTH_M;
    positions[i * 6 + 0] = s.x + nx * inner;
    positions[i * 6 + 1] = s.elevationM + 0.02;
    positions[i * 6 + 2] = s.z + nz * inner;
    positions[i * 6 + 3] = s.x + nx * outer;
    positions[i * 6 + 4] = s.elevationM + 0.06;
    positions[i * 6 + 5] = s.z + nz * outer;

    const block = Math.floor(s.s / blockLength) % 2 === 0 ? red : white;
    for (let k = 0; k < 2; k++) {
      colors[i * 6 + k * 3 + 0] = block.r;
      colors[i * 6 + k * 3 + 1] = block.g;
      colors[i * 6 + k * 3 + 2] = block.b;
    }

    const next = (i + 1) % n;
    const a = i * 2;
    const b = i * 2 + 1;
    const c = next * 2;
    const d = next * 2 + 1;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class MenuScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private trackGroup = new THREE.Group();
  private ghost: THREE.Mesh;
  private ghostLight: THREE.PointLight;
  private geometry: TrackGeometry | null = null;
  private running = false;
  private time = 0;
  private lastFrame = performance.now();
  private centre = new THREE.Vector3();
  private radius = 600;
  private reduceMotion = false;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.camera = new THREE.PerspectiveCamera(38, 1, 1, 8000);
    this.camera.position.set(0, 500, 900);

    this.scene.fog = new THREE.FogExp2(0x05060a, 0.00035);

    const hemi = new THREE.HemisphereLight(0x9fb4d6, 0x0a0c10, 0.65);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffd2b8, 1.35);
    key.position.set(-800, 900, 500);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x4fa8ff, 0.55);
    rim.position.set(700, 400, -600);
    this.scene.add(rim);

    const accent = new THREE.PointLight(0xff3d1f, 1.6, 2600, 2);
    accent.position.set(260, 220, -180);
    this.scene.add(accent);

    // Ground plane with a faint grid, so the ribbon has a stage to sit on.
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(9000, 9000),
      new THREE.MeshStandardMaterial({ color: 0x070a0f, roughness: 1, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -26;
    this.scene.add(ground);

    const grid = new THREE.GridHelper(9000, 90, 0x121822, 0x0d1219);
    grid.position.y = -25;
    this.scene.add(grid);

    this.ghost = new THREE.Mesh(
      new THREE.BoxGeometry(4.4, 1.5, 2),
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: new THREE.Color('#ff6a3d'),
        emissiveIntensity: 2.2,
        roughness: 0.3,
        metalness: 0.2,
      }),
    );
    this.ghostLight = new THREE.PointLight(0xff5a2a, 2.4, 260, 2);
    this.scene.add(this.ghost, this.ghostLight);

    this.scene.add(this.trackGroup);
    this.resize();
    window.addEventListener('resize', this.resize);
  }

  setTrack(geometry: TrackGeometry, accent: string): void {
    this.geometry = geometry;
    this.trackGroup.clear();
    this.disposeGroup(this.trackGroup);

    const asphalt = new THREE.MeshStandardMaterial({
      color: 0x171b22,
      roughness: 0.82,
      metalness: 0.12,
      emissive: new THREE.Color(accent).multiplyScalar(0.05),
    });
    const road = new THREE.Mesh(ribbonGeometry(geometry, geometry.spec.widthM / 2, 0, 0), asphalt);
    road.renderOrder = 1;
    this.trackGroup.add(road);

    const kerbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.05 });
    this.trackGroup.add(new THREE.Mesh(kerbGeometry(geometry, 1), kerbMat));
    this.trackGroup.add(new THREE.Mesh(kerbGeometry(geometry, -1), kerbMat));

    // Centreline: a thin glowing stripe, the same colour as the UI accent.
    const centreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(accent), transparent: true, opacity: 0.22 });
    const centreLine = new THREE.Mesh(ribbonGeometry(geometry, 0.12, 0, 0.05), centreMat);
    this.trackGroup.add(centreLine);

    // Start/finish line.
    const start = geometry.start;
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(geometry.spec.widthM, 0.08, 1.2),
      new THREE.MeshStandardMaterial({ color: 0xe8eaee, emissive: 0xffffff, emissiveIntensity: 0.35 }),
    );
    line.position.set(start.x, start.elevationM + 0.08, start.z);
    line.rotation.y = -start.heading;
    this.trackGroup.add(line);

    const b = geometry.bounds;
    this.centre.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
    this.radius = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 0.82 + 140;

    (this.scene.fog as THREE.FogExp2).density = 0.00028;
    this.trackGroup.position.y = 0;

    // Scale the ghost to the track and start it at the line.
    const scale = THREE.MathUtils.clamp(geometry.spec.widthM / 12, 0.75, 1.25);
    this.ghost.scale.setScalar(scale);
    this.time = 0;
  }

  setReduceMotion(value: boolean): void {
    this.reduceMotion = value;
  }

  resize = (): void => {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  };

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    this.renderer.setAnimationLoop(this.tick);
  }

  stop(): void {
    this.running = false;
    this.renderer.setAnimationLoop(null);
  }

  private tick = (): void => {
    const now = performance.now();
    const dt = Math.min(Math.max((now - this.lastFrame) / 1000, 0), 0.1);
    this.lastFrame = now;
    this.time += dt;

    if (this.geometry) {
      const geo = this.geometry;
      const lapTime = geo.spec.referenceLapS;
      const progress = (this.time / lapTime) % 1;
      const s = progress * geo.lengthM;
      const step = geo.samples[1]!.s - geo.samples[0]!.s;
      const index = Math.floor(s / step) % geo.samples.length;
      const sample = geo.samples[index]!;
      const next = geo.samples[(index + 1) % geo.samples.length]!;
      this.ghost.position.set(sample.x, sample.elevationM + 1.1, sample.z);
      const heading = Math.atan2(next.z - sample.z, next.x - sample.x);
      this.ghost.rotation.y = -heading;
      this.ghostLight.position.set(sample.x, sample.elevationM + 3, sample.z);

      if (!this.reduceMotion) {
        // Slow orbital drift; the camera never stops, so the frame feels alive.
        const t = this.time * 0.045;
        const height = this.radius * 0.62;
        this.camera.position.set(
          this.centre.x + Math.cos(t) * this.radius,
          height + Math.sin(t * 0.7) * height * 0.12,
          this.centre.z + Math.sin(t) * this.radius,
        );
        this.camera.lookAt(this.centre.x, 20, this.centre.z);
      } else {
        this.camera.position.set(this.centre.x + this.radius, this.radius * 0.7, this.centre.z + this.radius);
        this.camera.lookAt(this.centre.x, 0, this.centre.z);
      }
    }

    this.renderer.render(this.scene, this.camera);
  };

  private disposeGroup(group: THREE.Object3D): void {
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        const material = child.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material.dispose();
      }
    });
  }

  dispose(): void {
    this.stop();
    window.removeEventListener('resize', this.resize);
    this.disposeGroup(this.scene);
    this.renderer.dispose();
  }
}
