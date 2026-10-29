import * as THREE from 'three';
import type { CarSpec } from '../core/types';

/**
 * Garage showroom. The car is assembled procedurally from primitives, so it is
 * honest about being a placeholder: it is there to give scale, proportion and
 * class character (open-wheel vs GT vs prototype) while the real models are
 * still to come. Geometry is cheap and disposed on every car change.
 */
export class Showroom {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private carGroup = new THREE.Group();
  private turntable = new THREE.Group();
  private wheels: THREE.Object3D[] = [];
  private running = false;
  private angle = 0.6;
  private lastFrame = performance.now();
  private dragging = false;
  private lastX = 0;
  private autoRotate = true;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.camera = new THREE.PerspectiveCamera(34, 2, 0.1, 200);
    this.camera.position.set(5.4, 2.4, 7.4);
    this.camera.lookAt(0, 0.55, 0);

    this.scene.add(new THREE.HemisphereLight(0xc8d8ff, 0x0a0c10, 0.85));

    const key = new THREE.DirectionalLight(0xfff0e0, 2.1);
    key.position.set(5, 7, 5);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x66a8ff, 1.1);
    rim.position.set(-6, 3, -5);
    this.scene.add(rim);

    const fill = new THREE.PointLight(0xff5a2a, 12, 20, 2);
    fill.position.set(-2.5, 1.2, 4);
    this.scene.add(fill);

    // Turntable disc.
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(4.6, 4.6, 0.06, 64),
      new THREE.MeshStandardMaterial({ color: 0x0b0e13, roughness: 0.35, metalness: 0.6 }),
    );
    disc.position.y = -0.03;
    this.scene.add(disc);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(4.55, 0.012, 8, 128),
      new THREE.MeshBasicMaterial({ color: 0x2a3341 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.02;
    this.scene.add(ring);

    const accentRing = new THREE.Mesh(
      new THREE.TorusGeometry(4.2, 0.014, 8, 128, Math.PI * 0.62),
      new THREE.MeshBasicMaterial({ color: 0xff3d1f, transparent: true, opacity: 0.65 }),
    );
    accentRing.rotation.x = Math.PI / 2;
    accentRing.rotation.z = -0.4;
    accentRing.position.y = 0.03;
    this.scene.add(accentRing);

    this.turntable.add(this.carGroup);
    this.scene.add(this.turntable);

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointerleave', this.onPointerUp);
    window.addEventListener('resize', this.resize);
    this.resize();
  }

  private onPointerDown = (event: PointerEvent): void => {
    this.dragging = true;
    this.lastX = event.clientX;
    this.autoRotate = false;
    this.canvas.setPointerCapture?.(event.pointerId);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = event.clientX - this.lastX;
    this.lastX = event.clientX;
    this.angle -= dx * 0.008;
  };

  private onPointerUp = (): void => {
    this.dragging = false;
    // Resume the slow turn a couple of seconds after the user lets go.
    window.setTimeout(() => {
      if (!this.dragging) this.autoRotate = true;
    }, 2200);
  };

  setCar(car: CarSpec): void {
    this.disposeGroup(this.carGroup);
    this.wheels = [];
    const accent = new THREE.Color(car.accentHex);

    const paint = new THREE.MeshStandardMaterial({
      color: accent,
      roughness: 0.32,
      metalness: 0.55,
    });
    const dark = new THREE.MeshStandardMaterial({ color: 0x0e1116, roughness: 0.55, metalness: 0.35 });
    const glass = new THREE.MeshStandardMaterial({
      color: 0x0b1622,
      roughness: 0.08,
      metalness: 0.9,
      transparent: true,
      opacity: 0.92,
    });
    const carbon = new THREE.MeshStandardMaterial({ color: 0x14171d, roughness: 0.45, metalness: 0.25 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x0a0b0d, roughness: 0.95, metalness: 0.05 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x8d95a3, roughness: 0.3, metalness: 0.95 });

    const box = (
      w: number, h: number, d: number, material: THREE.Material,
      x: number, y: number, z: number, rotationY = 0,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.position.set(x, y, z);
      mesh.rotation.y = rotationY;
      this.carGroup.add(mesh);
      return mesh;
    };

    const addWheel = (x: number, z: number, radius: number, width: number): void => {
      const wheel = new THREE.Group();
      const tyre = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 28), rubber);
      tyre.rotation.z = Math.PI / 2;
      wheel.add(tyre);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, width * 1.02, 20), rimMat);
      rim.rotation.z = Math.PI / 2;
      wheel.add(rim);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.22, radius * 0.22, width * 1.1, 12), carbon);
      hub.rotation.z = Math.PI / 2;
      wheel.add(hub);
      wheel.position.set(x, radius, z);
      this.carGroup.add(wheel);
      this.wheels.push(wheel);
    };

    const isOpenWheel = car.classId === 'formula4';
    const isPrototype = car.classId === 'lmp3';

    if (isOpenWheel) {
      // Low, narrow monocoque with a long nose and exposed wheels.
      box(3.9, 0.42, 0.82, paint, 0, 0.52, 0);
      const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.28, 1.5, 4), paint);
      nose.rotation.z = Math.PI / 2;
      nose.rotation.x = Math.PI / 4;
      nose.position.set(2.25, 0.42, 0);
      this.carGroup.add(nose);
      box(0.55, 0.55, 0.62, paint, -1.25, 0.78, 0); // airbox / roll hoop
      box(0.9, 0.18, 0.42, glass, 0.15, 0.76, 0); // cockpit opening
      box(0.36, 0.5, 0.42, paint, -1.75, 0.5, 0); // engine cover
      box(1.75, 0.06, 0.34, carbon, 2.05, 0.22, 0); // front wing main plane
      box(0.3, 0.22, 0.3, carbon, 1.95, 0.32, 0.3);
      box(0.3, 0.22, 0.3, carbon, 1.95, 0.32, -0.3);
      box(1.15, 0.06, 0.28, carbon, -1.9, 0.92, 0); // rear wing
      box(1.15, 0.3, 0.06, carbon, -1.9, 0.78, 0.22);
      box(1.15, 0.3, 0.06, carbon, -1.9, 0.78, -0.22);
      addWheel(1.32, 0.78, 0.3, 0.24);
      addWheel(1.32, -0.78, 0.3, 0.24);
      addWheel(-1.32, 0.82, 0.34, 0.3);
      addWheel(-1.32, -0.82, 0.34, 0.3);
    } else if (isPrototype) {
      box(4.4, 0.5, 1.8, paint, 0, 0.42, 0);
      box(1.6, 0.34, 1.5, paint, 0.1, 0.78, 0); // cockpit hump
      box(1.2, 0.24, 1.3, glass, 0.75, 0.82, 0);
      box(0.9, 0.5, 0.08, carbon, -1.9, 0.95, 0); // shark fin
      box(1.85, 0.07, 0.34, carbon, 1.95, 0.24, 0); // front splitter
      box(1.85, 0.34, 0.06, carbon, -2.1, 0.72, 0.86);
      box(1.85, 0.34, 0.06, carbon, -2.1, 0.72, -0.86);
      box(1.85, 0.06, 1.7, carbon, -2.1, 0.9, 0); // rear wing
      box(0.5, 0.3, 1.75, carbon, 2.2, 0.22, 0); // front wing
      addWheel(1.45, 0.85, 0.32, 0.34);
      addWheel(1.45, -0.85, 0.32, 0.34);
      addWheel(-1.4, 0.85, 0.34, 0.4);
      addWheel(-1.4, -0.85, 0.34, 0.4);
    } else {
      // Road car / touring car / GT: shared silhouette, different proportions.
      const isGt = car.classId === 'gt3' || car.classId === 'gt4';
      const isTcr = car.classId === 'tcr';
      const length = isGt ? 4.5 : isTcr ? 4.3 : 4.15;
      const width = isGt ? 2.05 : isTcr ? 1.95 : 1.8;
      const bodyH = isGt ? 0.52 : isTcr ? 0.72 : 0.62;
      const ride = isGt ? 0.34 : isTcr ? 0.42 : 0.46;

      box(length, bodyH, width, paint, 0, ride + bodyH / 2, 0);
      const cabinH = isGt ? 0.42 : isTcr ? 0.6 : 0.52;
      box(length * 0.5, cabinH, width * 0.86, isTcr ? paint : glass, -length * 0.06, ride + bodyH + cabinH / 2, 0);
      // Bonnet / roof highlight strip in the accent colour.
      box(length * 0.42, 0.03, 0.18, carbon, length * 0.26, ride + bodyH + 0.015, 0);
      // Splitter and diffuser.
      box(0.42, 0.06, width * 0.98, carbon, length * 0.5, ride - 0.02, 0);
      box(0.34, 0.08, width * 0.9, carbon, -length * 0.5, ride, 0);
      // Wing: big on GT and TCR, subtle on the road car.
      const wingWidth = isGt ? 2.0 : isTcr ? 1.85 : 1.3;
      const wingHeight = isGt ? 1.02 : isTcr ? 1.15 : 0.95;
      box(0.34, 0.06, wingWidth, carbon, -length * 0.46, wingHeight, 0);
      if (isGt || isTcr) {
        box(0.08, 0.34, 0.06, carbon, -length * 0.46, wingHeight - 0.2, wingWidth * 0.4);
        box(0.08, 0.34, 0.06, carbon, -length * 0.46, wingHeight - 0.2, -wingWidth * 0.4);
      }
      // Mirrors.
      box(0.12, 0.1, 0.16, dark, length * 0.12, ride + bodyH + 0.14, width * 0.52);
      box(0.12, 0.1, 0.16, dark, length * 0.12, ride + bodyH + 0.14, -width * 0.52);

      const wheelRadius = isGt ? 0.36 : isTcr ? 0.34 : 0.32;
      const wheelWidth = isGt ? 0.34 : 0.26;
      addWheel(length * 0.31, width * 0.46, wheelRadius, wheelWidth);
      addWheel(length * 0.31, -width * 0.46, wheelRadius, wheelWidth);
      addWheel(-length * 0.31, width * 0.46, wheelRadius, wheelWidth);
      addWheel(-length * 0.31, -width * 0.46, wheelRadius, wheelWidth);
    }

    // Front and rear light bars, so the shape reads at a glance.
    box(0.06, 0.09, 0.62, new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xdfe9ff, emissiveIntensity: 1.6 }), car.classId === 'formula4' ? 2.0 : car.classId === 'lmp3' ? 2.2 : 2.24, 0.52, 0);
    box(0.06, 0.07, 0.5, new THREE.MeshStandardMaterial({ color: 0xff2a12, emissive: 0xff2a12, emissiveIntensity: 1.4 }), car.classId === 'formula4' ? -2.0 : -2.22, 0.55, 0);

    this.angle = 0.6;
    this.turntable.rotation.y = this.angle;
    void dark;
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
    if (this.autoRotate) this.angle += dt * 0.28;
    this.turntable.rotation.y += (this.angle - this.turntable.rotation.y) * 0.18;
    for (const wheel of this.wheels) wheel.rotation.x += dt * 1.6;
    this.renderer.render(this.scene, this.camera);
  };

  private disposeGroup(group: THREE.Object3D): void {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          node.geometry.dispose();
          const material = node.material;
          if (Array.isArray(material)) material.forEach((m) => m.dispose());
          else material.dispose();
        }
      });
    }
  }

  dispose(): void {
    this.stop();
    this.disposeGroup(this.carGroup);
    window.removeEventListener('resize', this.resize);
    this.renderer.dispose();
  }
}
