import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { SynopticFlow } from "./SynopticFlow";
import { Actuators, OtPacket, PlantState } from "./types";

export type UnitId = "PREHEATER-C2-C4" | "CALCINER-01" | "KILN-01" | "COOLER-ORC-01";
type PresetId = "full" | "preheater" | "calciner" | "kiln" | "cooler";

export interface UnitVisualStatus {
  level: "alert" | "warn" | "ok";
  badge: string;
  deltaText?: string;
}

export interface SetpointLimitSpec {
  hard_min: number;
  hard_max: number;
  eng_unit: string;
  ot_tag?: string;
}

export interface Kiln3DSceneProps {
  state: PlantState;
  proposed: Actuators;
  otPackets: OtPacket[];
  interlockBlocked: boolean;
  onSelectUnit?: (unitId: string) => void;
  selectedUnit?: string | null;
  energyExcessGjT?: number;
  projectedThermalGjT?: number;
  unitStatuses?: Partial<Record<UnitId, UnitVisualStatus>>;
  onSliderChange?: (key: keyof Actuators, value: number) => void;
  onResetToAi?: () => void;
  onResetToCurrent?: () => void;
  viewMode?: "3d" | "2d";
  onToggleViewMode?: () => void;
  guardrailOk?: boolean;
  setpointLimits?: Partial<Record<keyof Actuators, SetpointLimitSpec>>;
  fullViewport?: boolean;
  hideBuiltInDock?: boolean;
  topHud?: React.ReactNode;
  bottomHud?: React.ReactNode;
  overlayDrawer?: React.ReactNode;
  extraToolbarControls?: React.ReactNode;
}

interface CameraView {
  position: [number, number, number];
  target: [number, number, number];
}

interface PresetConfig extends CameraView {
  id: PresetId;
  label: string;
}

const CAMERA_PRESETS: PresetConfig[] = [
  {
    id: "full",
    label: "Full",
    position: [1.2, 11.6, 26.8],
    target: [0.4, 2.8, 0.2],
  },
  {
    id: "preheater",
    label: "Preheater",
    position: [-15.2, 9.4, 14.4],
    target: [-10.4, 5.4, -0.3],
  },
  {
    id: "calciner",
    label: "Calciner",
    position: [-7.6, 6.4, 12.6],
    target: [-6.0, 3.3, 1.1],
  },
  {
    id: "kiln",
    label: "Kiln",
    position: [2.2, 5.8, 13.4],
    target: [1.4, 2.3, 0.1],
  },
  {
    id: "cooler",
    label: "Cooler",
    position: [15.4, 7.8, 14.2],
    target: [10.6, 2.5, 0.8],
  },
];

const UNIT_CAMERA_VIEWS: Record<UnitId, { preset: PresetId | null; view: CameraView }> = {
  "PREHEATER-C2-C4": {
    preset: "preheater",
    view: { position: [-15.2, 9.4, 14.4], target: [-10.4, 5.4, -0.3] },
  },
  "CALCINER-01": {
    preset: "calciner",
    view: { position: [-7.6, 6.4, 12.6], target: [-6.0, 3.3, 1.1] },
  },
  "KILN-01": {
    preset: "kiln",
    view: { position: [2.2, 5.8, 13.4], target: [1.4, 2.3, 0.1] },
  },
  "COOLER-ORC-01": {
    preset: "cooler",
    view: { position: [15.4, 7.8, 14.2], target: [10.6, 2.5, 0.8] },
  },
};

const UNIT_ANCHORS: Record<UnitId, THREE.Vector3> = {
  "PREHEATER-C2-C4": new THREE.Vector3(-10.4, 11.4, 0.0),
  "CALCINER-01": new THREE.Vector3(-6.0, 6.6, 2.2),
  "KILN-01": new THREE.Vector3(1.5, 4.9, 0.0),
  "COOLER-ORC-01": new THREE.Vector3(10.8, 5.1, 0.8),
};

const UNIT_IDS: UnitId[] = ["PREHEATER-C2-C4", "CALCINER-01", "KILN-01", "COOLER-ORC-01"];

const KILN_SLOPE_RAD = (-3.5 * Math.PI) / 180;
const KILN_PIVOT_X = 1.0;
const KILN_PIVOT_Y = 2.48;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function norm(v: number, min: number, max: number): number {
  if (max <= min) return 0;
  return clamp((v - min) / (max - min), 0, 1);
}

function setHeatEmissive(
  mat: THREE.MeshStandardMaterial,
  tempC: number,
  minC: number,
  maxC: number,
  baseIntensity = 0.25,
  peakIntensity = 1.45,
): void {
  const t = norm(tempC, minC, maxC);
  // Smooth thermal ramp: dark ember (#451a03) -> orange (#ea580c) -> incandescent amber (#fbbf24)
  const r = THREE.MathUtils.lerp(0.32, 1.0, t);
  const g = THREE.MathUtils.lerp(0.08, 0.68, t * t);
  const b = THREE.MathUtils.lerp(0.02, 0.14, Math.pow(t, 3));
  mat.emissive.setRGB(r, g, b);
  mat.emissiveIntensity = THREE.MathUtils.lerp(baseIntensity, peakIntensity, t);
}

function tagSelectable(root: THREE.Object3D, unitId: UnitId): void {
  root.userData.unitId = unitId;
  root.traverse((child) => {
    child.userData.unitId = unitId;
  });
}

function makeBeamBetween(
  a: THREE.Vector3,
  b: THREE.Vector3,
  thickness: number,
  material: THREE.Material,
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geom = new THREE.BoxGeometry(thickness, len, thickness);
  const mesh = new THREE.Mesh(geom, material);
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  if (len > 1e-5) {
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function createGlowSpriteTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, "rgba(255, 255, 255, 1)");
  grad.addColorStop(0.35, "rgba(255, 255, 255, 0.8)");
  grad.addColorStop(0.75, "rgba(255, 255, 255, 0.2)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

interface SharedPalette {
  darkSteel: THREE.MeshStandardMaterial;
  frameSteel: THREE.MeshStandardMaterial;
  concrete: THREE.MeshStandardMaterial;
  ductSteel: THREE.MeshStandardMaterial;
  copper: THREE.MeshStandardMaterial;
  cyanAccent: THREE.MeshStandardMaterial;
  glowSprite: THREE.CanvasTexture | null;
}

interface PreheaterRig {
  group: THREE.Group;
  padMat: THREE.MeshStandardMaterial;
  c2aMat: THREE.MeshStandardMaterial;
  c4aMat: THREE.MeshStandardMaterial;
  c4bMat: THREE.MeshStandardMaterial;
  hoistSlats: THREE.Mesh[];
  hoistMotorMat: THREE.MeshStandardMaterial;
  mealPosAttr: THREE.BufferAttribute;
  mealMat: THREE.PointsMaterial;
  mealPhases: Float32Array;
  towerLight: THREE.PointLight;
}

interface CalcinerRig {
  group: THREE.Group;
  padMat: THREE.MeshStandardMaterial;
  calcinerGlowMat: THREE.MeshStandardMaterial;
  coalPipeMat: THREE.MeshStandardMaterial;
  impellerGroup: THREE.Group;
  fanRimMat: THREE.MeshStandardMaterial;
  inletHoodMat: THREE.MeshStandardMaterial;
  blowbackPoints: THREE.Points;
  blowbackPosAttr: THREE.BufferAttribute;
  blowbackMat: THREE.PointsMaterial;
  blowbackSeeds: Float32Array;
  excessRing: THREE.Mesh;
  excessRingMat: THREE.MeshStandardMaterial;
  excessLight: THREE.PointLight;
}

interface KilnRig {
  group: THREE.Group;
  padMat: THREE.MeshStandardMaterial;
  drumGroup: THREE.Group;
  zoneMats: THREE.MeshStandardMaterial[];
  driveMotorMat: THREE.MeshStandardMaterial;
  outerFlame: THREE.Mesh;
  midFlame: THREE.Mesh;
  innerFlame: THREE.Mesh;
  outerFlameMat: THREE.MeshBasicMaterial;
  midFlameMat: THREE.MeshBasicMaterial;
  innerFlameMat: THREE.MeshBasicMaterial;
  flameLight: THREE.PointLight;
  sparkPosAttr: THREE.BufferAttribute;
  sparkMat: THREE.PointsMaterial;
  sparkSeeds: Float32Array;
  lockHaloGroup: THREE.Group;
  lockHaloMats: THREE.MeshStandardMaterial[];
  lockLight: THREE.PointLight;
}

interface CoolerGridRig {
  group: THREE.Group;
  padMat: THREE.MeshStandardMaterial;
  clinkerBedMat: THREE.MeshStandardMaterial;
  coolerTrimMat: THREE.MeshStandardMaterial;
  coolerLight: THREE.PointLight;
  headFans: THREE.Group[];
  tertiaryDuctMat: THREE.MeshStandardMaterial;
  frozenBeaconGroup: THREE.Group;
  frozenCyanMat: THREE.MeshStandardMaterial;
  frozenRedMat: THREE.MeshStandardMaterial;
  frozenRing: THREE.Mesh;
  frozenLight: THREE.PointLight;
  orcTrimMats: THREE.MeshStandardMaterial[];
  pylonEnergyMat: THREE.MeshStandardMaterial;
  substationGlowMat: THREE.MeshStandardMaterial;
}

function createUnitPad(
  width: number,
  depth: number,
  x: number,
  z: number,
): { mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial } {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    emissive: new THREE.Color(0x0ea5e9),
    emissiveIntensity: 0.08,
    roughness: 0.78,
    metalness: 0.25,
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, 0.1, depth), mat);
  mesh.position.set(x, 0.05, z);
  mesh.receiveShadow = true;

  // Crisp industrial perimeter curb
  const borderGeom = new THREE.EdgesGeometry(new THREE.BoxGeometry(width, 0.11, depth));
  const borderMat = new THREE.LineBasicMaterial({ color: 0x1e3a5f, transparent: true, opacity: 0.8 });
  const edges = new THREE.LineSegments(borderGeom, borderMat);
  mesh.add(edges);

  return { mesh, mat };
}

function buildCycloneStage(
  radius: number,
  bodyH: number,
  coneH: number,
  mat: THREE.Material,
  ductMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, bodyH, 20), mat);
  body.position.y = coneH + bodyH * 0.5;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  const cone = new THREE.Mesh(new THREE.ConeGeometry(radius, coneH, 20), mat);
  cone.rotation.x = Math.PI;
  cone.position.y = coneH * 0.5;
  cone.castShadow = true;
  g.add(cone);

  const vortexPipe = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.42, radius * 0.42, bodyH * 0.55, 14),
    ductMat,
  );
  vortexPipe.position.y = coneH + bodyH + bodyH * 0.26;
  g.add(vortexPipe);

  const inletStub = new THREE.Mesh(new THREE.BoxGeometry(radius * 0.9, bodyH * 0.52, radius * 0.55), ductMat);
  inletStub.position.set(-radius * 0.85, coneH + bodyH * 0.55, 0);
  g.add(inletStub);

  return g;
}

function buildPreheaterAssembly(palette: SharedPalette): PreheaterRig {
  const group = new THREE.Group();
  const { mesh: pad, mat: padMat } = createUnitPad(7.8, 4.8, -11.6, -0.5);
  group.add(pad);

  // 1. Raw Meal Silo (-14.2, 0, -1.6)
  const siloGroup = new THREE.Group();
  siloGroup.position.set(-14.2, 0, -1.6);

  const siloBase = new THREE.Mesh(new THREE.CylinderGeometry(1.42, 1.48, 0.9, 24), palette.concrete);
  siloBase.position.y = 0.45;
  siloBase.castShadow = true;
  siloBase.receiveShadow = true;
  siloGroup.add(siloBase);

  const siloShell = new THREE.Mesh(new THREE.CylinderGeometry(1.34, 1.34, 6.2, 24), palette.darkSteel);
  siloShell.position.y = 4.0;
  siloShell.castShadow = true;
  siloShell.receiveShadow = true;
  siloGroup.add(siloShell);

  for (const ry of [1.9, 3.8, 5.7]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.045, 8, 28), palette.frameSteel);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = ry;
    siloGroup.add(ring);
  }

  const siloCone = new THREE.Mesh(new THREE.ConeGeometry(1.36, 1.05, 24), palette.frameSteel);
  siloCone.position.y = 7.62;
  siloCone.castShadow = true;
  siloGroup.add(siloCone);

  const baghouse = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.75, 0.95), palette.ductSteel);
  baghouse.position.y = 8.4;
  siloGroup.add(baghouse);

  const siloLevelBar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 4.2, 0.08), palette.cyanAccent);
  siloLevelBar.position.set(0, 4.0, 1.35);
  siloGroup.add(siloLevelBar);

  // Horizontal discharge conveyor from silo to hoist boot
  const feedPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 2.0, 12), palette.ductSteel);
  feedPipe.rotation.z = Math.PI / 2;
  feedPipe.position.set(0.95, 0.65, 0.15);
  siloGroup.add(feedPipe);
  group.add(siloGroup);

  // 2. Bucket Hoist Column (-12.3, 0, -1.3)
  const hoistX = -12.3;
  const hoistZ = -1.3;
  const hoistShell = new THREE.Mesh(new THREE.BoxGeometry(0.62, 9.6, 0.62), palette.frameSteel);
  hoistShell.position.set(hoistX, 4.8, hoistZ);
  hoistShell.castShadow = true;
  group.add(hoistShell);

  const hoistMotorMat = new THREE.MeshStandardMaterial({
    color: 0x1e3a5f,
    emissive: new THREE.Color(0x38bdf8),
    emissiveIntensity: 0.45,
    roughness: 0.4,
    metalness: 0.6,
  });
  const hoistDrive = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.65, 0.85), hoistMotorMat);
  hoistDrive.position.set(hoistX, 9.75, hoistZ);
  group.add(hoistDrive);

  const hoistSlats: THREE.Mesh[] = [];
  const slatGeom = new THREE.BoxGeometry(0.4, 0.18, 0.1);
  for (let i = 0; i < 7; i++) {
    const slat = new THREE.Mesh(slatGeom, palette.cyanAccent);
    slat.position.set(hoistX, 1.0 + i * 1.25, hoistZ + 0.32);
    group.add(slat);
    hoistSlats.push(slat);
  }

  // Inclined airslide feed chute from hoist top to preheater top
  const chuteCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(hoistX + 0.25, 9.45, hoistZ + 0.1),
    new THREE.Vector3(-11.2, 9.15, -0.4),
    new THREE.Vector3(-10.4, 8.85, 0.25),
  ]);
  const airslide = new THREE.Mesh(new THREE.TubeGeometry(chuteCurve, 12, 0.2, 10, false), palette.ductSteel);
  group.add(airslide);

  // 3. 5-Stage Steel Truss Tower (-10.0, 0, 0)
  const towerX = -10.0;
  const towerW = 3.2;
  const towerD = 2.8;
  const towerH = 10.6;
  const corners: [number, number][] = [
    [towerX - towerW / 2, -towerD / 2],
    [towerX + towerW / 2, -towerD / 2],
    [towerX + towerW / 2, towerD / 2],
    [towerX - towerW / 2, towerD / 2],
  ];

  for (const [cx, cz] of corners) {
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.18, towerH, 0.18), palette.frameSteel);
    col.position.set(cx, towerH / 2, cz);
    col.castShadow = true;
    group.add(col);
  }

  const levels = [2.6, 5.2, 7.8, 10.4];
  for (let li = 0; li < levels.length; li++) {
    const ly = levels[li];
    const prevY = li === 0 ? 0.1 : levels[li - 1];
    for (let ci = 0; ci < 4; ci++) {
      const [x1, z1] = corners[ci];
      const [x2, z2] = corners[(ci + 1) % 4];
      group.add(
        makeBeamBetween(
          new THREE.Vector3(x1, ly, z1),
          new THREE.Vector3(x2, ly, z2),
          0.11,
          palette.frameSteel,
        ),
      );
      if (ci === 0 || ci === 2) {
        group.add(
          makeBeamBetween(
            new THREE.Vector3(x1, prevY, z1),
            new THREE.Vector3(x2, ly, z2),
            0.065,
            palette.frameSteel,
          ),
        );
      }
    }
  }

  // 3 Instrumented Glowing Cyclone Stages (C2A, C4A, C4B) + 2 structural stages (C1, C3)
  const c2aMat = new THREE.MeshStandardMaterial({
    color: 0x3b2f2f,
    emissive: new THREE.Color(0x9a3412),
    emissiveIntensity: 0.45,
    metalness: 0.55,
    roughness: 0.42,
  });
  const c4aMat = c2aMat.clone();
  const c4bMat = c2aMat.clone();

  const c1 = buildCycloneStage(0.46, 0.72, 0.85, palette.ductSteel, palette.ductSteel);
  c1.position.set(-9.4, 8.75, -0.45);
  group.add(c1);

  const c2a = buildCycloneStage(0.58, 0.9, 1.05, c2aMat, palette.ductSteel);
  c2a.position.set(-10.55, 7.45, 0.35);
  group.add(c2a);

  const c3 = buildCycloneStage(0.52, 0.85, 0.95, palette.ductSteel, palette.ductSteel);
  c3.position.set(-10.55, 5.45, -0.4);
  group.add(c3);

  const c4a = buildCycloneStage(0.62, 0.95, 1.15, c4aMat, palette.ductSteel);
  c4a.position.set(-9.35, 4.95, -0.35);
  group.add(c4a);

  const c4b = buildCycloneStage(0.66, 1.0, 1.2, c4bMat, palette.ductSteel);
  c4b.position.set(-10.25, 2.75, 0.42);
  group.add(c4b);

  // Meal downcomer chute into kiln inlet riser
  const mealChuteCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-10.25, 2.75, 0.42),
    new THREE.Vector3(-8.4, 2.25, 0.2),
    new THREE.Vector3(-5.1, 2.7, 0.0),
  ]);
  const mealChute = new THREE.Mesh(
    new THREE.TubeGeometry(mealChuteCurve, 16, 0.22, 10, false),
    palette.ductSteel,
  );
  group.add(mealChute);

  // Animated falling raw-meal pellets
  const mealCount = 110;
  const mealPositions = new Float32Array(mealCount * 3);
  const mealPhases = new Float32Array(mealCount);
  for (let i = 0; i < mealCount; i++) {
    mealPhases[i] = i / mealCount;
  }
  const mealGeom = new THREE.BufferGeometry();
  const mealPosAttr = new THREE.BufferAttribute(mealPositions, 3);
  mealGeom.setAttribute("position", mealPosAttr);
  const mealMat = new THREE.PointsMaterial({
    color: 0xfde68a,
    size: 0.24,
    map: palette.glowSprite ?? undefined,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mealPoints = new THREE.Points(mealGeom, mealMat);
  group.add(mealPoints);

  const towerLight = new THREE.PointLight(0xf97316, 1.4, 9.5);
  towerLight.position.set(-9.9, 5.2, 1.4);
  group.add(towerLight);

  tagSelectable(group, "PREHEATER-C2-C4");

  return {
    group,
    padMat,
    c2aMat,
    c4aMat,
    c4bMat,
    hoistSlats,
    hoistMotorMat,
    mealPosAttr,
    mealMat,
    mealPhases,
    towerLight,
  };
}

function buildCalcinerAssembly(palette: SharedPalette): CalcinerRig {
  const group = new THREE.Group();
  const { mesh: pad, mat: padMat } = createUnitPad(4.4, 5.6, -6.1, 1.35);
  group.add(pad);

  // Inline Calciner Vessel (-5.8, Y=2.4..7.5, Z=0)
  const calcinerGlowMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    emissive: new THREE.Color(0xea580c),
    emissiveIntensity: 0.65,
    metalness: 0.6,
    roughness: 0.4,
  });

  const vesselBody = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.92, 4.1, 24), palette.darkSteel);
  vesselBody.position.set(-5.8, 5.3, 0);
  vesselBody.castShadow = true;
  vesselBody.receiveShadow = true;
  group.add(vesselBody);

  const combustionBand = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 1.25, 24), calcinerGlowMat);
  combustionBand.position.set(-5.8, 4.1, 0);
  group.add(combustionBand);

  const lowerCone = new THREE.Mesh(new THREE.ConeGeometry(0.92, 1.25, 24), palette.ductSteel);
  lowerCone.rotation.x = Math.PI;
  lowerCone.position.set(-5.8, 2.65, 0);
  group.add(lowerCone);

  const domeCap = new THREE.Mesh(new THREE.SphereGeometry(0.92, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), palette.frameSteel);
  domeCap.position.set(-5.8, 7.35, 0);
  group.add(domeCap);

  // Gooseneck duct from calciner top into preheater C4 stage
  const riserCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-5.8, 7.8, 0),
    new THREE.Vector3(-7.4, 8.3, 0.1),
    new THREE.Vector3(-9.35, 6.95, -0.35),
  ]);
  group.add(new THREE.Mesh(new THREE.TubeGeometry(riserCurve, 16, 0.34, 12, false), palette.ductSteel));

  // Calciner coal feed skid & injection lance
  const coalPipeMat = new THREE.MeshStandardMaterial({
    color: 0x78350f,
    emissive: new THREE.Color(0xf59e0b),
    emissiveIntensity: 0.6,
    roughness: 0.35,
    metalness: 0.6,
  });
  const coalSkid = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.85, 0.9), palette.frameSteel);
  coalSkid.position.set(-6.3, 0.52, 1.65);
  coalSkid.castShadow = true;
  group.add(coalSkid);

  const coalLance = makeBeamBetween(
    new THREE.Vector3(-6.3, 0.95, 1.6),
    new THREE.Vector3(-5.8, 3.7, 0.65),
    0.16,
    coalPipeMat,
  );
  group.add(coalLance);

  // Kiln Inlet Hood connecting Calciner riser to Kiln Inlet (-4.65, 2.74, 0)
  const inletHoodMat = new THREE.MeshStandardMaterial({
    color: 0x293548,
    emissive: new THREE.Color(0x9a3412),
    emissiveIntensity: 0.25,
    metalness: 0.65,
    roughness: 0.42,
  });
  const inletHood = new THREE.Mesh(new THREE.BoxGeometry(1.45, 2.1, 1.85), inletHoodMat);
  inletHood.position.set(-4.75, 2.8, 0);
  inletHood.castShadow = true;
  group.add(inletHood);

  const riserJoin = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.4, 16), palette.ductSteel);
  riserJoin.rotation.z = -0.5;
  riserJoin.position.set(-5.3, 2.75, 0);
  group.add(riserJoin);

  const inletPier = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.75, 1.45), palette.concrete);
  inletPier.position.set(-4.75, 0.88, 0);
  inletPier.castShadow = true;
  inletPier.receiveShadow = true;
  group.add(inletPier);

  // Exhaust duct from Preheater C2A top down to Tail ID Fan (-7.0, 2.2, 3.05)
  const exhaustCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-10.0, 10.4, 0.2),
    new THREE.Vector3(-9.0, 9.2, 1.7),
    new THREE.Vector3(-7.7, 5.4, 2.75),
    new THREE.Vector3(-7.0, 2.2, 2.7),
  ]);
  const exhaustDuct = new THREE.Mesh(new THREE.TubeGeometry(exhaustCurve, 24, 0.42, 14, false), palette.ductSteel);
  exhaustDuct.castShadow = true;
  group.add(exhaustDuct);

  // Tail ID Fan Volute Housing + Stack (-7.0, 2.2, 3.05)
  const fanGroup = new THREE.Group();
  fanGroup.position.set(-7.0, 2.2, 3.05);

  const fanPedestal = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.1, 1.6), palette.concrete);
  fanPedestal.position.set(-0.2, -1.65, 0);
  fanPedestal.castShadow = true;
  fanGroup.add(fanPedestal);

  const voluteBack = new THREE.Mesh(new THREE.CylinderGeometry(1.28, 1.28, 0.72, 24), palette.darkSteel);
  voluteBack.rotation.x = Math.PI / 2;
  voluteBack.position.z = -0.15;
  voluteBack.castShadow = true;
  fanGroup.add(voluteBack);

  const fanRimMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    emissive: new THREE.Color(0x38bdf8),
    emissiveIntensity: 0.75,
    metalness: 0.7,
    roughness: 0.3,
  });
  const shroudRing = new THREE.Mesh(new THREE.TorusGeometry(1.22, 0.11, 12, 32), fanRimMat);
  shroudRing.position.z = 0.25;
  fanGroup.add(shroudRing);

  // Discharge exhaust stack from fan scroll
  const fanStack = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.56, 5.4, 18), palette.frameSteel);
  fanStack.position.set(-1.15, 2.3, -0.15);
  fanStack.castShadow = true;
  fanGroup.add(fanStack);

  const stackBeacon = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.05, 8, 24), palette.cyanAccent);
  stackBeacon.rotation.x = Math.PI / 2;
  stackBeacon.position.set(-1.15, 4.95, -0.15);
  fanGroup.add(stackBeacon);

  // Spinning 8-blade radial impeller visible in front opening
  const impellerGroup = new THREE.Group();
  impellerGroup.position.z = 0.24;

  const backplate = new THREE.Mesh(new THREE.CylinderGeometry(1.02, 1.02, 0.08, 24), palette.frameSteel);
  backplate.rotation.x = Math.PI / 2;
  backplate.position.z = -0.12;
  impellerGroup.add(backplate);

  const hubCone = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.42, 16), palette.cyanAccent);
  hubCone.rotation.x = Math.PI / 2;
  hubCone.position.z = 0.08;
  impellerGroup.add(hubCone);

  const bladeMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    emissive: new THREE.Color(0x0ea5e9),
    emissiveIntensity: 0.3,
    metalness: 0.8,
    roughness: 0.28,
  });
  const bladeGeom = new THREE.BoxGeometry(0.86, 0.14, 0.26);
  for (let b = 0; b < 8; b++) {
    const angle = (b / 8) * Math.PI * 2;
    const pivot = new THREE.Group();
    pivot.rotation.z = angle;
    const blade = new THREE.Mesh(bladeGeom, bladeMat);
    blade.position.x = 0.54;
    blade.rotation.z = 0.28; // backward-curved radial blade angle
    pivot.add(blade);
    impellerGroup.add(pivot);
  }
  fanGroup.add(impellerGroup);
  group.add(fanGroup);

  // Rising orange-red blowback puff particles at kiln inlet hood
  const blowCount = 72;
  const blowPos = new Float32Array(blowCount * 3);
  const blowSeeds = new Float32Array(blowCount * 3);
  for (let i = 0; i < blowCount; i++) {
    blowSeeds[i * 3] = (i / blowCount) % 1;
    blowSeeds[i * 3 + 1] = ((i * 37) % 100) / 100 - 0.5;
    blowSeeds[i * 3 + 2] = ((i * 73) % 100) / 100 - 0.5;
  }
  const blowGeom = new THREE.BufferGeometry();
  const blowbackPosAttr = new THREE.BufferAttribute(blowPos, 3);
  blowGeom.setAttribute("position", blowbackPosAttr);
  const blowbackMat = new THREE.PointsMaterial({
    color: 0xff5a1f,
    size: 0.58,
    map: palette.glowSprite ?? undefined,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const blowbackPoints = new THREE.Points(blowGeom, blowbackMat);
  blowbackPoints.visible = false;
  group.add(blowbackPoints);

  // Thermal excess diagnostic ring around calciner combustion zone
  const excessRingMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: new THREE.Color(0xef4444),
    emissiveIntensity: 1.2,
    metalness: 0.4,
    roughness: 0.25,
    transparent: true,
    opacity: 0.88,
  });
  const excessRing = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.085, 12, 36), excessRingMat);
  excessRing.rotation.x = Math.PI / 2;
  excessRing.position.set(-5.8, 4.1, 0);
  excessRing.visible = false;
  group.add(excessRing);

  const excessLight = new THREE.PointLight(0xef4444, 0, 10);
  excessLight.position.set(-5.8, 4.5, 1.8);
  group.add(excessLight);

  tagSelectable(group, "CALCINER-01");

  return {
    group,
    padMat,
    calcinerGlowMat,
    coalPipeMat,
    impellerGroup,
    fanRimMat,
    inletHoodMat,
    blowbackPoints,
    blowbackPosAttr,
    blowbackMat,
    blowbackSeeds: blowSeeds,
    excessRing,
    excessRingMat,
    excessLight,
  };
}

function buildKilnAssembly(palette: SharedPalette): KilnRig {
  const group = new THREE.Group();
  const { mesh: pad, mat: padMat } = createUnitPad(11.8, 3.8, 1.5, 0.0);
  group.add(pad);

  // Tilted 68m Rotary Kiln Coordinate Frame (~3.5° downward toward firing hood)
  const tiltedFrame = new THREE.Group();
  tiltedFrame.position.set(KILN_PIVOT_X, KILN_PIVOT_Y, 0);
  tiltedFrame.rotation.z = KILN_SLOPE_RAD;
  group.add(tiltedFrame);

  const drumGroup = new THREE.Group();
  tiltedFrame.add(drumGroup);

  // 5 Axial Kiln Drum Zones so thermal gradient from inlet to burning zone reads clearly
  const zoneSpecs = [
    { x: -4.2, len: 2.6, baseHex: 0x263244 },
    { x: -1.7, len: 2.4, baseHex: 0x323b4a },
    { x: 0.7, len: 2.4, baseHex: 0x3b2c2a },
    { x: 2.9, len: 2.0, baseHex: 0x4c2319 },
    { x: 4.42, len: 1.06, baseHex: 0x342422 },
  ];
  const zoneMats: THREE.MeshStandardMaterial[] = [];
  for (const zs of zoneSpecs) {
    const zMat = new THREE.MeshStandardMaterial({
      color: zs.baseHex,
      emissive: new THREE.Color(0x9a3412),
      emissiveIntensity: 0.15,
      metalness: 0.72,
      roughness: 0.36,
    });
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.92, zs.len, 28), zMat);
    seg.rotation.z = Math.PI / 2;
    seg.position.x = zs.x;
    seg.castShadow = true;
    seg.receiveShadow = true;
    drumGroup.add(seg);
    zoneMats.push(zMat);
  }

  // Axial ribs + helical rotation indicator stripe so kiln rotation is immediately visible
  const ribMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    metalness: 0.82,
    roughness: 0.3,
  });
  for (let i = 0; i < 4; i++) {
    const theta = (i / 4) * Math.PI * 2;
    const rib = new THREE.Mesh(new THREE.BoxGeometry(10.8, 0.07, 0.09), ribMat);
    rib.position.set(0, Math.cos(theta) * 0.93, Math.sin(theta) * 0.93);
    rib.rotation.x = theta;
    drumGroup.add(rib);
  }

  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: new THREE.Color(0x0284c7),
    emissiveIntensity: 0.55,
    metalness: 0.5,
    roughness: 0.35,
  });
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(9.8, 0.08, 0.12), stripeMat);
  stripe.position.set(-0.3, 0.94, 0);
  drumGroup.add(stripe);

  // Glowing refractory throat disc inside the kiln discharge mouth
  const throatMat = new THREE.MeshBasicMaterial({
    color: 0xf97316,
    transparent: true,
    opacity: 0.82,
  });
  const throatDisc = new THREE.Mesh(new THREE.CircleGeometry(0.84, 24), throatMat);
  throatDisc.rotation.y = Math.PI / 2;
  throatDisc.position.x = 4.94;
  drumGroup.add(throatDisc);

  // 3 Metallic Riding Rings (Tyres)
  const tyreMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    metalness: 0.88,
    roughness: 0.22,
  });
  const tyrePositions = [-3.4, 0.4, 3.85];
  for (const tx of tyrePositions) {
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(1.06, 1.06, 0.34, 28), tyreMat);
    tyre.rotation.z = Math.PI / 2;
    tyre.position.x = tx;
    tyre.castShadow = true;
    drumGroup.add(tyre);
  }

  // Girth Gear Collar + 16 Teeth
  const girthX = 1.05;
  const girthRim = new THREE.Mesh(new THREE.CylinderGeometry(1.14, 1.14, 0.26, 28), palette.frameSteel);
  girthRim.rotation.z = Math.PI / 2;
  girthRim.position.x = girthX;
  drumGroup.add(girthRim);
  const toothGeom = new THREE.BoxGeometry(0.24, 0.11, 0.11);
  for (let t = 0; t < 16; t++) {
    const a = (t / 16) * Math.PI * 2;
    const tooth = new THREE.Mesh(toothGeom, tyreMat);
    tooth.position.set(girthX, Math.cos(a) * 1.18, Math.sin(a) * 1.18);
    tooth.rotation.x = a;
    drumGroup.add(tooth);
  }

  // 3 Concrete Support Piers + Twin Trunnion Rollers aligned beneath each riding ring
  for (const tx of tyrePositions) {
    const worldX = KILN_PIVOT_X + tx * Math.cos(KILN_SLOPE_RAD);
    const worldY = KILN_PIVOT_Y + tx * Math.sin(KILN_SLOPE_RAD);
    const pierH = Math.max(0.5, worldY - 1.05);

    const pier = new THREE.Mesh(new THREE.BoxGeometry(0.95, pierH, 2.45), palette.concrete);
    pier.position.set(worldX, pierH / 2, 0);
    pier.castShadow = true;
    pier.receiveShadow = true;
    group.add(pier);

    for (const rz of [-0.72, 0.72]) {
      const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.38, 16), tyreMat);
      roller.rotation.z = Math.PI / 2;
      roller.position.set(worldX, worldY - 0.92, rz);
      roller.castShadow = true;
      group.add(roller);
    }
  }

  // Main Kiln Drive Motor Box (kiln_drive_amps) at girth gear
  const driveX = KILN_PIVOT_X + girthX * Math.cos(KILN_SLOPE_RAD);
  const driveY = KILN_PIVOT_Y + girthX * Math.sin(KILN_SLOPE_RAD);
  const drivePlinth = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.8, 1.15), palette.concrete);
  drivePlinth.position.set(driveX, 0.4, 1.55);
  drivePlinth.castShadow = true;
  group.add(drivePlinth);

  const driveMotorMat = new THREE.MeshStandardMaterial({
    color: 0x1d4ed8,
    emissive: new THREE.Color(0x38bdf8),
    emissiveIntensity: 0.45,
    metalness: 0.65,
    roughness: 0.32,
  });
  const motorBox = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.75, 0.85), driveMotorMat);
  motorBox.position.set(driveX, 1.15, 1.55);
  motorBox.castShadow = true;
  group.add(motorBox);

  const driveShaft = makeBeamBetween(
    new THREE.Vector3(driveX, 1.35, 1.2),
    new THREE.Vector3(driveX, driveY - 0.95, 0.85),
    0.18,
    tyreMat,
  );
  group.add(driveShaft);

  // Firing Hood at lower right end (6.75, 2.13, 0) flush with kiln discharge mouth
  const hoodX = 6.75;
  const hoodY = KILN_PIVOT_Y + 5.75 * Math.sin(KILN_SLOPE_RAD);
  const hoodGroup = new THREE.Group();
  hoodGroup.position.set(hoodX, hoodY, 0);
  group.add(hoodGroup);

  const hoodTop = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.35, 2.2), palette.darkSteel);
  hoodTop.position.set(0, 1.1, 0);
  hoodTop.castShadow = true;
  hoodGroup.add(hoodTop);

  const hoodBottom = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.55, 2.2), palette.darkSteel);
  hoodBottom.position.set(0, -1.0, 0);
  hoodGroup.add(hoodBottom);

  const hoodBack = new THREE.Mesh(new THREE.BoxGeometry(1.75, 2.1, 0.3), palette.darkSteel);
  hoodBack.position.set(0, 0.05, -0.95);
  hoodGroup.add(hoodBack);

  const hoodRight = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.1, 2.2), palette.frameSteel);
  hoodRight.position.set(0.76, 0.05, 0);
  hoodGroup.add(hoodRight);

  // Viewport frame struts on front so burner flame is clearly visible inside
  const hoodFrontLeft = new THREE.Mesh(new THREE.BoxGeometry(0.2, 2.1, 0.2), palette.frameSteel);
  hoodFrontLeft.position.set(-0.78, 0.05, 0.98);
  hoodGroup.add(hoodFrontLeft);
  const hoodFrontRight = new THREE.Mesh(new THREE.BoxGeometry(0.2, 2.1, 0.2), palette.frameSteel);
  hoodFrontRight.position.set(0.78, 0.05, 0.98);
  hoodGroup.add(hoodFrontRight);

  // Burner lance entering from right (+X), nozzle tip flush at x=0.50
  const burnerPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 1.1, 14), palette.frameSteel);
  burnerPipe.rotation.z = Math.PI / 2;
  burnerPipe.position.set(1.05, 0.05, 0);
  hoodGroup.add(burnerPipe);

  // Multi-layered animated flame cone shooting -X from burner tip into kiln burning zone
  const flameAnchor = new THREE.Group();
  flameAnchor.position.set(0.5, 0.05, 0);
  flameAnchor.rotation.z = KILN_SLOPE_RAD;
  hoodGroup.add(flameAnchor);

  const makeFlameCone = (
    radius: number,
    length: number,
    colorHex: number,
    opacity: number,
  ): { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial } => {
    const geom = new THREE.ConeGeometry(radius, length, 20, 1, true);
    // Place base at x=0 (burner nozzle) and sharp tip at x=-length (into kiln mouth)
    geom.translate(0, length / 2, 0);
    geom.rotateZ(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geom, mat);
    return { mesh, mat };
  };

  const outer = makeFlameCone(0.46, 3.0, 0xf97316, 0.58);
  const mid = makeFlameCone(0.3, 2.35, 0xfbbf24, 0.78);
  const inner = makeFlameCone(0.16, 1.6, 0xfffbeb, 0.94);
  flameAnchor.add(outer.mesh, mid.mesh, inner.mesh);

  const flameLight = new THREE.PointLight(0xff7b29, 3.2, 11.5);
  flameLight.position.set(-0.85, 0.15, 0.4);
  hoodGroup.add(flameLight);

  // Swirling spark particles inside burner zone
  const sparkCount = 56;
  const sparkPos = new Float32Array(sparkCount * 3);
  const sparkSeeds = new Float32Array(sparkCount * 3);
  for (let i = 0; i < sparkCount; i++) {
    sparkSeeds[i * 3] = (i / sparkCount) % 1;
    sparkSeeds[i * 3 + 1] = ((i * 53) % 100) / 100 * Math.PI * 2;
    sparkSeeds[i * 3 + 2] = 0.08 + (((i * 29) % 100) / 100) * 0.34;
  }
  const sparkGeom = new THREE.BufferGeometry();
  const sparkPosAttr = new THREE.BufferAttribute(sparkPos, 3);
  sparkGeom.setAttribute("position", sparkPosAttr);
  const sparkMat = new THREE.PointsMaterial({
    color: 0xfde047,
    size: 0.18,
    map: palette.glowSprite ?? undefined,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const sparkPoints = new THREE.Points(sparkGeom, sparkMat);
  flameAnchor.add(sparkPoints);

  // Pulsing Red LOCKED Ring Halo around burner hood
  const lockHaloGroup = new THREE.Group();
  lockHaloGroup.position.set(0, 0.05, 0);
  lockHaloGroup.visible = false;
  hoodGroup.add(lockHaloGroup);

  const lockMat1 = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: new THREE.Color(0xef4444),
    emissiveIntensity: 1.8,
    roughness: 0.2,
    metalness: 0.3,
    transparent: true,
    opacity: 0.92,
  });
  const lockMat2 = lockMat1.clone();

  const lockRingMain = new THREE.Mesh(new THREE.TorusGeometry(1.62, 0.085, 14, 42), lockMat1);
  lockRingMain.rotation.y = Math.PI / 2;
  lockHaloGroup.add(lockRingMain);

  const lockRingFront = new THREE.Mesh(new THREE.TorusGeometry(1.78, 0.065, 12, 42), lockMat2);
  lockRingFront.rotation.x = 0.25;
  lockHaloGroup.add(lockRingFront);

  const lockLight = new THREE.PointLight(0xef4444, 0, 9);
  lockLight.position.set(0, 0.5, 1.2);
  lockHaloGroup.add(lockLight);

  tagSelectable(group, "KILN-01");

  return {
    group,
    padMat,
    drumGroup,
    zoneMats,
    driveMotorMat,
    outerFlame: outer.mesh,
    midFlame: mid.mesh,
    innerFlame: inner.mesh,
    outerFlameMat: outer.mat,
    midFlameMat: mid.mat,
    innerFlameMat: inner.mat,
    flameLight,
    sparkPosAttr,
    sparkMat,
    sparkSeeds,
    lockHaloGroup,
    lockHaloMats: [lockMat1, lockMat2],
    lockLight,
  };
}

function buildCoolerGridAssembly(palette: SharedPalette): CoolerGridRig {
  const group = new THREE.Group();
  const { mesh: pad, mat: padMat } = createUnitPad(9.0, 7.4, 10.9, 0.65);
  group.add(pad);

  // 1. Grate Clinker Cooler (X=9.5, Z=0)
  const coolerX = 9.5;
  const coolerGroup = new THREE.Group();
  coolerGroup.position.set(coolerX, 0, 0);
  group.add(coolerGroup);

  const coolerBase = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.95, 2.55), palette.concrete);
  coolerBase.position.y = 0.475;
  coolerBase.castShadow = true;
  coolerBase.receiveShadow = true;
  coolerGroup.add(coolerBase);

  const coolerTrimMat = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    emissive: new THREE.Color(0x10b981),
    emissiveIntensity: 0.75,
    metalness: 0.5,
    roughness: 0.35,
  });

  // Back & side frame walls leaving top/front grate viewport clear
  const coolerBack = new THREE.Mesh(new THREE.BoxGeometry(4.6, 1.35, 0.28), palette.darkSteel);
  coolerBack.position.set(0, 1.62, -1.14);
  coolerGroup.add(coolerBack);

  const coolerEnd = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.35, 2.55), palette.frameSteel);
  coolerEnd.position.set(2.16, 1.62, 0);
  coolerGroup.add(coolerEnd);

  const coolerHoodTop = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.22, 2.55), palette.darkSteel);
  coolerHoodTop.position.set(0, 2.38, 0);
  coolerHoodTop.castShadow = true;
  coolerGroup.add(coolerHoodTop);

  const trimBar = new THREE.Mesh(new THREE.BoxGeometry(4.62, 0.1, 0.12), coolerTrimMat);
  trimBar.position.set(0, 2.38, 1.29);
  coolerGroup.add(trimBar);

  for (const mx of [-2.12, 0, 2.12]) {
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.35, 0.14), palette.frameSteel);
    mullion.position.set(mx, 1.62, 1.2);
    coolerGroup.add(mullion);
  }

  // Glowing clinker grate bed inside viewport
  const clinkerBedMat = new THREE.MeshStandardMaterial({
    color: 0x34d399,
    emissive: new THREE.Color(0x10b981),
    emissiveIntensity: 0.95,
    roughness: 0.45,
    metalness: 0.25,
  });
  const clinkerBed = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.32, 1.95), clinkerBedMat);
  clinkerBed.position.set(-0.05, 1.15, 0);
  coolerGroup.add(clinkerBed);

  // 3 Side Head-Fan Blowers (head_fan_amps)
  const headFans: THREE.Group[] = [];
  for (const fx of [-1.45, 0, 1.45]) {
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.26, 16), palette.frameSteel);
    housing.rotation.x = Math.PI / 2;
    housing.position.set(fx, 0.52, 1.36);
    coolerGroup.add(housing);

    const rotor = new THREE.Group();
    rotor.position.set(fx, 0.52, 1.5);
    for (let b = 0; b < 4; b++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.08, 0.04), palette.cyanAccent);
      blade.rotation.z = (b / 4) * Math.PI;
      rotor.add(blade);
    }
    coolerGroup.add(rotor);
    headFans.push(rotor);
  }

  const coolerLight = new THREE.PointLight(0x10b981, 1.6, 8);
  coolerLight.position.set(coolerX, 2.1, 1.2);
  group.add(coolerLight);

  // 2. Overhead Hot Tertiary Air Duct returning to Calciner
  const tertiaryDuctMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    emissive: new THREE.Color(0xd97706),
    emissiveIntensity: 0.42,
    metalness: 0.55,
    roughness: 0.42,
  });
  const tertiaryCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(8.5, 2.48, -0.95),
    new THREE.Vector3(7.5, 4.15, -1.75),
    new THREE.Vector3(1.0, 4.35, -1.9),
    new THREE.Vector3(-4.4, 4.3, -1.35),
    new THREE.Vector3(-5.8, 4.25, -0.55),
  ]);
  const tertiaryDuct = new THREE.Mesh(
    new THREE.TubeGeometry(tertiaryCurve, 32, 0.32, 12, false),
    tertiaryDuctMat,
  );
  tertiaryDuct.castShadow = true;
  group.add(tertiaryDuct);

  for (const sx of [6.0, 2.5, -1.0, -3.5]) {
    const stanchion = new THREE.Mesh(new THREE.BoxGeometry(0.14, 4.15, 0.14), palette.frameSteel);
    stanchion.position.set(sx, 2.08, -1.85);
    group.add(stanchion);
  }

  // 3. Secondary Air Thermocouple Mast & FROZEN Beacon (X=7.9, Y=2.45, Z=1.15)
  const tcMast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.9, 10), palette.frameSteel);
  tcMast.position.set(7.9, 2.75, 1.15);
  group.add(tcMast);

  const frozenBeaconGroup = new THREE.Group();
  frozenBeaconGroup.position.set(7.9, 3.65, 1.15);
  frozenBeaconGroup.visible = false;
  group.add(frozenBeaconGroup);

  const frozenCyanMat = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    emissive: new THREE.Color(0x22d3ee),
    emissiveIntensity: 1.6,
    roughness: 0.2,
  });
  const frozenRedMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: new THREE.Color(0xef4444),
    emissiveIntensity: 1.5,
    roughness: 0.2,
  });

  const beaconCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.36, 0), frozenCyanMat);
  frozenBeaconGroup.add(beaconCrystal);

  const frozenRing = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.06, 10, 28), frozenRedMat);
  frozenRing.rotation.x = Math.PI / 2;
  frozenBeaconGroup.add(frozenRing);

  const frozenLight = new THREE.PointLight(0x22d3ee, 0, 7.5);
  frozenBeaconGroup.add(frozenLight);

  // 4. 6 MaStR Waste-Heat ORC Skids (2 x 3 array = 1.20 MW)
  const orcTrimMats: THREE.MeshStandardMaterial[] = [];
  const orcStartX = 8.1;
  const orcCols = [0, 1.45, 2.9];
  const orcRows = [2.45, 3.65];

  // Waste-heat manifold connecting cooler to ORC skids
  const whHeader = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 3.3, 12), palette.ductSteel);
  whHeader.rotation.z = Math.PI / 2;
  whHeader.position.set(9.55, 1.05, 1.9);
  group.add(whHeader);

  for (const rz of orcRows) {
    for (const cx of orcCols) {
      const skidX = orcStartX + cx;
      const skid = new THREE.Group();
      skid.position.set(skidX, 0.1, rz);

      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.22, 0.86), palette.darkSteel);
      frame.position.y = 0.11;
      frame.castShadow = true;
      skid.add(frame);

      const vessel = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.92, 16), palette.frameSteel);
      vessel.rotation.z = Math.PI / 2;
      vessel.position.set(-0.04, 0.48, 0);
      vessel.castShadow = true;
      skid.add(vessel);

      const trimMat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: new THREE.Color(0x10b981),
        emissiveIntensity: 1.0,
        roughness: 0.3,
        metalness: 0.4,
      });
      orcTrimMats.push(trimMat);

      const ledStrip = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.08, 0.08), trimMat);
      ledStrip.position.set(0, 0.24, 0.44);
      skid.add(ledStrip);

      const turbinePod = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.42, 0.48), trimMat);
      turbinePod.position.set(0.4, 0.45, 0);
      skid.add(turbinePod);

      group.add(skid);
    }
  }

  // 5. Substation Transformer + Stylized 110 kV Grid Transmission Pylon
  const subX = 12.85;
  const subZ = -1.5;
  const subPad = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.2, 1.7), palette.concrete);
  subPad.position.set(subX, 0.1, subZ);
  group.add(subPad);

  const txBody = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.05, 1.15), palette.darkSteel);
  txBody.position.set(subX, 0.72, subZ);
  txBody.castShadow = true;
  group.add(txBody);

  const substationGlowMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: new THREE.Color(0x38bdf8),
    emissiveIntensity: 1.0,
    roughness: 0.25,
  });
  const txRing = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.1, 1.18), substationGlowMat);
  txRing.position.set(subX, 1.24, subZ);
  group.add(txRing);

  for (const bz of [-0.36, 0, 0.36]) {
    const bushing = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.65, 10), palette.copper);
    bushing.position.set(subX, 1.56, subZ + bz);
    group.add(bushing);
  }

  // 110 kV Tapered Steel Lattice Pylon at (14.6, 0, -1.5)
  const pylonX = 14.6;
  const pylonZ = -1.5;
  const pylonH = 10.2;
  const baseHalf = 1.05;
  const topHalf = 0.28;
  const legCorners: [number, number][] = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];

  const legPtsBase = legCorners.map(([sx, sz]) => new THREE.Vector3(pylonX + sx * baseHalf, 0.1, pylonZ + sz * baseHalf));
  const legPtsTop = legCorners.map(([sx, sz]) => new THREE.Vector3(pylonX + sx * topHalf, pylonH, pylonZ + sz * topHalf));

  for (let i = 0; i < 4; i++) {
    group.add(makeBeamBetween(legPtsBase[i], legPtsTop[i], 0.1, palette.frameSteel));
  }

  // Horizontal rings & X-bracing up pylon
  for (const frac of [0.26, 0.52, 0.76, 0.96]) {
    const prevFrac = frac - 0.24;
    for (let i = 0; i < 4; i++) {
      const nextI = (i + 1) % 4;
      const p1 = new THREE.Vector3().lerpVectors(legPtsBase[i], legPtsTop[i], frac);
      const p2 = new THREE.Vector3().lerpVectors(legPtsBase[nextI], legPtsTop[nextI], frac);
      group.add(makeBeamBetween(p1, p2, 0.065, palette.frameSteel));

      const b1 = new THREE.Vector3().lerpVectors(legPtsBase[i], legPtsTop[i], Math.max(0.02, prevFrac));
      const b2 = new THREE.Vector3().lerpVectors(legPtsBase[nextI], legPtsTop[nextI], Math.max(0.02, prevFrac));
      group.add(makeBeamBetween(b1, p2, 0.045, palette.frameSteel));
      group.add(makeBeamBetween(b2, p1, 0.045, palette.frameSteel));
    }
  }

  const pylonEnergyMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: new THREE.Color(0x38bdf8),
    emissiveIntensity: 1.25,
    roughness: 0.2,
    metalness: 0.3,
  });

  // Two stepped cross-arms + insulators + HV conductors from transformer
  const armSpecs = [
    { y: 7.4, span: 2.3 },
    { y: 9.0, span: 1.7 },
  ];
  for (const arm of armSpecs) {
    const armBar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, arm.span * 2), palette.frameSteel);
    armBar.position.set(pylonX, arm.y, pylonZ);
    armBar.castShadow = true;
    group.add(armBar);

    for (const sz of [-arm.span * 0.85, arm.span * 0.85]) {
      const ins = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.55, 10), pylonEnergyMat);
      ins.position.set(pylonX, arm.y - 0.32, pylonZ + sz);
      group.add(ins);
    }
  }

  // Earth-wire peak + beacon
  const peakTip = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.75, 4), palette.frameSteel);
  peakTip.rotation.y = Math.PI / 4;
  peakTip.position.set(pylonX, pylonH + 0.35, pylonZ);
  group.add(peakTip);

  const beaconTop = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 12), pylonEnergyMat);
  beaconTop.position.set(pylonX, pylonH + 0.78, pylonZ);
  group.add(beaconTop);

  // 3 HV conductors connecting transformer bushings to pylon cross-arms
  const hvTargets: [number, number, number][] = [
    [pylonX, 6.85, pylonZ - 1.95],
    [pylonX, 8.45, pylonZ],
    [pylonX, 6.85, pylonZ + 1.95],
  ];
  [-0.36, 0, 0.36].forEach((bz, idx) => {
    const [tx, ty, tz] = hvTargets[idx];
    const lineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(subX, 1.88, subZ + bz),
      new THREE.Vector3((subX + tx) * 0.5, 4.1, (subZ + bz + tz) * 0.5),
      new THREE.Vector3(tx, ty, tz),
    ]);
    group.add(new THREE.Mesh(new THREE.TubeGeometry(lineCurve, 14, 0.032, 6, false), pylonEnergyMat));
  });

  tagSelectable(group, "COOLER-ORC-01");

  return {
    group,
    padMat,
    clinkerBedMat,
    coolerTrimMat,
    coolerLight,
    headFans,
    tertiaryDuctMat,
    frozenBeaconGroup,
    frozenCyanMat,
    frozenRedMat,
    frozenRing,
    frozenLight,
    orcTrimMats,
    pylonEnergyMat,
    substationGlowMat,
  };
}

export const Kiln3DScene: React.FC<Kiln3DSceneProps> = ({
  state,
  proposed,
  otPackets,
  interlockBlocked,
  onSelectUnit,
  selectedUnit = null,
  energyExcessGjT = 0,
  projectedThermalGjT,
  unitStatuses,
  onSliderChange,
  onResetToAi,
  onResetToCurrent,
  viewMode = "3d",
  onToggleViewMode,
  guardrailOk = true,
  setpointLimits,
  fullViewport = false,
  hideBuiltInDock = false,
  topHud,
  bottomHud,
  overlayDrawer,
  extraToolbarControls,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [activePreset, setActivePreset] = useState<PresetId | null>("full");
  const [autoOrbit, setAutoOrbit] = useState(false);

  const pinRefs = useRef<Record<UnitId, HTMLButtonElement | null>>({
    "PREHEATER-C2-C4": null,
    "CALCINER-01": null,
    "KILN-01": null,
    "COOLER-ORC-01": null,
  });

  const telemetryRef = useRef({
    state,
    proposed,
    otPackets,
    interlockBlocked,
    selectedUnit,
    energyExcessGjT,
    unitStatuses,
    fullViewport,
  });
  telemetryRef.current = {
    state,
    proposed,
    otPackets,
    interlockBlocked,
    selectedUnit,
    energyExcessGjT,
    unitStatuses,
    fullViewport,
  };

  const onSelectUnitRef = useRef(onSelectUnit);
  onSelectUnitRef.current = onSelectUnit;

  const autoOrbitRef = useRef(autoOrbit);
  autoOrbitRef.current = autoOrbit;

  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const transitionRef = useRef<{
    active: boolean;
    progress: number;
    duration: number;
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
  }>({
    active: false,
    progress: 0,
    duration: 0.85,
    startPos: new THREE.Vector3(),
    endPos: new THREE.Vector3(),
    startTarget: new THREE.Vector3(),
    endTarget: new THREE.Vector3(),
  });

  const startCameraGlide = useCallback((view: CameraView, presetId: PresetId | null) => {
    setActivePreset(presetId);
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    transitionRef.current = {
      active: true,
      progress: 0,
      duration: 0.85,
      startPos: cam.position.clone(),
      endPos: new THREE.Vector3(...view.position),
      startTarget: ctrl.target.clone(),
      endTarget: new THREE.Vector3(...view.target),
    };
  }, []);

  const lastHandledSelectionRef = useRef<string | null | undefined>(selectedUnit);

  const handleSelectUnitAndFocus = useCallback(
    (unitId: UnitId) => {
      lastHandledSelectionRef.current = unitId;
      onSelectUnitRef.current?.(unitId);
      const targetConfig = UNIT_CAMERA_VIEWS[unitId];
      startCameraGlide(targetConfig.view, targetConfig.preset);
    },
    [startCameraGlide],
  );

  // Programmatic camera glide when selectedUnit changes externally (e.g., bottom unit tabs or zone chips)
  useEffect(() => {
    if (selectedUnit === lastHandledSelectionRef.current) return;
    lastHandledSelectionRef.current = selectedUnit;
    if (selectedUnit && UNIT_IDS.includes(selectedUnit as UnitId)) {
      const targetConfig = UNIT_CAMERA_VIEWS[selectedUnit as UnitId];
      startCameraGlide(targetConfig.view, targetConfig.preset);
    } else if (selectedUnit === "" || selectedUnit === null) {
      startCameraGlide(CAMERA_PRESETS[0], "full");
    }
  }, [selectedUnit, startCameraGlide]);

  // Derived pin status flags (recomputed only when React props change)
  const pinSummary = useMemo(() => {
    const secPacket = otPackets.find((p) => p.semantic_id === "secondary_air_temp_c");
    const hasFrozenContinuous = otPackets.some((p) => !p.is_sampled_hold && p.status === "FROZEN");
    const secFrozen = Boolean(secPacket && secPacket.status === "FROZEN");
    const isLocked = interlockBlocked || hasFrozenContinuous;
    const draftHigh = state.kiln_hood_draft_pa > -130;
    const draftWarn = state.kiln_hood_draft_pa > -150;
    const freeLimeBad = state.free_lime_pct > 1.85 || state.free_lime_pct === 0;
    return {
      secFrozen,
      isLocked,
      draftHigh,
      draftWarn,
      freeLimeBad,
    };
  }, [interlockBlocked, otPackets, state.free_lime_pct, state.kiln_hood_draft_pa]);

  useEffect(() => {
    const stage = stageRef.current || containerRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        powerPreference: "high-performance",
        alpha: false,
      });
      if (!renderer.getContext()) {
        throw new Error("WebGL context unavailable");
      }
    } catch {
      setWebglFailed(true);
      return;
    }

    const initW = Math.max(1, stage.clientWidth || 720);
    const initH = Math.max(1, stage.clientHeight || 460);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(initW, initH, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#070b12");
    scene.fog = new THREE.FogExp2("#070b12", 0.0105);

    const camera = new THREE.PerspectiveCamera(42, initW / initH, 0.25, 160);
    camera.position.set(...CAMERA_PRESETS[0].position);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.minDistance = 7;
    controls.maxDistance = 58;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.target.set(...CAMERA_PRESETS[0].target);
    controls.autoRotate = autoOrbitRef.current;
    controls.autoRotateSpeed = 0.65;
    controls.update();
    controlsRef.current = controls;

    const onControlStart = () => {
      transitionRef.current.active = false;
      setActivePreset((prev) => (prev !== null ? null : prev));
    };
    controls.addEventListener("start", onControlStart);

    // Industrial lighting rig
    const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 0.78);
    scene.add(hemiLight);

    const ambientLight = new THREE.AmbientLight(0xcbd5e1, 0.35);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xe2e8f0, 1.55);
    keyLight.position.set(14, 24, 18);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 65;
    keyLight.shadow.camera.left = -22;
    keyLight.shadow.camera.right = 22;
    keyLight.shadow.camera.top = 18;
    keyLight.shadow.camera.bottom = -16;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.62);
    rimLight.position.set(-18, 12, -16);
    scene.add(rimLight);

    // Floor & technical CAD grid
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x080d16,
      roughness: 0.92,
      metalness: 0.12,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 64), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(64, 48, 0x1e3a5f, 0x111c2d);
    grid.position.y = 0;
    const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
    for (const gm of gridMaterials) {
      gm.transparent = true;
      gm.opacity = 0.48;
    }
    scene.add(grid);

    const glowSprite = createGlowSpriteTexture();
    const palette: SharedPalette = {
      darkSteel: new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.68, roughness: 0.42 }),
      frameSteel: new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.58, roughness: 0.48 }),
      concrete: new THREE.MeshStandardMaterial({ color: 0x263244, metalness: 0.08, roughness: 0.85 }),
      ductSteel: new THREE.MeshStandardMaterial({ color: 0x29384e, metalness: 0.55, roughness: 0.45 }),
      copper: new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.82, roughness: 0.28 }),
      cyanAccent: new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: new THREE.Color(0x0ea5e9),
        emissiveIntensity: 0.75,
        metalness: 0.4,
        roughness: 0.35,
      }),
      glowSprite,
    };

    const preheaterRig = buildPreheaterAssembly(palette);
    const calcinerRig = buildCalcinerAssembly(palette);
    const kilnRig = buildKilnAssembly(palette);
    const coolerRig = buildCoolerGridAssembly(palette);

    scene.add(preheaterRig.group, calcinerRig.group, kilnRig.group, coolerRig.group);

    const selectableRoots: THREE.Object3D[] = [
      preheaterRig.group,
      calcinerRig.group,
      kilnRig.group,
      coolerRig.group,
    ];
    const padMaterials: Record<UnitId, THREE.MeshStandardMaterial> = {
      "PREHEATER-C2-C4": preheaterRig.padMat,
      "CALCINER-01": calcinerRig.padMat,
      "KILN-01": kilnRig.padMat,
      "COOLER-ORC-01": coolerRig.padMat,
    };

    // Raycast click-to-inspect on 3D meshes (ignores drag gestures)
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const onPointerUp = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (dist > 5) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(selectableRoots, true);
      if (hits.length > 0) {
        const unitId = hits[0].object.userData.unitId as UnitId | undefined;
        if (unitId) {
          handleSelectUnitAndFocus(unitId);
        }
      }
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointerup", onPointerUp);

    // ResizeObserver for crisp responsive rendering against canvas stage
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(1, Math.floor(entry.contentRect.width));
      const h = Math.max(1, Math.floor(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    });
    resizeObserver.observe(stage);

    // Reusable scratch vectors for 2D pin projection (zero per-frame heap churn)
    const projVec = new THREE.Vector3();
    const pinCoords: Record<UnitId, { xPct: number; yPct: number; visible: boolean }> = {
      "PREHEATER-C2-C4": { xPct: 0, yPct: 0, visible: false },
      "CALCINER-01": { xPct: 0, yPct: 0, visible: false },
      "KILN-01": { xPct: 0, yPct: 0, visible: false },
      "COOLER-ORC-01": { xPct: 0, yPct: 0, visible: false },
    };

    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let hoistOffset = 0;
    let sparkOffset = 0;

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) * 0.001));
      lastTime = now;
      elapsed += dt;

      const {
        state: curState,
        proposed: curProposed,
        otPackets: curPackets,
        interlockBlocked: curBlocked,
        selectedUnit: curSelected,
        energyExcessGjT: curExcess,
        unitStatuses: curUnitStatuses,
        fullViewport: curFullViewport,
      } = telemetryRef.current;

      // 1. Camera preset glide + OrbitControls
      const tr = transitionRef.current;
      if (tr.active) {
        tr.progress = Math.min(1, tr.progress + dt / tr.duration);
        const ease = 1 - Math.pow(1 - tr.progress, 3);
        camera.position.lerpVectors(tr.startPos, tr.endPos, ease);
        controls.target.lerpVectors(tr.startTarget, tr.endTarget, ease);
        if (tr.progress >= 1) tr.active = false;
      }
      controls.autoRotate = autoOrbitRef.current && !tr.active;
      controls.update();

      // Unit floor pad highlight by diagnostic severity + selection
      for (const uid of UNIT_IDS) {
        const isSel = curSelected === uid;
        const level = curUnitStatuses?.[uid]?.level;
        if (isSel) {
          padMaterials[uid].emissive.setHex(0x38bdf8);
          padMaterials[uid].emissiveIntensity = 0.45;
          padMaterials[uid].color.setHex(0x15253d);
        } else if (level === "alert") {
          padMaterials[uid].emissive.setHex(0xef4444);
          padMaterials[uid].emissiveIntensity = 0.32;
          padMaterials[uid].color.setHex(0x281318);
        } else if (level === "warn") {
          padMaterials[uid].emissive.setHex(0xf59e0b);
          padMaterials[uid].emissiveIntensity = 0.24;
          padMaterials[uid].color.setHex(0x261d12);
        } else if (level === "ok") {
          padMaterials[uid].emissive.setHex(0x10b981);
          padMaterials[uid].emissiveIntensity = 0.16;
          padMaterials[uid].color.setHex(0x0f201c);
        } else {
          padMaterials[uid].emissive.setHex(0x0ea5e9);
          padMaterials[uid].emissiveIntensity = 0.08;
          padMaterials[uid].color.setHex(0x0f172a);
        }
      }

      // 2. Assembly 1: Preheater Cyclones, Bucket Hoist & Falling Meal Pellets
      setHeatEmissive(preheaterRig.c2aMat, curState.c2a_outlet_temp_c, 330, 480, 0.25, 0.85);
      setHeatEmissive(preheaterRig.c4aMat, curState.c4a_outlet_temp_c, 560, 860, 0.35, 1.3);
      setHeatEmissive(preheaterRig.c4bMat, curState.c4b_outlet_temp_c, 580, 880, 0.4, 1.45);
      preheaterRig.towerLight.intensity = 1.0 + norm(curState.c4b_outlet_temp_c, 580, 880) * 1.4;

      const hoistSpeed = 1.1 + norm(curState.feed_hoist_amps, 130, 250) * 2.5;
      hoistOffset = (hoistOffset + dt * hoistSpeed) % 8.4;
      preheaterRig.hoistMotorMat.emissiveIntensity = 0.25 + norm(curState.feed_hoist_amps, 130, 250) * 0.8;
      for (let i = 0; i < preheaterRig.hoistSlats.length; i++) {
        const y = 0.9 + ((i * 1.25 + hoistOffset) % 8.4);
        preheaterRig.hoistSlats[i].position.y = y;
      }

      const feedNorm = norm(curProposed.kiln_feed_tph, 310, 435);
      const mealSpeed = 0.28 + feedNorm * 0.46;
      preheaterRig.mealMat.size = 0.17 + feedNorm * 0.13;
      preheaterRig.mealMat.opacity = 0.55 + feedNorm * 0.4;
      for (let i = 0; i < preheaterRig.mealPhases.length; i++) {
        const phase = (preheaterRig.mealPhases[i] + dt * mealSpeed) % 1;
        preheaterRig.mealPhases[i] = phase;
        const swirlAngle = phase * Math.PI * 10 + i * 0.7;
        if (phase < 0.72) {
          const u = phase / 0.72;
          const r = 0.38 * (1 - u * 0.3);
          const xBase = -10.0 + Math.sin(u * Math.PI * 2) * 0.42;
          const yBase = THREE.MathUtils.lerp(8.9, 2.75, u);
          preheaterRig.mealPosAttr.setXYZ(
            i,
            xBase + Math.cos(swirlAngle) * r,
            yBase,
            Math.sin(swirlAngle) * r,
          );
        } else {
          // Sliding down meal chute into calciner / kiln inlet
          const u = (phase - 0.72) / 0.28;
          preheaterRig.mealPosAttr.setXYZ(
            i,
            THREE.MathUtils.lerp(-10.1, -5.0, u),
            THREE.MathUtils.lerp(2.75, 2.65, u) + Math.sin(u * Math.PI) * -0.18,
            THREE.MathUtils.lerp(0.38, 0.0, u),
          );
        }
      }
      preheaterRig.mealPosAttr.needsUpdate = true;

      // 3. Assembly 2: Calciner, Spinning Tail ID Fan & Blowback Puffs
      const coalNorm = norm(curProposed.calciner_coal_tph, 10.0, 20.2);
      calcinerRig.calcinerGlowMat.emissiveIntensity = 0.35 + coalNorm * 1.15;
      calcinerRig.coalPipeMat.emissiveIntensity = 0.35 + coalNorm * 0.85;

      const tailFanNorm = norm(curProposed.tail_fan_amps, 68, 104);
      const impellerOmega = 1.2 + tailFanNorm * 7.8;
      calcinerRig.impellerGroup.rotation.z -= dt * impellerOmega;
      calcinerRig.fanRimMat.emissiveIntensity = 0.4 + tailFanNorm * 0.9;

      // Live thermal excess visual ring (shifts crimson -> emerald as calciner coal adapts down)
      const excessGj = typeof curExcess === "number" ? curExcess : 0;
      if (excessGj > 0.15) {
        calcinerRig.excessRing.visible = true;
        const coalSavedTph = Math.max(0, curState.actuators.calciner_coal_tph - curProposed.calciner_coal_tph);
        const gjSavedLive = (coalSavedTph * 24.5) / Math.max(curState.clinker_prod_tph || 240, 120);
        const remainingRatio = clamp((excessGj - gjSavedLive * 2.5) / 0.38, 0, 1);
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.5);
        const ringColor = new THREE.Color(0x10b981).lerp(new THREE.Color(0xef4444), remainingRatio);
        calcinerRig.excessRingMat.color.copy(ringColor);
        calcinerRig.excessRingMat.emissive.copy(ringColor);
        calcinerRig.excessRingMat.emissiveIntensity = 0.65 + remainingRatio * 1.15 + pulse * 0.3;
        calcinerRig.excessRing.scale.setScalar(0.97 + pulse * 0.055 * (0.4 + remainingRatio * 0.6));
        calcinerRig.excessLight.color.copy(ringColor);
        calcinerRig.excessLight.intensity = 1.0 + remainingRatio * 1.5;
      } else {
        calcinerRig.excessRing.visible = false;
        calcinerRig.excessLight.intensity = 0;
      }

      const draftBlowback = curState.kiln_hood_draft_pa > -130;
      calcinerRig.blowbackPoints.visible = draftBlowback;
      if (draftBlowback) {
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 7.0);
        calcinerRig.inletHoodMat.emissive.setHex(0xef4444);
        calcinerRig.inletHoodMat.emissiveIntensity = 0.45 + pulse * 0.75;
        for (let i = 0; i < calcinerRig.blowbackSeeds.length / 3; i++) {
          const p = (calcinerRig.blowbackSeeds[i * 3] + elapsed * 0.75) % 1;
          const sx = calcinerRig.blowbackSeeds[i * 3 + 1];
          const sz = calcinerRig.blowbackSeeds[i * 3 + 2];
          calcinerRig.blowbackPosAttr.setXYZ(
            i,
            -4.75 + sx * (0.4 + p * 1.65) + Math.sin(elapsed * 3.5 + i) * 0.14,
            3.35 + p * 3.5,
            sz * (0.4 + p * 1.65),
          );
        }
        calcinerRig.blowbackPosAttr.needsUpdate = true;
        calcinerRig.blowbackMat.opacity = 0.68 + pulse * 0.25;
      } else {
        calcinerRig.inletHoodMat.emissive.setHex(0x9a3412);
        calcinerRig.inletHoodMat.emissiveIntensity = 0.15 + norm(curState.kiln_inlet_temp_c, 920, 1120) * 0.35;
      }

      // 4. Assembly 3: Inclined Rotary Kiln, Burner Flame, Sparks & Safety Lockout Halo
      const driveNorm = norm(curState.kiln_drive_amps, 450, 950);
      kilnRig.drumGroup.rotation.x += dt * (0.36 + driveNorm * 0.38);
      kilnRig.driveMotorMat.emissiveIntensity = 0.3 + driveNorm * 0.9;

      const inletNorm = norm(curState.kiln_inlet_temp_c, 920, 1125);
      kilnRig.zoneMats[0].emissiveIntensity = 0.12 + inletNorm * 0.32;
      kilnRig.zoneMats[1].emissiveIntensity = 0.18 + inletNorm * 0.4;
      kilnRig.zoneMats[2].emissiveIntensity = 0.28 + coalNorm * 0.55;
      kilnRig.zoneMats[3].emissiveIntensity = 0.55 + coalNorm * 1.25; // Burning zone thermal glow
      kilnRig.zoneMats[4].emissiveIntensity = 0.4 + coalNorm * 0.85;

      const flicker =
        1.0 +
        0.065 * Math.sin(elapsed * 19.0) +
        0.04 * Math.cos(elapsed * 31.0);
      const flameLenScale = (0.72 + coalNorm * 0.65) * flicker;
      const flameRadScale = 0.8 + coalNorm * 0.35;
      kilnRig.outerFlame.scale.set(flameLenScale, flameRadScale, flameRadScale);
      kilnRig.midFlame.scale.set(flameLenScale * 0.98, flameRadScale * 0.95, flameRadScale * 0.95);
      kilnRig.innerFlame.scale.set(flameLenScale * 0.95, flameRadScale * 0.9, flameRadScale * 0.9);
      kilnRig.outerFlameMat.opacity = 0.4 + coalNorm * 0.35;
      kilnRig.midFlameMat.opacity = 0.62 + coalNorm * 0.3;
      kilnRig.flameLight.intensity = 2.0 + coalNorm * 2.8 * flicker;

      const sparkLen = 2.0 + coalNorm * 1.4;
      sparkOffset = (sparkOffset + dt * (1.2 + coalNorm * 0.9)) % 1;
      for (let i = 0; i < kilnRig.sparkSeeds.length / 3; i++) {
        const prog = (kilnRig.sparkSeeds[i * 3] + sparkOffset) % 1;
        const baseAngle = kilnRig.sparkSeeds[i * 3 + 1] + prog * 4.2;
        const radial = kilnRig.sparkSeeds[i * 3 + 2] * (0.4 + prog * 0.9);
        kilnRig.sparkPosAttr.setXYZ(
          i,
          -prog * sparkLen,
          Math.cos(baseAngle) * radial,
          Math.sin(baseAngle) * radial,
        );
      }
      kilnRig.sparkPosAttr.needsUpdate = true;

      const hasFrozenContinuous = curPackets.some((p) => !p.is_sampled_hold && p.status === "FROZEN");
      const isLocked = curBlocked || hasFrozenContinuous;
      kilnRig.lockHaloGroup.visible = isLocked;
      if (isLocked) {
        const lockPulse = 0.5 + 0.5 * Math.sin(elapsed * 5.8);
        const haloScale = 0.97 + lockPulse * 0.1;
        kilnRig.lockHaloGroup.scale.setScalar(haloScale);
        kilnRig.lockHaloGroup.rotation.z = elapsed * 0.7;
        for (const lm of kilnRig.lockHaloMats) {
          lm.emissiveIntensity = 1.2 + lockPulse * 1.5;
        }
        kilnRig.lockLight.intensity = 1.6 + lockPulse * 2.4;
      } else {
        kilnRig.lockLight.intensity = 0;
      }

      // 5. Assembly 4: Cooler Clinker Bed, Tertiary Air, Frozen Beacon, ORC Skids & 110 kV Pylon
      const headFanOmega = 2.0 + norm(curProposed.head_fan_amps, 38, 84) * 7.5;
      for (const hf of coolerRig.headFans) {
        hf.rotation.z -= dt * headFanOmega;
      }

      const freeLimeBad = curState.free_lime_pct > 1.85 || curState.free_lime_pct === 0;
      if (freeLimeBad) {
        const warnPulse = 0.5 + 0.5 * Math.sin(elapsed * 4.5);
        coolerRig.clinkerBedMat.color.setHex(0xf97316);
        coolerRig.clinkerBedMat.emissive.setHex(0xef4444);
        coolerRig.clinkerBedMat.emissiveIntensity = 0.9 + warnPulse * 0.85;
        coolerRig.coolerTrimMat.color.setHex(0xef4444);
        coolerRig.coolerTrimMat.emissive.setHex(0xef4444);
        coolerRig.coolerLight.color.setHex(0xef4444);
        coolerRig.coolerLight.intensity = 1.6 + warnPulse * 1.1;
      } else {
        coolerRig.clinkerBedMat.color.setHex(0x34d399);
        coolerRig.clinkerBedMat.emissive.setHex(0x10b981);
        coolerRig.clinkerBedMat.emissiveIntensity = 0.82;
        coolerRig.coolerTrimMat.color.setHex(0x10b981);
        coolerRig.coolerTrimMat.emissive.setHex(0x10b981);
        coolerRig.coolerLight.color.setHex(0x10b981);
        coolerRig.coolerLight.intensity = 1.35;
      }

      const tertNorm = norm(curState.tertiary_air_temp_c, 760, 1100);
      coolerRig.tertiaryDuctMat.emissiveIntensity = 0.2 + tertNorm * 0.65;

      const secPacket = curPackets.find((p) => p.semantic_id === "secondary_air_temp_c");
      const secFrozen = Boolean(secPacket && secPacket.status === "FROZEN");
      coolerRig.frozenBeaconGroup.visible = secFrozen;
      if (secFrozen) {
        const freezePulse = 0.5 + 0.5 * Math.sin(elapsed * 6.5);
        coolerRig.frozenBeaconGroup.rotation.y = elapsed * 1.8;
        coolerRig.frozenBeaconGroup.position.y = 3.6 + Math.sin(elapsed * 3.2) * 0.14;
        coolerRig.frozenRing.scale.setScalar(0.92 + freezePulse * 0.25);
        coolerRig.frozenCyanMat.emissiveIntensity = 1.1 + freezePulse * 1.2;
        coolerRig.frozenRedMat.emissiveIntensity = 1.1 + (1 - freezePulse) * 1.2;
        coolerRig.frozenLight.color.setHex(freezePulse > 0.5 ? 0x22d3ee : 0xef4444);
        coolerRig.frozenLight.intensity = 1.6 + freezePulse * 1.2;
      } else {
        coolerRig.frozenLight.intensity = 0;
      }

      const orcNorm = norm(curState.orc_waste_heat_mw, 0.2, 1.3);
      for (const om of coolerRig.orcTrimMats) {
        om.emissiveIntensity = 0.5 + orcNorm * 0.95;
      }

      // 110 kV Grid Pylon amber/cyan glow reflecting EPEX price
      const epexNorm = norm(curState.epex_price_eur_mwh, 45, 145);
      const gridColor = new THREE.Color(0x38bdf8).lerp(new THREE.Color(0xf59e0b), epexNorm);
      const gridPulse = 0.9 + 0.3 * Math.sin(elapsed * 3.2);
      coolerRig.pylonEnergyMat.color.copy(gridColor);
      coolerRig.pylonEnergyMat.emissive.copy(gridColor);
      coolerRig.pylonEnergyMat.emissiveIntensity = (0.95 + epexNorm * 0.75) * gridPulse;
      coolerRig.substationGlowMat.color.copy(gridColor);
      coolerRig.substationGlowMat.emissive.copy(gridColor);
      coolerRig.substationGlowMat.emissiveIntensity = 0.85 * gridPulse;

      renderer.render(scene, camera);

      // 6. Project 4 Floating HTML Unit Pins without React re-renders
      const width = stage.clientWidth || 720;
      const height = stage.clientHeight || 460;
      const yMin = curFullViewport ? 27 : 24;
      const yMax = curFullViewport ? 69 : 88;

      for (const uid of UNIT_IDS) {
        projVec.copy(UNIT_ANCHORS[uid]).project(camera);
        if (projVec.z > 1 || projVec.z < -1) {
          pinCoords[uid].visible = false;
          continue;
        }
        const rawX = (projVec.x * 0.5 + 0.5) * 100;
        const rawY = (-projVec.y * 0.5 + 0.5) * 100;
        pinCoords[uid] = {
          xPct: clamp(rawX, 11, 89),
          yPct: clamp(rawY, yMin, yMax),
          visible: true,
        };
      }

      // Gentle 2D pairwise repulsion pass so overlapping pins separate cleanly inside viewport
      const minSepX = (164 / Math.max(320, width)) * 100;
      const minSepY = (54 / Math.max(260, height)) * 100;
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < UNIT_IDS.length; i++) {
          const a = pinCoords[UNIT_IDS[i]];
          if (!a.visible) continue;
          for (let j = i + 1; j < UNIT_IDS.length; j++) {
            const b = pinCoords[UNIT_IDS[j]];
            if (!b.visible) continue;
            const dx = b.xPct - a.xPct;
            const dy = b.yPct - a.yPct;
            if (Math.abs(dx) < minSepX && Math.abs(dy) < minSepY) {
              const pushY = (minSepY - Math.abs(dy)) * 0.52;
              if (dy >= 0) {
                a.yPct = clamp(a.yPct - pushY, yMin, yMax);
                b.yPct = clamp(b.yPct + pushY, yMin, yMax);
              } else {
                a.yPct = clamp(a.yPct + pushY, yMin, yMax);
                b.yPct = clamp(b.yPct - pushY, yMin, yMax);
              }
            }
          }
        }
      }

      for (const uid of UNIT_IDS) {
        const el = pinRefs.current[uid];
        if (!el) continue;
        const c = pinCoords[uid];
        if (!c.visible) {
          el.style.opacity = "0";
          el.style.pointerEvents = "none";
        } else {
          el.style.left = `${c.xPct.toFixed(2)}%`;
          el.style.top = `${c.yPct.toFixed(2)}%`;
          el.style.opacity = "1";
          el.style.pointerEvents = "auto";
        }
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointerup", onPointerUp);
      controls.removeEventListener("start", onControlStart);
      controls.dispose();

      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            for (const m of obj.material) m.dispose();
          } else {
            obj.material.dispose();
          }
        }
      });
      glowSprite?.dispose();
      renderer.dispose();
      cameraRef.current = null;
      controlsRef.current = null;
    };
  }, [handleSelectUnitAndFocus]);

  if (webglFailed) {
    return (
      <div className="scene-3d-fallback">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 8,
            flexWrap: "wrap",
          }}
        >
          <span className="pill pill-amber">WebGL Unavailable · 2D SCADA Synoptic Fallback</span>
          <span className="mono" style={{ fontSize: 11, color: "#8b9bb4" }}>
            Row #{state.scada_row_idx} ({state.scada_timestamp})
          </span>
        </div>
        <SynopticFlow state={state} proposed={proposed} otPackets={otPackets} />
      </div>
    );
  }

  const fmtActuator = (cur: number, prop: number, unit: string, decimals = 1) => {
    const changed = Math.abs(prop - cur) >= 0.05;
    if (!changed) return `${cur.toFixed(decimals)} ${unit}`;
    return `${cur.toFixed(decimals)} → ${prop.toFixed(decimals)} ${unit}`;
  };

  const pinCardStyle = (uid: UnitId, alert = false, warn = false): React.CSSProperties => {
    const isSelected = selectedUnit === uid;
    let borderColor = "rgba(56, 189, 248, 0.35)";
    let boxShadow = "0 4px 14px rgba(2, 6, 14, 0.72)";
    if (alert) {
      borderColor = "rgba(239, 68, 68, 0.85)";
      boxShadow = "0 0 16px rgba(239, 68, 68, 0.35), 0 4px 14px rgba(2, 6, 14, 0.8)";
    } else if (warn) {
      borderColor = "rgba(245, 158, 11, 0.75)";
    }
    if (isSelected) {
      borderColor = "#38bdf8";
      boxShadow = "0 0 18px rgba(56, 189, 248, 0.45), 0 4px 14px rgba(2, 6, 14, 0.85)";
    }
    return {
      position: "absolute",
      left: "50%",
      top: "50%",
      transform: "translate(-50%, -50%)",
      opacity: 0,
      pointerEvents: "none",
      zIndex: isSelected ? 14 : 10,
      background: "rgba(9, 15, 25, 0.88)",
      backdropFilter: "blur(6px)",
      border: `1px solid ${borderColor}`,
      borderRadius: 7,
      padding: "5px 8px",
      color: "#e6edf7",
      textAlign: "left",
      cursor: "pointer",
      minWidth: 148,
      maxWidth: 192,
      boxShadow,
      transition: "border-color 0.15s ease, box-shadow 0.15s ease",
    };
  };

  const activeUnit: UnitId | null =
    selectedUnit && UNIT_IDS.includes(selectedUnit as UnitId) ? (selectedUnit as UnitId) : null;

  const limitOrDefault = (key: keyof Actuators, dMin: number, dMax: number, dUnit: string) => {
    const s = setpointLimits?.[key];
    return {
      min: s ? s.hard_min : dMin,
      max: s ? s.hard_max : dMax,
      unit: s ? s.eng_unit : dUnit,
    };
  };

  const dockConfig = (() => {
    if (!activeUnit || !onSliderChange) return null;
    if (activeUnit === "PREHEATER-C2-C4") {
      const feedL = limitOrDefault("kiln_feed_tph", 310, 440, "t/h");
      return {
        title: "1. Preheater Tower",
        metrics: [`C4A ${state.c4a_outlet_temp_c.toFixed(0)}°C`, `Feed ${state.actuators.kiln_feed_tph.toFixed(0)} t/h`],
        sliders: [
          {
            key: "kiln_feed_tph" as keyof Actuators,
            label: "Raw Meal Feed",
            min: feedL.min,
            max: feedL.max,
            step: 1,
            unit: feedL.unit,
            cur: state.actuators.kiln_feed_tph,
            val: proposed.kiln_feed_tph,
          },
        ],
      };
    }
    if (activeUnit === "CALCINER-01") {
      const coalL = limitOrDefault("calciner_coal_tph", 10, 21.5, "t/h");
      const tailL = limitOrDefault("tail_fan_amps", 60, 110, "A");
      return {
        title: "2. Calciner & Exhaust",
        metrics: [`Draft ${state.kiln_hood_draft_pa.toFixed(0)} Pa`, `Tail ${state.actuators.tail_fan_amps.toFixed(1)} A`],
        sliders: [
          {
            key: "calciner_coal_tph" as keyof Actuators,
            label: "Calciner Coal",
            min: coalL.min,
            max: coalL.max,
            step: 0.1,
            unit: coalL.unit,
            cur: state.actuators.calciner_coal_tph,
            val: proposed.calciner_coal_tph,
          },
          {
            key: "tail_fan_amps" as keyof Actuators,
            label: "Tail ID Fan",
            min: tailL.min,
            max: tailL.max,
            step: 0.5,
            unit: tailL.unit,
            cur: state.actuators.tail_fan_amps,
            val: proposed.tail_fan_amps,
          },
        ],
      };
    }
    if (activeUnit === "KILN-01") {
      const coalL = limitOrDefault("calciner_coal_tph", 10, 21.5, "t/h");
      return {
        title: "3. Rotary Kiln",
        metrics: [`Inlet ${state.kiln_inlet_temp_c.toFixed(0)}°C`, `Drive ${state.kiln_drive_amps.toFixed(0)} A`],
        sliders: [
          {
            key: "calciner_coal_tph" as keyof Actuators,
            label: "Calciner Coal",
            min: coalL.min,
            max: coalL.max,
            step: 0.1,
            unit: coalL.unit,
            cur: state.actuators.calciner_coal_tph,
            val: proposed.calciner_coal_tph,
          },
        ],
      };
    }
    const headL = limitOrDefault("head_fan_amps", 35, 90, "A");
    return {
      title: "4. Cooler & Clinker",
      metrics: [`f-CaO ${state.free_lime_pct.toFixed(2)}%`, `Hot Air ${state.secondary_air_temp_c.toFixed(0)}°C`],
      sliders: [
        {
          key: "head_fan_amps" as keyof Actuators,
          label: "Head Fan",
          min: headL.min,
          max: headL.max,
          step: 0.5,
          unit: headL.unit,
          cur: state.actuators.head_fan_amps,
          val: proposed.head_fan_amps,
        },
      ],
    };
  })();

  const statusTagBadge = (uid: UnitId, badgeText?: string, level?: "alert" | "warn" | "ok") => {
    if (!badgeText) return null;
    const bg =
      level === "alert"
        ? "rgba(239, 68, 68, 0.24)"
        : level === "warn"
        ? "rgba(245, 158, 11, 0.22)"
        : "rgba(16, 185, 129, 0.2)";
    const color = level === "alert" ? "#fca5a5" : level === "warn" ? "#fde68a" : "#6ee7b7";
    const border =
      level === "alert"
        ? "rgba(239, 68, 68, 0.65)"
        : level === "warn"
        ? "rgba(245, 158, 11, 0.6)"
        : "rgba(16, 185, 129, 0.55)";
    return (
      <span
        data-unit-badge={uid}
        style={{
          background: bg,
          color,
          border: `1px solid ${border}`,
          borderRadius: 4,
          padding: "0px 4px",
          fontSize: 9,
          fontWeight: 800,
          whiteSpace: "nowrap",
        }}
      >
        {badgeText}
      </span>
    );
  };

  return (
    <div
      ref={containerRef}
      className={`scene-3d-wrap ${fullViewport ? "scene-full-viewport" : ""} ${dockConfig && viewMode !== "2d" && !hideBuiltInDock ? "scene-has-dock" : ""}`}
      style={{
        position: "relative",
        width: "100%",
        background: "#070b12",
        borderRadius: fullViewport ? 12 : 9,
        border: "1px solid #1e2b3e",
        overflow: "hidden",
        userSelect: "none",
      }}
    >
      {/* Top HUD Slot + Camera Toolbar */}
      <div className={fullViewport ? "scene-hud-top-band" : "scene-3d-toolbar-band"}>
        {topHud && <div className="hud-top-left">{topHud}</div>}

        <div className="hud-toolbar-right">
          <div className="hud-camera-pills">
            {CAMERA_PRESETS.map((preset) => {
              const active = viewMode === "3d" && activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    if (viewMode === "2d" && onToggleViewMode) onToggleViewMode();
                    startCameraGlide(preset, preset.id);
                  }}
                  className={`hud-ctrl-btn mono ${active ? "active" : ""}`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="hud-tool-actions">
            {extraToolbarControls}
            {onToggleViewMode && (
              <button
                type="button"
                onClick={onToggleViewMode}
                className={`hud-ctrl-btn mono ${viewMode === "2d" ? "active" : ""}`}
              >
                {viewMode === "2d" ? "3D View" : "2D Flow"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setAutoOrbit((prev) => !prev)}
              aria-pressed={autoOrbit}
              className={`hud-ctrl-btn mono ${autoOrbit ? "orbit-on" : ""}`}
            >
              {autoOrbit ? "Orbit ON" : "Orbit"}
            </button>
          </div>
        </div>
      </div>

      {/* Interactive WebGL Stage + Projected Pins + 2D Synoptic Overlay */}
      <div ref={stageRef} className="scene-canvas-stage">
        <canvas
          ref={canvasRef}
          aria-label="Interactive 3D Cement Plant Pyroprocessing Digital Twin"
          style={{ width: "100%", height: "100%", display: "block", cursor: "grab" }}
        />

        {viewMode === "2d" && (
          <div className="scene-2d-overlay">
            <SynopticFlow state={state} proposed={proposed} otPackets={otPackets} />
          </div>
        )}

        {/* Compact Projected Floating Unit Pins */}
        {viewMode !== "2d" && (
          <>
            <button
              ref={(el) => {
                pinRefs.current["PREHEATER-C2-C4"] = el;
              }}
              type="button"
              onClick={() => handleSelectUnitAndFocus("PREHEATER-C2-C4")}
              className="scene-pin"
              style={pinCardStyle(
                "PREHEATER-C2-C4",
                unitStatuses?.["PREHEATER-C2-C4"]?.level === "alert",
                unitStatuses?.["PREHEATER-C2-C4"]?.level === "warn",
              )}
            >
              <div className="mono pin-head-row" style={{ color: "#7dd3fc" }}>
                <span>1. Preheater</span>
                {statusTagBadge(
                  "PREHEATER-C2-C4",
                  unitStatuses?.["PREHEATER-C2-C4"]?.badge,
                  unitStatuses?.["PREHEATER-C2-C4"]?.level,
                )}
              </div>
              <div className="mono pin-sub-row">
                Feed{" "}
                <strong style={{ color: "#e2e8f0" }}>
                  {fmtActuator(state.actuators.kiln_feed_tph, proposed.kiln_feed_tph, "t/h", 0)}
                </strong>{" "}
                · C4A <span style={{ color: "#fdba74" }}>{state.c4a_outlet_temp_c.toFixed(0)}°</span>
              </div>
            </button>

            <button
              ref={(el) => {
                pinRefs.current["CALCINER-01"] = el;
              }}
              type="button"
              onClick={() => handleSelectUnitAndFocus("CALCINER-01")}
              className="scene-pin"
              style={pinCardStyle(
                "CALCINER-01",
                pinSummary.draftHigh || unitStatuses?.["CALCINER-01"]?.level === "alert",
                unitStatuses?.["CALCINER-01"]?.level === "warn" || state.kiln_hood_draft_pa > -180,
              )}
            >
              <div className="mono pin-head-row" style={{ color: "#fbbf24" }}>
                <span>2. Calciner</span>
                {statusTagBadge(
                  "CALCINER-01",
                  unitStatuses?.["CALCINER-01"]?.badge,
                  unitStatuses?.["CALCINER-01"]?.level,
                )}
              </div>
              <div className="mono pin-sub-row">
                Coal{" "}
                <strong style={{ color: "#e2e8f0" }}>
                  {fmtActuator(state.actuators.calciner_coal_tph, proposed.calciner_coal_tph, "t/h", 1)}
                </strong>
              </div>
              {typeof projectedThermalGjT === "number" && Number.isFinite(projectedThermalGjT) && (
                <div className="mono pin-sub-row" style={{ color: "#6ee7b7" }}>
                  Heat {projectedThermalGjT.toFixed(2)} GJ/t
                </div>
              )}
            </button>

            <button
              ref={(el) => {
                pinRefs.current["KILN-01"] = el;
              }}
              type="button"
              onClick={() => handleSelectUnitAndFocus("KILN-01")}
              className="scene-pin"
              style={pinCardStyle(
                "KILN-01",
                pinSummary.isLocked || unitStatuses?.["KILN-01"]?.level === "alert",
                unitStatuses?.["KILN-01"]?.level === "warn",
              )}
            >
              <div className="mono pin-head-row" style={{ color: "#fb923c" }}>
                <span>3. Kiln</span>
                {pinSummary.isLocked
                  ? statusTagBadge("KILN-01", "LOCKED", "alert")
                  : statusTagBadge(
                      "KILN-01",
                      unitStatuses?.["KILN-01"]?.badge,
                      unitStatuses?.["KILN-01"]?.level,
                    )}
              </div>
              <div className="mono pin-sub-row">
                Inlet <strong style={{ color: "#fdba74" }}>{state.kiln_inlet_temp_c.toFixed(0)}°</strong> ·{" "}
                {state.kiln_drive_amps.toFixed(0)} A
              </div>
            </button>

            <button
              ref={(el) => {
                pinRefs.current["COOLER-ORC-01"] = el;
              }}
              type="button"
              onClick={() => handleSelectUnitAndFocus("COOLER-ORC-01")}
              className="scene-pin"
              style={pinCardStyle(
                "COOLER-ORC-01",
                pinSummary.secFrozen ||
                  pinSummary.freeLimeBad ||
                  unitStatuses?.["COOLER-ORC-01"]?.level === "alert",
                unitStatuses?.["COOLER-ORC-01"]?.level === "warn",
              )}
            >
              <div className="mono pin-head-row" style={{ color: "#34d399" }}>
                <span>4. Cooler</span>
                {pinSummary.secFrozen
                  ? statusTagBadge("COOLER-ORC-01", "FROZEN", "alert")
                  : statusTagBadge(
                      "COOLER-ORC-01",
                      unitStatuses?.["COOLER-ORC-01"]?.badge,
                      unitStatuses?.["COOLER-ORC-01"]?.level,
                    )}
              </div>
              <div className="mono pin-sub-row">
                f-CaO{" "}
                <strong style={{ color: pinSummary.freeLimeBad ? "#f87171" : "#6ee7b7" }}>
                  {state.free_lime_pct === 0 ||
                  otPackets.some((p) => p.semantic_id === "free_lime_pct" && p.status === "DROPOUT")
                    ? "—"
                    : `${state.free_lime_pct.toFixed(2)}%`}
                </strong>{" "}
                · Hot {state.secondary_air_temp_c.toFixed(0)}°
              </div>
            </button>
          </>
        )}
      </div>

      {/* Floating Glass Drawer (Trends, Impact & Q&A inside 3D view) */}
      {overlayDrawer}

      {/* Unified Bottom Spatial Command HUD OR Legacy Built-In Dock */}
      {bottomHud ? (
        <div className="hud-bottom-dock">{bottomHud}</div>
      ) : (
        dockConfig &&
        !hideBuiltInDock &&
        viewMode !== "2d" && (
          <div className="scene-adapt-dock" role="region" aria-label="On-scene actuator adapt controls">
            <div className="scene-adapt-head">
              <div className="scene-adapt-title-row">
                <strong className="mono">{dockConfig.title}</strong>
                {dockConfig.metrics.map((m) => (
                  <span key={m} className="scene-dock-chip mono num">
                    {m}
                  </span>
                ))}
                <span className={`scene-dock-guard mono ${guardrailOk ? "ok" : "bad"}`}>
                  {guardrailOk ? "7/7 SAFE" : "BLOCKED"}
                </span>
              </div>
              <div className="scene-adapt-actions">
                {onResetToAi && (
                  <button
                    type="button"
                    className="scene-dock-btn primary"
                    onClick={onResetToAi}
                  >
                    AI Target
                  </button>
                )}
                {onResetToCurrent && (
                  <button
                    type="button"
                    className="scene-dock-btn"
                    onClick={onResetToCurrent}
                  >
                    Baseline
                  </button>
                )}
                {onSelectUnit && (
                  <button
                    type="button"
                    className="scene-dock-btn"
                    aria-label="Close unit overlay"
                    onClick={() => {
                      onSelectUnit("");
                      startCameraGlide(CAMERA_PRESETS[0], "full");
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>

            <div className="scene-adapt-sliders">
              {dockConfig.sliders.map((sl) => {
                const delta = sl.val - sl.cur;
                const changed = Math.abs(delta) >= 0.05;
                return (
                  <label key={sl.key} className="scene-dock-slider">
                    <span className="scene-dock-slider-meta mono num">
                      <span>{sl.label}</span>
                      <strong style={{ color: changed ? "#38bdf8" : "#e2e8f0" }}>
                        {sl.cur.toFixed(1)}
                        {changed ? ` → ${sl.val.toFixed(1)}` : ""} {sl.unit}
                      </strong>
                    </span>
                    <input
                      type="range"
                      min={sl.min}
                      max={sl.max}
                      step={sl.step}
                      value={sl.val}
                      aria-label={`Scene adapt ${sl.label}`}
                      onChange={(e) => onSliderChange?.(sl.key, parseFloat(e.target.value))}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        )
      )}
    </div>
  );
};

export default Kiln3DScene;
