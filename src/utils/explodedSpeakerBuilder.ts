import * as THREE from 'three';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { ThreeDVisualizerSettings, VisualizerConfig } from '../types';

export interface ExplodedSpeakerLayerRef {
  group: THREE.Group;
  baseZ: number;
  explodeOffset: number;
  pumpFactor: number; // How strongly this part pumps along Z on bass kicks
  spinSpeed: number;  // Optional gentle spin (e.g. wave arcs)
}

export interface ExplodedSpeakerRig {
  root: THREE.Group;
  tiltGroup: THREE.Group;
  layers: ExplodedSpeakerLayerRef[];
  // Key materials for real-time color transition & audio-reactive emissive glow
  coneMat: THREE.MeshPhysicalMaterial;
  dustCapMat: THREE.MeshPhysicalMaterial;
  gasketMat: THREE.MeshPhysicalMaterial;
  basketMat: THREE.MeshStandardMaterial;
  surroundMat: THREE.MeshPhysicalMaterial;
  surroundGlowMat: THREE.MeshStandardMaterial;
  spiderMat: THREE.MeshStandardMaterial;
  voiceCoilMat: THREE.MeshStandardMaterial;
  magnetBodyMat: THREE.MeshStandardMaterial;
  magnetGlowMat: THREE.MeshStandardMaterial;
  waveArcMaterials: THREE.MeshStandardMaterial[];
  rearRingMaterials: THREE.MeshStandardMaterial[];
  frontRingMaterials: THREE.MeshStandardMaterial[];
  shardInstancedMesh: THREE.InstancedMesh;
  shardData: { angle: number; radius: number; z: number; speed: number; scale: number; phase: number }[];
  // Animated layer refs for fine motion
  coneGroup: THREE.Group;
  dustCapGroup: THREE.Group;
  surroundGroup: THREE.Group;
  frontWaveGroup: THREE.Group;
  rearAuraGroup: THREE.Group;
  // Runtime kinematic state
  currentExplode: number;
  currentScaleX: number;
  currentScaleY: number;
  currentScaleZ: number;
  currentPump: number;
  colorPhase: number;
  beatPaletteIndex: number;
  beatCooldown: number;
  // Active blended colors (zero GC)
  curPrimary: THREE.Color;
  curSecondary: THREE.Color;
  curTertiary: THREE.Color;
  curCone: THREE.Color;
  // Cleanup
  dispose: () => void;
}

// Reusable scratch objects (zero GC inside animation loop)
const _targetPrimary = new THREE.Color();
const _targetSecondary = new THREE.Color();
const _targetTertiary = new THREE.Color();
const _targetCone = new THREE.Color();
const _tmpColor = new THREE.Color();
const _dummyObj = new THREE.Object3D();

// Curated beat-shift color palettes inspired by the reference artwork
const BEAT_PALETTES: Array<{ primary: string; secondary: string; tertiary: string; cone: string }> = [
  { primary: '#fbbf24', secondary: '#a855f7', tertiary: '#38bdf8', cone: '#d99b38' }, // Studio Gold / Violet / Cyan
  { primary: '#f43f5e', secondary: '#8b5cf6', tertiary: '#06b6d4', cone: '#f59e0b' }, // Cyber Crimson / Purple / Aqua
  { primary: '#22d3ee', secondary: '#3b82f6', tertiary: '#ec4899', cone: '#cbd5e1' }, // Electric Cyan / Royal / Pink
  { primary: '#f97316', secondary: '#ec4899', tertiary: '#fde047', cone: '#eab308' }, // Solar Amber / Magenta / Gold
  { primary: '#10b981', secondary: '#06b6d4', tertiary: '#a855f7', cone: '#34d399' }, // Emerald / Teal / Violet
  { primary: '#c084fc', secondary: '#f472b6', tertiary: '#60a5fa', cone: '#e2a84b' }, // Neon Orchid / Rose / Ice
];

// Global SVG shape cache (loaded once from /assets/speaker/*.svg via Three.js SVGLoader)
interface SpeakerSvgAssetCache {
  loaded: boolean;
  loading: boolean;
  basketShapes: THREE.Shape[];
  gasketMainShapes: THREE.Shape[];
  gasketAccentShapes: THREE.Shape[];
  spiderShapes: THREE.Shape[];
  waveArcEntries: Array<{ shapes: THREE.Shape[]; color: string }>;
  onReadyCallbacks: Array<() => void>;
}

const svgAssetCache: SpeakerSvgAssetCache = {
  loaded: false,
  loading: false,
  basketShapes: [],
  gasketMainShapes: [],
  gasketAccentShapes: [],
  spiderShapes: [],
  waveArcEntries: [],
  onReadyCallbacks: [],
};

// Cached brushed metallic canvas textures
let cachedBrushedGoldAlbedo: THREE.CanvasTexture | null = null;
let cachedBrushedBump: THREE.CanvasTexture | null = null;
let cachedBrushedSilverAlbedo: THREE.CanvasTexture | null = null;

function createBrushedMetalTextures(): {
  goldAlbedo: THREE.CanvasTexture;
  silverAlbedo: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  if (cachedBrushedGoldAlbedo && cachedBrushedSilverAlbedo && cachedBrushedBump) {
    return {
      goldAlbedo: cachedBrushedGoldAlbedo,
      silverAlbedo: cachedBrushedSilverAlbedo,
      bumpMap: cachedBrushedBump,
    };
  }

  // 1. Brushed Gold concentric / lathe grain albedo
  const goldCanvas = document.createElement('canvas');
  goldCanvas.width = 512;
  goldCanvas.height = 512;
  const gCtx = goldCanvas.getContext('2d');
  if (gCtx) {
    const grad = gCtx.createLinearGradient(0, 0, 512, 512);
    grad.addColorStop(0.0, '#ffe394');
    grad.addColorStop(0.3, '#d99b38');
    grad.addColorStop(0.65, '#8c5a18');
    grad.addColorStop(1.0, '#f7c95d');
    gCtx.fillStyle = grad;
    gCtx.fillRect(0, 0, 512, 512);

    // Fine lathe-turned horizontal brushed micro-scratches
    for (let y = 0; y < 512; y += 2) {
      const alpha = 0.04 + Math.random() * 0.11;
      gCtx.fillStyle = y % 4 === 0 ? `rgba(255,248,220,${alpha})` : `rgba(45,25,5,${alpha})`;
      gCtx.fillRect(0, y, 512, 1);
    }
  }
  const goldTex = new THREE.CanvasTexture(goldCanvas);
  goldTex.colorSpace = THREE.SRGBColorSpace;
  goldTex.wrapS = THREE.RepeatWrapping;
  goldTex.wrapT = THREE.RepeatWrapping;
  goldTex.anisotropy = 8;

  // 2. Brushed Silver / Aluminum albedo
  const silverCanvas = document.createElement('canvas');
  silverCanvas.width = 512;
  silverCanvas.height = 512;
  const sCtx = silverCanvas.getContext('2d');
  if (sCtx) {
    const grad = sCtx.createRadialGradient(256, 256, 30, 256, 256, 256);
    grad.addColorStop(0.0, '#ffffff');
    grad.addColorStop(0.5, '#e2e8f0');
    grad.addColorStop(0.85, '#cbd5e1');
    grad.addColorStop(1.0, '#94a3b8');
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 512, 512);

    // Concentric brushed grooves
    for (let r = 10; r < 256; r += 3) {
      sCtx.strokeStyle = r % 6 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.09)';
      sCtx.lineWidth = 1;
      sCtx.beginPath();
      sCtx.arc(256, 256, r, 0, Math.PI * 2);
      sCtx.stroke();
    }
  }
  const silverTex = new THREE.CanvasTexture(silverCanvas);
  silverTex.colorSpace = THREE.SRGBColorSpace;
  silverTex.wrapS = THREE.RepeatWrapping;
  silverTex.wrapT = THREE.RepeatWrapping;
  silverTex.anisotropy = 8;

  // 3. Linear Bump Map (no SRGB)
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = 256;
  bumpCanvas.height = 256;
  const bCtx = bumpCanvas.getContext('2d');
  if (bCtx) {
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 2) {
      const v = Math.floor(105 + Math.random() * 50);
      bCtx.fillStyle = `rgb(${v},${v},${v})`;
      bCtx.fillRect(0, y, 256, 1);
    }
  }
  const bumpTex = new THREE.CanvasTexture(bumpCanvas);
  bumpTex.wrapS = THREE.RepeatWrapping;
  bumpTex.wrapT = THREE.RepeatWrapping;

  cachedBrushedGoldAlbedo = goldTex;
  cachedBrushedSilverAlbedo = silverTex;
  cachedBrushedBump = bumpTex;

  return { goldAlbedo: goldTex, silverAlbedo: silverTex, bumpMap: bumpTex };
}

/**
 * Loads the 4 SVG speaker component blueprints from /assets/speaker/*.svg using Three.js SVGLoader.
 */
export function preloadSpeakerSvgAssets(onReady?: () => void): void {
  if (svgAssetCache.loaded) {
    if (onReady) onReady();
    return;
  }
  if (onReady) {
    svgAssetCache.onReadyCallbacks.push(onReady);
  }
  if (svgAssetCache.loading || typeof window === 'undefined') return;
  svgAssetCache.loading = true;

  const loader = new SVGLoader();
  const loadOne = (url: string) =>
    new Promise<ReturnType<SVGLoader['parse']>>((resolve, reject) => {
      loader.load(url, resolve, undefined, reject);
    });

  Promise.all([
    loadOne('/assets/speaker/speaker-basket.svg'),
    loadOne('/assets/speaker/speaker-gasket.svg'),
    loadOne('/assets/speaker/speaker-spider.svg'),
    loadOne('/assets/speaker/speaker-wave-arcs.svg'),
  ])
    .then(([basketData, gasketData, spiderData, waveData]) => {
      // 1. Basket shapes
      svgAssetCache.basketShapes = [];
      for (const p of basketData.paths) {
        svgAssetCache.basketShapes.push(...SVGLoader.createShapes(p));
      }

      // 2. Gasket main + accent ring shapes
      svgAssetCache.gasketMainShapes = [];
      svgAssetCache.gasketAccentShapes = [];
      gasketData.paths.forEach((p, idx) => {
        const shapes = SVGLoader.createShapes(p);
        if (idx === 0) svgAssetCache.gasketMainShapes.push(...shapes);
        else svgAssetCache.gasketAccentShapes.push(...shapes);
      });

      // 3. Spider damper shapes
      svgAssetCache.spiderShapes = [];
      for (const p of spiderData.paths) {
        svgAssetCache.spiderShapes.push(...SVGLoader.createShapes(p));
      }

      // 4. Wave arcs (keep per-path color metadata)
      svgAssetCache.waveArcEntries = [];
      for (const p of waveData.paths) {
        const shapes = SVGLoader.createShapes(p);
        const col = p.color ? `#${p.color.getHexString()}` : '#fbbf24';
        if (shapes.length > 0) {
          svgAssetCache.waveArcEntries.push({ shapes, color: col });
        }
      }

      svgAssetCache.loaded = true;
      svgAssetCache.loading = false;
      const cbs = svgAssetCache.onReadyCallbacks.splice(0);
      cbs.forEach((cb) => cb());
    })
    .catch((err) => {
      console.warn('ExplodedSpeaker: Could not load SVG files, keeping procedural fallback', err);
      svgAssetCache.loading = false;
    });
}

/**
 * Helper: Turns SVGLoader shapes (centered at SVG 100,100 in a 200x200 viewBox)
 * into a centered, beveled 3D ExtrudeGeometry scaled to speaker world units.
 */
function createExtrudedSvgGeometry(
  shapes: THREE.Shape[],
  scaleToWorld: number,
  depth: number,
  bevelSize: number = 0.08,
  bevelThickness: number = 0.08
): THREE.ExtrudeGeometry {
  const geo = new THREE.ExtrudeGeometry(shapes, {
    depth,
    bevelEnabled: bevelSize > 0,
    bevelSegments: 3,
    steps: 1,
    bevelSize,
    bevelThickness,
    curveSegments: 24,
  });
  // SVG viewBox is 200x200 centered at (100, 100); SVG Y is inverted relative to Three.js Y
  geo.translate(-100, -100, -depth / 2);
  geo.scale(scaleToWorld, -scaleToWorld, 1);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the full 10-layer Three.js + SVG Exploded Speaker Rig
 */
export function buildExplodedSpeakerRig(
  config: VisualizerConfig,
  s: ThreeDVisualizerSettings,
  onSvgUpgraded?: () => void
): ExplodedSpeakerRig {
  // Kick off async SVG loading if not cached yet
  if (!svgAssetCache.loaded) {
    preloadSpeakerSvgAssets(onSvgUpgraded);
  }

  const root = new THREE.Group();
  const tiltGroup = new THREE.Group();
  root.add(tiltGroup);

  const disposableGeometries: THREE.BufferGeometry[] = [];
  const disposableMaterials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposableGeometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMaterials.push(m);
    return m;
  };

  const { goldAlbedo, silverAlbedo, bumpMap } = createBrushedMetalTextures();
  const baseConeHex = s.speakerConeColor || '#d99b38';

  // --- Shared PBR Materials (all DoubleSide so Flip X/Y/Z works cleanly without black backfaces!) ---
  const coneMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(baseConeHex),
      map: goldAlbedo,
      bumpMap,
      bumpScale: 0.03,
      metalness: 0.92,
      roughness: 0.22,
      clearcoat: 0.75,
      clearcoatRoughness: 0.16,
      emissive: new THREE.Color(baseConeHex),
      emissiveIntensity: 0.16,
      side: THREE.DoubleSide,
    })
  );

  const dustCapMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(baseConeHex).offsetHSL(0, 0.05, 0.08),
      map: goldAlbedo,
      bumpMap,
      bumpScale: 0.02,
      metalness: 0.95,
      roughness: 0.16,
      clearcoat: 0.9,
      clearcoatRoughness: 0.1,
      emissive: new THREE.Color(baseConeHex),
      emissiveIntensity: 0.24,
      side: THREE.DoubleSide,
    })
  );

  const gasketMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#eef2f6'),
      map: silverAlbedo,
      bumpMap,
      bumpScale: 0.015,
      metalness: 0.85,
      roughness: 0.2,
      clearcoat: 0.6,
      clearcoatRoughness: 0.15,
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.06,
      side: THREE.DoubleSide,
    })
  );

  const basketMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1e293b'),
      metalness: 0.92,
      roughness: 0.26,
      emissive: new THREE.Color('#3b0764'),
      emissiveIntensity: 0.18,
      side: THREE.DoubleSide,
    })
  );

  const surroundMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#14141f'),
      metalness: 0.35,
      roughness: 0.32,
      clearcoat: 0.85,
      clearcoatRoughness: 0.2,
      emissive: new THREE.Color('#7e22ce'),
      emissiveIntensity: 0.28,
      side: THREE.DoubleSide,
    })
  );

  const surroundGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c084fc'),
      emissive: new THREE.Color('#a855f7'),
      emissiveIntensity: 1.5,
      metalness: 0.2,
      roughness: 0.2,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
    })
  );

  const spiderMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#7c3aed'),
      metalness: 0.72,
      roughness: 0.36,
      emissive: new THREE.Color('#6d28d9'),
      emissiveIntensity: 0.45,
      side: THREE.DoubleSide,
    })
  );

  const voiceCoilMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#f59e0b'),
      metalness: 0.88,
      roughness: 0.24,
      emissive: new THREE.Color('#f59e0b'),
      emissiveIntensity: 0.55,
      side: THREE.DoubleSide,
    })
  );

  const magnetBodyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0f172a'),
      metalness: 0.9,
      roughness: 0.22,
      emissive: new THREE.Color('#1e1b4b'),
      emissiveIntensity: 0.22,
      side: THREE.DoubleSide,
    })
  );

  const magnetGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#38bdf8'),
      emissive: new THREE.Color('#0ea5e9'),
      emissiveIntensity: 1.65,
      metalness: 0.2,
      roughness: 0.15,
      side: THREE.DoubleSide,
    })
  );

  const layers: ExplodedSpeakerLayerRef[] = [];
  const waveArcMaterials: THREE.MeshStandardMaterial[] = [];
  const rearRingMaterials: THREE.MeshStandardMaterial[] = [];
  const frontRingMaterials: THREE.MeshStandardMaterial[] = [];

  const registerLayer = (
    group: THREE.Group,
    baseZ: number,
    explodeOffset: number,
    pumpFactor: number,
    spinSpeed: number = 0
  ) => {
    group.position.z = baseZ;
    tiltGroup.add(group);
    layers.push({ group, baseZ, explodeOffset, pumpFactor, spinSpeed });
  };

  // Scale factor from 200x200 SVG (radius ~100) to Three.js speaker world radius (~10.5 units)
  const SVG_SCALE = 0.105;

  // =========================================================================
  // LAYER 0 (Backmost): Rear Acoustic Cyan/Violet Energy Halo Rings & Beam
  // =========================================================================
  const rearAuraGroup = new THREE.Group();
  const rearRingConfigs = [
    { r: 5.4, tube: 0.08, z: -0.6, col: '#38bdf8' },
    { r: 6.8, tube: 0.06, z: -1.4, col: '#22d3ee' },
    { r: 8.4, tube: 0.045, z: -2.2, col: '#a855f7' },
    { r: 4.2, tube: 0.09, z: 0.1, col: '#60a5fa' },
  ];
  rearRingConfigs.forEach((rc) => {
    const rMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(rc.col),
        emissive: new THREE.Color(rc.col),
        emissiveIntensity: 1.6,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      })
    );
    rearRingMaterials.push(rMat);
    const ringMesh = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(rc.r, rc.tube, 14, 72)), rMat);
    ringMesh.position.z = rc.z;
    rearAuraGroup.add(ringMesh);
  });

  // Glowing axial motor energy core beam extending behind magnet
  const beamGeo = trackGeo(new THREE.CylinderGeometry(1.1, 2.3, 5.5, 32, 1, true));
  beamGeo.rotateX(Math.PI / 2);
  const beamMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#38bdf8'),
      emissive: new THREE.Color('#0284c7'),
      emissiveIntensity: 1.2,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );
  rearRingMaterials.push(beamMat);
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.position.z = -1.8;
  rearAuraGroup.add(beamMesh);
  registerLayer(rearAuraGroup, -7.8, -4.6, -0.35, -0.25);

  // =========================================================================
  // LAYER 1: Heavy Neodymium Magnet Motor Assembly
  // =========================================================================
  const magnetGroup = new THREE.Group();
  const magBackPlate = trackGeo(new THREE.CylinderGeometry(3.7, 3.9, 0.7, 48));
  magBackPlate.rotateX(Math.PI / 2);
  const magBackMesh = new THREE.Mesh(magBackPlate, magnetBodyMat);
  magBackMesh.position.z = -1.5;
  magnetGroup.add(magBackMesh);

  const magCore = trackGeo(new THREE.CylinderGeometry(3.35, 3.35, 2.2, 48));
  magCore.rotateX(Math.PI / 2);
  const magCoreMesh = new THREE.Mesh(magCore, magnetBodyMat);
  magCoreMesh.position.z = -0.1;
  magnetGroup.add(magCoreMesh);

  // Illuminated magnet cooling gap ring (violet/cyan accent like reference)
  const magAccentRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(3.45, 0.14, 16, 64)),
    magnetGlowMat
  );
  magAccentRing.position.z = 0.2;
  magnetGroup.add(magAccentRing);

  const magFrontPlate = trackGeo(new THREE.CylinderGeometry(3.6, 3.5, 0.55, 48));
  magFrontPlate.rotateX(Math.PI / 2);
  const magFrontMesh = new THREE.Mesh(magFrontPlate, gasketMat);
  magFrontMesh.position.z = 1.2;
  magnetGroup.add(magFrontMesh);

  // Center pole piece rod
  const poleRod = trackGeo(new THREE.CylinderGeometry(1.45, 1.45, 2.8, 32));
  poleRod.rotateX(Math.PI / 2);
  const poleMesh = new THREE.Mesh(poleRod, magnetBodyMat);
  poleMesh.position.z = 1.6;
  magnetGroup.add(poleMesh);

  registerLayer(magnetGroup, -5.2, -3.4, -0.15, 0);

  // =========================================================================
  // LAYER 2: Glowing Copper Voice Coil Cylinder
  // =========================================================================
  const voiceCoilGroup = new THREE.Group();
  const coilGeo = trackGeo(new THREE.CylinderGeometry(2.15, 2.15, 2.1, 48, 1, true));
  coilGeo.rotateX(Math.PI / 2);
  const coilMesh = new THREE.Mesh(coilGeo, voiceCoilMat);
  voiceCoilGroup.add(coilMesh);

  // Fine glowing copper coil winding rings
  for (let i = -3; i <= 3; i++) {
    const wireRing = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(2.2, 0.045, 8, 48)),
      voiceCoilMat
    );
    wireRing.position.z = i * 0.24;
    voiceCoilGroup.add(wireRing);
  }
  registerLayer(voiceCoilGroup, -3.1, -2.0, 0.85, 0);

  // =========================================================================
  // LAYER 3: SVG-Extruded Acoustic Spider Damper Ring
  // =========================================================================
  const spiderGroup = new THREE.Group();
  if (svgAssetCache.loaded && svgAssetCache.spiderShapes.length > 0) {
    const spiderGeo = trackGeo(
      createExtrudedSvgGeometry(svgAssetCache.spiderShapes, SVG_SCALE, 0.28, 0.05, 0.05)
    );
    spiderGroup.add(new THREE.Mesh(spiderGeo, spiderMat));
  } else {
    // Immediate procedural fallback until SVG finishes loading (~5ms)
    const fallbackSpider = trackGeo(new THREE.RingGeometry(2.3, 5.8, 48));
    spiderGroup.add(new THREE.Mesh(fallbackSpider, spiderMat));
  }
  const spiderRim = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(5.85, 0.07, 12, 64)),
    surroundGlowMat
  );
  spiderGroup.add(spiderRim);
  registerLayer(spiderGroup, -1.8, -1.1, 0.55, 0);

  // =========================================================================
  // LAYER 4: SVG-Extruded Scalloped Die-Cast Speaker Basket Chassis
  // =========================================================================
  const basketGroup = new THREE.Group();
  if (svgAssetCache.loaded && svgAssetCache.basketShapes.length > 0) {
    const basketGeo = trackGeo(
      createExtrudedSvgGeometry(svgAssetCache.basketShapes, SVG_SCALE, 0.65, 0.14, 0.12)
    );
    basketGroup.add(new THREE.Mesh(basketGeo, basketMat));
  } else {
    const fallbackBasket = trackGeo(new THREE.TorusGeometry(9.2, 0.55, 16, 64));
    basketGroup.add(new THREE.Mesh(fallbackBasket, basketMat));
  }
  // Angled conical inner housing ribs linking basket flange back toward spider
  const basketSkirtPoints = [
    new THREE.Vector2(3.6, -1.7),
    new THREE.Vector2(6.6, -0.8),
    new THREE.Vector2(8.8, 0.25),
    new THREE.Vector2(9.2, 0.25),
  ];
  const basketSkirtGeo = trackGeo(new THREE.LatheGeometry(basketSkirtPoints, 48));
  basketSkirtGeo.rotateX(Math.PI / 2);
  basketGroup.add(new THREE.Mesh(basketSkirtGeo, basketMat));

  // Crisp metallic chrome bevel highlight ring on outer scalloped basket
  const basketChromeLip = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(9.65, 0.11, 16, 80)),
    gasketMat
  );
  basketChromeLip.position.z = 0.36;
  basketGroup.add(basketChromeLip);

  registerLayer(basketGroup, -0.5, -0.2, 0.08, 0);

  // =========================================================================
  // LAYER 5: Half-Roll Rubber Surround & Glowing Violet/Magenta Rim Channel
  // =========================================================================
  const surroundGroup = new THREE.Group();
  const surroundRoll = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(6.85, 0.62, 24, 72)),
    surroundMat
  );
  surroundGroup.add(surroundRoll);

  // Luminous neon inner & outer surround accent rings (matches vivid purple rim glow in reference!)
  const surroundInnerGlow = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(6.25, 0.085, 14, 72)),
    surroundGlowMat
  );
  surroundInnerGlow.position.z = 0.42;
  surroundGroup.add(surroundInnerGlow);

  const surroundOuterGlow = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(7.45, 0.09, 14, 72)),
    surroundGlowMat
  );
  surroundOuterGlow.position.z = 0.28;
  surroundGroup.add(surroundOuterGlow);

  registerLayer(surroundGroup, 0.85, 0.55, 0.72, 0);

  // =========================================================================
  // LAYER 6: Brushed Gold Metallic Parabolic Woofer Cone (LatheGeometry)
  // =========================================================================
  const coneGroup = new THREE.Group();
  const coneProfile: THREE.Vector2[] = [];
  const coneSteps = 18;
  for (let i = 0; i <= coneSteps; i++) {
    const t = i / coneSteps; // 0 = inner throat (r=2.1), 1 = outer lip (r=6.15)
    const r = 2.05 + t * 4.1;
    // Deep parabolic acoustic horn profile
    const y = -2.45 + Math.pow(t, 1.38) * 2.85;
    coneProfile.push(new THREE.Vector2(r, y));
  }
  const coneGeo = trackGeo(new THREE.LatheGeometry(coneProfile, 72));
  coneGeo.rotateX(Math.PI / 2);
  coneGeo.computeVertexNormals();
  const coneMesh = new THREE.Mesh(coneGeo, coneMat);
  coneGroup.add(coneMesh);

  // Subtle gold inner rim lip on the cone edge
  const coneLip = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(6.12, 0.09, 14, 72)),
    dustCapMat
  );
  coneLip.position.z = 0.4;
  coneGroup.add(coneLip);

  registerLayer(coneGroup, 1.35, 1.15, 1.45, 0);

  // =========================================================================
  // LAYER 7: Brushed Gold Center Dust Cap (Dome Phase Plug)
  // =========================================================================
  const dustCapGroup = new THREE.Group();
  const capGeo = trackGeo(
    new THREE.SphereGeometry(2.15, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.44)
  );
  capGeo.rotateX(Math.PI / 2);
  capGeo.scale(1, 1, 0.65);
  const capMesh = new THREE.Mesh(capGeo, dustCapMat);
  capMesh.position.z = -1.65;
  dustCapGroup.add(capMesh);

  // Precision dark metallic collar seam around dust cap
  const capCollar = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(2.08, 0.075, 12, 48)),
    basketMat
  );
  capCollar.position.z = -1.35;
  dustCapGroup.add(capCollar);

  registerLayer(dustCapGroup, 1.55, 1.85, 1.85, 0);

  // =========================================================================
  // LAYER 8: SVG-Extruded Brushed Silver/White Front Gasket Ring (8 Screw Holes)
  // =========================================================================
  const gasketGroup = new THREE.Group();
  if (svgAssetCache.loaded && svgAssetCache.gasketMainShapes.length > 0) {
    const gasketMainGeo = trackGeo(
      createExtrudedSvgGeometry(svgAssetCache.gasketMainShapes, SVG_SCALE, 0.46, 0.09, 0.08)
    );
    gasketGroup.add(new THREE.Mesh(gasketMainGeo, gasketMat));

    if (svgAssetCache.gasketAccentShapes.length > 0) {
      const gasketAccentGeo = trackGeo(
        createExtrudedSvgGeometry(svgAssetCache.gasketAccentShapes, SVG_SCALE, 0.56, 0.05, 0.05)
      );
      gasketGroup.add(new THREE.Mesh(gasketAccentGeo, gasketMat));
    }
  } else {
    const fallbackGasket = trackGeo(new THREE.TorusGeometry(7.2, 0.65, 16, 64));
    gasketGroup.add(new THREE.Mesh(fallbackGasket, gasketMat));
  }
  registerLayer(gasketGroup, 1.85, 2.3, 0.35, 0);

  // =========================================================================
  // LAYER 9 (Frontmost): SVG-Extruded Segmented Neon Wave Arcs + Halo Rings
  // =========================================================================
  const frontWaveGroup = new THREE.Group();

  if (svgAssetCache.loaded && svgAssetCache.waveArcEntries.length > 0) {
    svgAssetCache.waveArcEntries.forEach((entry, idx) => {
      const arcMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(entry.color),
          emissive: new THREE.Color(entry.color),
          emissiveIntensity: 1.8,
          metalness: 0.15,
          roughness: 0.2,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
        })
      );
      waveArcMaterials.push(arcMat);
      const arcGeo = trackGeo(
        createExtrudedSvgGeometry(entry.shapes, SVG_SCALE * 1.06, 0.12, 0.02, 0.02)
      );
      const arcMesh = new THREE.Mesh(arcGeo, arcMat);
      // Slight Z stagger per arc group for true 3D orbital depth!
      arcMesh.position.z = ((idx % 3) - 1) * 0.55;
      arcMesh.userData.arcIndex = idx;
      frontWaveGroup.add(arcMesh);
    });
  }

  // Razor-thin floating luminous concentric sonic rings (golden amber, magenta, cyan)
  const frontRingSpecs = [
    { r: 9.8, tube: 0.075, z: -0.35, col: '#fbbf24' },
    { r: 10.65, tube: 0.055, z: 0.25, col: '#ec4899' },
    { r: 11.45, tube: 0.045, z: 0.85, col: '#38bdf8' },
    { r: 8.9, tube: 0.06, z: 1.25, col: '#fde047' },
  ];
  frontRingSpecs.forEach((fs) => {
    const fMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(fs.col),
        emissive: new THREE.Color(fs.col),
        emissiveIntensity: 1.85,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
      })
    );
    frontRingMaterials.push(fMat);
    const fMesh = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(fs.r, fs.tube, 14, 96)), fMat);
    fMesh.position.z = fs.z;
    frontWaveGroup.add(fMesh);
  });

  // Orbiting Metallic/Energy Acoustic Shards (InstancedMesh - matches floating shards in reference!)
  const SHARD_COUNT = 36;
  const shardGeo = trackGeo(new THREE.BoxGeometry(0.45, 0.16, 0.08));
  const shardMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#fde68a'),
      emissive: new THREE.Color('#fbbf24'),
      emissiveIntensity: 1.2,
      metalness: 0.8,
      roughness: 0.2,
      side: THREE.DoubleSide,
    })
  );
  frontRingMaterials.push(shardMat);
  const shardInstancedMesh = new THREE.InstancedMesh(shardGeo, shardMat, SHARD_COUNT);
  shardInstancedMesh.frustumCulled = false;

  const shardData: ExplodedSpeakerRig['shardData'] = [];
  for (let i = 0; i < SHARD_COUNT; i++) {
    const angle = (i / SHARD_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
    const radius = 10.2 + Math.random() * 5.2;
    const z = (Math.random() - 0.5) * 9.5;
    const speed = (0.25 + Math.random() * 0.55) * (i % 2 === 0 ? 1 : -1);
    const scale = 0.55 + Math.random() * 1.15;
    const phase = Math.random() * Math.PI * 2;
    shardData.push({ angle, radius, z, speed, scale, phase });

    _dummyObj.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius, z);
    _dummyObj.rotation.set(phase, angle, phase * 0.5);
    _dummyObj.scale.setScalar(scale);
    _dummyObj.updateMatrix();
    shardInstancedMesh.setMatrixAt(i, _dummyObj.matrix);
  }
  shardInstancedMesh.instanceMatrix.needsUpdate = true;
  frontWaveGroup.add(shardInstancedMesh);

  registerLayer(frontWaveGroup, 2.75, 3.35, 1.05, 0.18);

  const initialExplode = s.speakerExplodeDistance !== undefined ? s.speakerExplodeDistance : 1.15;
  const initScale = s.speakerScale !== undefined ? s.speakerScale : 1.0;

  return {
    root,
    tiltGroup,
    layers,
    coneMat,
    dustCapMat,
    gasketMat,
    basketMat,
    surroundMat,
    surroundGlowMat,
    spiderMat,
    voiceCoilMat,
    magnetBodyMat,
    magnetGlowMat,
    waveArcMaterials,
    rearRingMaterials,
    frontRingMaterials,
    shardInstancedMesh,
    shardData,
    coneGroup,
    dustCapGroup,
    surroundGroup,
    frontWaveGroup,
    rearAuraGroup,
    currentExplode: initialExplode,
    currentScaleX: s.speakerFlipX ? -initScale : initScale,
    currentScaleY: s.speakerFlipY ? -initScale : initScale,
    currentScaleZ: s.speakerFlipZ ? -initScale : initScale,
    currentPump: 0,
    colorPhase: 0,
    beatPaletteIndex: 0,
    beatCooldown: 0,
    curPrimary: new THREE.Color('#fbbf24'),
    curSecondary: new THREE.Color('#a855f7'),
    curTertiary: new THREE.Color('#38bdf8'),
    curCone: new THREE.Color(baseConeHex),
    dispose: () => {
      disposableGeometries.forEach((g) => g.dispose());
      disposableMaterials.forEach((m) => m.dispose());
    },
  };
}

/**
 * Per-frame kinematic, audio-reactive vibration, exploded separation, flip, scale, and color-transition updater.
 */
export function updateExplodedSpeakerRig(
  rig: ExplodedSpeakerRig,
  dt: number,
  currentTime: number,
  config: VisualizerConfig,
  s: ThreeDVisualizerSettings,
  freqData: Uint8Array,
  bassIntensity: number,
  trebleIntensity: number,
  beatIntensity: number,
  amp: number,
  isFlowingLight: boolean,
  flowingLightPhase: number,
  flowIntensity: number
): void {
  const safeDt = Math.min(0.05, Math.max(0.001, dt));

  // 1. Tilt preset framing (gives the iconic 3/4 diagonal look from the reference image by default!)
  const tiltPreset = s.speakerTiltPreset || 'diagonal-hero';
  let targetTiltX = -0.28;
  let targetTiltY = 0.62;
  let targetTiltZ = -0.22;
  if (tiltPreset === 'front-face') {
    targetTiltX = 0;
    targetTiltY = 0;
    targetTiltZ = 0;
  } else if (tiltPreset === 'side-left') {
    targetTiltX = -0.15;
    targetTiltY = -0.78;
    targetTiltZ = 0.14;
  } else if (tiltPreset === 'side-right') {
    targetTiltX = -0.15;
    targetTiltY = 0.78;
    targetTiltZ = -0.14;
  }

  rig.tiltGroup.rotation.x = THREE.MathUtils.damp(rig.tiltGroup.rotation.x, targetTiltX, 6, safeDt);
  rig.tiltGroup.rotation.y = THREE.MathUtils.damp(rig.tiltGroup.rotation.y, targetTiltY, 6, safeDt);
  rig.tiltGroup.rotation.z = THREE.MathUtils.damp(rig.tiltGroup.rotation.z, targetTiltZ, 6, safeDt);

  // 2. Scale & Flip Object (Smoothly damped 3D flip across X, Y, Z)
  const targetScale = s.speakerScale !== undefined ? s.speakerScale : 1.0;
  const targetScaleX = (s.speakerFlipX ? -1 : 1) * targetScale;
  const targetScaleY = (s.speakerFlipY ? -1 : 1) * targetScale;
  const targetScaleZ = (s.speakerFlipZ ? -1 : 1) * targetScale;

  rig.currentScaleX = THREE.MathUtils.damp(rig.currentScaleX, targetScaleX, 10, safeDt);
  rig.currentScaleY = THREE.MathUtils.damp(rig.currentScaleY, targetScaleY, 10, safeDt);
  rig.currentScaleZ = THREE.MathUtils.damp(rig.currentScaleZ, targetScaleZ, 10, safeDt);

  // Avoid singular zero determinant during flip cross-over
  const safeScale = (v: number) => (Math.abs(v) < 0.02 ? (v >= 0 ? 0.02 : -0.02) : v);
  rig.root.scale.set(
    safeScale(rig.currentScaleX),
    safeScale(rig.currentScaleY),
    safeScale(rig.currentScaleZ)
  );

  // 3. Audio Sub-Bass & Mid-Treble Energy Extraction
  const dataLen = freqData.length || 128;
  let subBassSum = 0;
  const subBins = Math.min(10, dataLen);
  for (let i = 0; i < subBins; i++) {
    subBassSum += freqData[i] || 0;
  }
  const subBass = subBins > 0 ? subBassSum / (subBins * 255) : 0;

  let midSum = 0;
  const midStart = Math.min(12, dataLen - 1);
  const midEnd = Math.min(48, dataLen);
  for (let i = midStart; i < midEnd; i++) {
    midSum += freqData[i] || 0;
  }
  const midEnergy = midEnd > midStart ? midSum / ((midEnd - midStart) * 255) : 0;

  const vibGain = s.speakerVibration !== undefined ? s.speakerVibration : 1.35;
  // Subtle alive idle pulse when audio is silent, strong crisp woofer punch when music plays
  const idleBreath = Math.sin(currentTime * 2.4) * 0.06;
  const rawPump = (subBass * 0.65 + bassIntensity * 0.55 + beatIntensity * 0.45) * vibGain * Math.min(2.2, amp);
  const targetPump = rawPump + idleBreath;
  // Fast attack on bass kicks, smooth mechanical suspension rebound
  const dampRate = targetPump > rig.currentPump ? 26 : 12;
  rig.currentPump = THREE.MathUtils.damp(rig.currentPump, targetPump, dampRate, safeDt);

  // High-frequency acoustic micro-vibration tremor on loud hits
  const tremor =
    (trebleIntensity * 0.14 + beatIntensity * 0.1) *
    vibGain *
    Math.sin(currentTime * 55);

  // 4. Exploded Separation Distance (smooth damping + optional bass-beat expansion)
  const baseExplode = s.speakerExplodeDistance !== undefined ? s.speakerExplodeDistance : 1.15;
  const explodeBeatReact = s.speakerExplodeBeatReact !== false;
  const dynamicExplodeTarget =
    baseExplode + (explodeBeatReact ? rig.currentPump * 0.38 : 0);
  rig.currentExplode = THREE.MathUtils.damp(rig.currentExplode, dynamicExplodeTarget, 10, safeDt);

  // Position every coaxial layer along Z + apply audio pumping
  const showWaveRings = s.speakerShowWaveRings !== false;
  rig.frontWaveGroup.visible = showWaveRings;
  rig.rearAuraGroup.visible = showWaveRings;

  for (let i = 0; i < rig.layers.length; i++) {
    const layer = rig.layers[i];
    const explodedZ = layer.baseZ + layer.explodeOffset * rig.currentExplode;
    const pumpZ = rig.currentPump * 1.65 * layer.pumpFactor + tremor * Math.abs(layer.pumpFactor) * 0.35;
    layer.group.position.z = explodedZ + pumpZ;

    if (layer.spinSpeed !== 0) {
      layer.group.rotation.z += safeDt * layer.spinSpeed * (1 + midEnergy * 1.8 + beatIntensity * 1.2);
    }
  }

  // Radial elastic membrane flex on the woofer cone, dust cap, surround, and wave rings!
  const coneRadialPulse = 1.0 + rig.currentPump * 0.055;
  rig.coneGroup.scale.set(coneRadialPulse, coneRadialPulse, 1.0 + rig.currentPump * 0.09);
  rig.dustCapGroup.scale.setScalar(1.0 + rig.currentPump * 0.085);
  rig.surroundGroup.scale.set(1.0 + rig.currentPump * 0.04, 1.0 + rig.currentPump * 0.04, 1.0 + rig.currentPump * 0.18);

  if (showWaveRings) {
    // Animate individual SVG wave arcs & front concentric rings by frequency band
    const waveChildren = rig.frontWaveGroup.children;
    for (let i = 0; i < waveChildren.length; i++) {
      const child = waveChildren[i];
      if (child === rig.shardInstancedMesh) continue;
      const binIdx = Math.min(dataLen - 1, Math.floor((i / Math.max(1, waveChildren.length)) * (dataLen * 0.7)));
      const binVal = (freqData[binIdx] || 0) / 255;
      const ringScale = 1.0 + (binVal * 0.14 + rig.currentPump * 0.06) * Math.min(1.6, vibGain);
      child.scale.set(ringScale, ringScale, 1.0);
      // Counter-rotate alternating arcs for rich kinetic energy trails
      const dir = i % 2 === 0 ? 1 : -1;
      child.rotation.z += safeDt * dir * (0.28 + binVal * 0.95);
    }

    // Animate rear cyan rings pulsing with sub-bass
    for (let i = 0; i < rig.rearAuraGroup.children.length; i++) {
      const rc = rig.rearAuraGroup.children[i];
      const rearPulse = 1.0 + rig.currentPump * (0.08 + i * 0.03);
      rc.scale.set(rearPulse, rearPulse, 1.0);
    }

    // Animate orbiting acoustic shards
    for (let i = 0; i < rig.shardData.length; i++) {
      const sd = rig.shardData[i];
      sd.angle += safeDt * sd.speed * (1 + rig.currentPump * 1.4);
      const rBoost = sd.radius + rig.currentPump * 1.6 + Math.sin(currentTime * 3 + sd.phase) * 0.35;
      const zSpread = sd.z * (0.7 + rig.currentExplode * 0.45);
      _dummyObj.position.set(Math.cos(sd.angle) * rBoost, Math.sin(sd.angle) * rBoost, zSpread);
      _dummyObj.rotation.set(
        sd.phase + currentTime * 0.7,
        sd.angle + Math.PI / 2,
        sd.phase * 0.5 + rig.currentPump * 0.8
      );
      const sc = sd.scale * (1 + beatIntensity * 0.45);
      _dummyObj.scale.set(sc * 1.3, sc * 0.8, sc);
      _dummyObj.updateMatrix();
      rig.shardInstancedMesh.setMatrixAt(i, _dummyObj.matrix);
    }
    rig.shardInstancedMesh.instanceMatrix.needsUpdate = true;
  }

  // 5. Color Transition Effects (Hiệu ứng chuyển đổi màu sắc)
  const colorMode = s.speakerColorMode || 'studio-gold';
  const colorSpeed = s.speakerColorSpeed !== undefined ? s.speakerColorSpeed : 1.0;
  const userConeHex = s.speakerConeColor || '#d99b38';

  rig.colorPhase += safeDt * colorSpeed * 0.22;
  if (rig.beatCooldown > 0) rig.beatCooldown -= safeDt;

  if (colorMode === 'studio-gold') {
    _targetPrimary.set('#fbbf24');
    _targetSecondary.set('#a855f7');
    _targetTertiary.set('#38bdf8');
    _targetCone.set(userConeHex);
  } else if (colorMode === 'theme-sync') {
    _targetPrimary.set(config.primaryColor || '#ec4899');
    _targetSecondary.set(config.secondaryColor || '#8b5cf6');
    _targetTertiary.set(config.tertiaryColor || '#38bdf8');
    _targetCone.set(config.primaryColor || userConeHex).lerp(_tmpColor.set(userConeHex), 0.35);
  } else if (colorMode === 'auto-cycle') {
    const h1 = rig.colorPhase % 1;
    const h2 = (rig.colorPhase + 0.33) % 1;
    const h3 = (rig.colorPhase + 0.66) % 1;
    _targetPrimary.setHSL(h1, 0.95, 0.58);
    _targetSecondary.setHSL(h2, 0.92, 0.56);
    _targetTertiary.setHSL(h3, 0.95, 0.6);
    _targetCone.setHSL((h1 + 0.08) % 1, 0.78, 0.52);
  } else if (colorMode === 'beat-shift') {
    if ((beatIntensity > 0.52 || subBass > 0.76) && rig.beatCooldown <= 0) {
      rig.beatPaletteIndex = (rig.beatPaletteIndex + 1) % BEAT_PALETTES.length;
      rig.beatCooldown = Math.max(0.18, 0.48 / Math.max(0.3, colorSpeed));
    }
    const pal = BEAT_PALETTES[rig.beatPaletteIndex];
    _targetPrimary.set(pal.primary);
    _targetSecondary.set(pal.secondary);
    _targetTertiary.set(pal.tertiary);
    _targetCone.set(pal.cone);
  } else {
    // 'cyber-rainbow' — vibrant continuous multi-layer spectrum
    const hBase = (rig.colorPhase * 1.35) % 1;
    _targetPrimary.setHSL(hBase, 1.0, 0.58);
    _targetSecondary.setHSL((hBase + 0.25) % 1, 1.0, 0.58);
    _targetTertiary.setHSL((hBase + 0.58) % 1, 1.0, 0.6);
    _targetCone.setHSL((hBase + 0.12) % 1, 0.85, 0.55);
  }

  // Smooth exponential color interpolation
  const colorLerpFactor = 1 - Math.exp(-safeDt * (4.5 + colorSpeed * 3.5));
  rig.curPrimary.lerp(_targetPrimary, colorLerpFactor);
  rig.curSecondary.lerp(_targetSecondary, colorLerpFactor);
  rig.curTertiary.lerp(_targetTertiary, colorLerpFactor);
  rig.curCone.lerp(_targetCone, colorLerpFactor);

  // Flowing light wave modulation
  const flowBoost = isFlowingLight
    ? (0.5 + 0.5 * Math.sin(flowingLightPhase * 1.2)) * flowIntensity * 0.45
    : 0;
  const audioGlow = 1.0 + rig.currentPump * 0.95 + beatIntensity * 0.75 + flowBoost;

  // Apply colors to metallic speaker body & luminous neon elements
  rig.coneMat.color.copy(rig.curCone);
  rig.coneMat.emissive.copy(rig.curCone);
  rig.coneMat.emissiveIntensity = 0.14 + rig.currentPump * 0.35 + flowBoost * 0.25;

  rig.dustCapMat.color.copy(rig.curCone).offsetHSL(0, 0.04, 0.07);
  rig.dustCapMat.emissive.copy(rig.curPrimary);
  rig.dustCapMat.emissiveIntensity = 0.22 + beatIntensity * 0.55 + flowBoost * 0.3;

  rig.surroundMat.emissive.copy(rig.curSecondary);
  rig.surroundMat.emissiveIntensity = 0.24 + rig.currentPump * 0.48;

  rig.surroundGlowMat.color.copy(rig.curSecondary);
  rig.surroundGlowMat.emissive.copy(rig.curSecondary);
  rig.surroundGlowMat.emissiveIntensity = 1.15 * audioGlow;

  rig.spiderMat.color.copy(rig.curSecondary);
  rig.spiderMat.emissive.copy(rig.curSecondary);
  rig.spiderMat.emissiveIntensity = 0.38 + midEnergy * 0.85;

  rig.voiceCoilMat.color.copy(rig.curPrimary);
  rig.voiceCoilMat.emissive.copy(rig.curPrimary);
  rig.voiceCoilMat.emissiveIntensity = 0.48 + rig.currentPump * 1.1;

  rig.basketMat.emissive.copy(rig.curSecondary);
  rig.basketMat.emissiveIntensity = 0.14 + beatIntensity * 0.32;

  rig.magnetGlowMat.color.copy(rig.curTertiary);
  rig.magnetGlowMat.emissive.copy(rig.curTertiary);
  rig.magnetGlowMat.emissiveIntensity = 1.25 * audioGlow;

  // SVG Wave Arcs colors (staggered across primary/secondary/tertiary or layered rainbow)
  for (let i = 0; i < rig.waveArcMaterials.length; i++) {
    const mat = rig.waveArcMaterials[i];
    if (colorMode === 'cyber-rainbow') {
      const h = (rig.colorPhase * 1.5 + i * 0.13) % 1;
      mat.color.setHSL(h, 1.0, 0.6);
      mat.emissive.setHSL(h, 1.0, 0.58);
    } else {
      const slot = i % 3;
      const c = slot === 0 ? rig.curPrimary : slot === 1 ? rig.curSecondary : rig.curTertiary;
      mat.color.copy(c);
      mat.emissive.copy(c);
    }
    const wavePulse = isFlowingLight
      ? 0.6 + 0.4 * Math.sin(flowingLightPhase * 1.4 - i * 0.8)
      : 1.0;
    mat.emissiveIntensity = (1.35 + rig.currentPump * 1.15) * wavePulse;
  }

  // Front concentric rings & shards
  for (let i = 0; i < rig.frontRingMaterials.length; i++) {
    const mat = rig.frontRingMaterials[i];
    if (colorMode === 'cyber-rainbow') {
      const h = (rig.colorPhase * 1.5 + 0.4 + i * 0.18) % 1;
      mat.color.setHSL(h, 1.0, 0.62);
      mat.emissive.setHSL(h, 1.0, 0.58);
    } else {
      const slot = i % 3;
      const c = slot === 0 ? rig.curPrimary : slot === 1 ? rig.curSecondary : rig.curTertiary;
      mat.color.copy(c);
      mat.emissive.copy(c);
    }
    mat.emissiveIntensity = 1.3 * audioGlow;
  }

  // Rear cyan/tertiary acoustic aura rings
  for (let i = 0; i < rig.rearRingMaterials.length; i++) {
    const mat = rig.rearRingMaterials[i];
    if (colorMode === 'cyber-rainbow') {
      const h = (rig.colorPhase * 1.5 + 0.7 + i * 0.15) % 1;
      mat.color.setHSL(h, 1.0, 0.6);
      mat.emissive.setHSL(h, 1.0, 0.58);
    } else {
      const c = i % 2 === 0 ? rig.curTertiary : rig.curSecondary;
      mat.color.copy(c);
      mat.emissive.copy(c);
    }
    mat.emissiveIntensity = 1.2 * audioGlow;
  }
}
