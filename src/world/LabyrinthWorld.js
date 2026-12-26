import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  generateMazeGrid,
  bfsDistances,
  reconstructPath,
  pickSealCells,
  buildMergedMazeGeometry,
} from './MazeGenerator.js';

export const WORLD_SCALE = 1.6;
export const CELL_SIZE = (20.0 / 12.0) * WORLD_SCALE; // 2.6667m
export const WALL_THICKNESS = 0.2 * WORLD_SCALE; // 0.32m
export const WALL_HALF = WALL_THICKNESS * 0.5; // 0.16m
export const WALL_HEIGHT = 3.0 * WORLD_SCALE; // 4.8m

/**
 * Manages the 3D labyrinth across all 3 levels.
 * Level 1 uses the exact unmodified labyrinth.glb corridor mesh.
 * Levels 2 & 3 preserve the labyrinth.glb textures, signs, and arena styling
 * while mounting algorithmically harder, merged-geometry mazes and Seal Runes.
 */
export class LabyrinthWorld {
  constructor(scene) {
    this.scene = scene;
    this.glbScene = null;
    this.glbWallBoxes = [];
    this.glbNavGrid = null;
    this.wallMeshes = [];

    this.originalTextures = { ground: null, walls: null, signs: null };
    this.tiledWallMat = null;
    this.tiledFloorMat = null;
    this.signMeshes = [];

    this.levelGroup = null;
    this.currentLevel = null;
    this.gridCols = 12;
    this.gridRows = 12;
    this.bounds = { minX: -16, maxX: 16, minZ: -16, maxZ: 16 };
    this.cellSize = CELL_SIZE;
    this.navGrid = [];
    this.visitedCells = new Set();

    this.startCell = { r: 0, c: 5 };
    this.exitCell = { r: 11, c: 6 };
    this.startPosition = new THREE.Vector3();
    this.startYaw = 0;
    this.exitPosition = new THREE.Vector3();
    this.exitTriggerRadius = 1.35;

    this.extraColliders = [];
    this.checkpoints = [];
    this.seals = [];
    this.activeRespawn = null;
    this.torchLights = [];
    this.exitPortalGroup = null;
    this.portalRing = null;
    this.portalRingMat = null;
    this.portalBeamMat = null;
    this.exitLockBarrier = null;
    this.ambientParticles = null;
    this.burstParticles = [];
    this.skyMat = null;

    // Reusable scratch vectors for O(1) per-frame updates
    this._scratchPos = new THREE.Vector3();
  }

  /** Loads labyrinth.glb once and builds reusable arena backdrop & tiled materials. */
  async loadAssets(onProgress) {
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load(
        '/modal/home/labyrinth.glb',
        resolve,
        (xhr) => {
          if (xhr.total > 0 && onProgress) {
            onProgress(xhr.loaded / xhr.total);
          }
        },
        reject
      );
    });

    this.glbScene = gltf.scene;
    this.glbScene.scale.setScalar(WORLD_SCALE);
    this.glbScene.updateMatrixWorld(true);

    this._upgradeOriginalGlbMaterials();
    this._extractOriginalGlbGeometryData();
    this._createSeamlessMaterialsFromGlb();
    this._buildStaticBackdrop();
    this._buildAmbientParticles();

    return this;
  }

  _upgradeOriginalGlbMaterials() {
    this.glbScene.traverse((obj) => {
      if (!obj.isMesh) return;
      const oldMat = obj.material;
      const matName = (oldMat?.name || '').toLowerCase();

      if (oldMat?.map) {
        oldMat.map.colorSpace = THREE.SRGBColorSpace;
        oldMat.map.anisotropy = 8;
      }

      if (matName.includes('wall')) {
        this.originalTextures.walls = oldMat.map || null;
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.material = new THREE.MeshStandardMaterial({
          map: oldMat.map || null,
          bumpMap: oldMat.map || null,
          bumpScale: 0.045,
          roughness: 0.84,
          metalness: 0.08,
          side: THREE.DoubleSide,
        });
      } else if (matName.includes('ground')) {
        this.originalTextures.ground = oldMat.map || null;
        obj.castShadow = false;
        obj.receiveShadow = true;
        obj.material = new THREE.MeshStandardMaterial({
          map: oldMat.map || null,
          bumpMap: oldMat.map || null,
          bumpScale: 0.02,
          roughness: 0.86,
          metalness: 0.06,
          side: THREE.DoubleSide,
        });
      } else if (matName.includes('sign')) {
        this.originalTextures.signs = oldMat.map || null;
        this.signMeshes.push(obj);
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.material = new THREE.MeshStandardMaterial({
          map: oldMat.map || null,
          emissiveMap: oldMat.map || null,
          emissive: new THREE.Color(0xffe6b3),
          emissiveIntensity: 0.42,
          roughness: 0.42,
          metalness: 0.18,
          side: THREE.DoubleSide,
        });
      } else {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
  }

  _extractOriginalGlbGeometryData() {
    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const wallBoxes = [];

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    this.glbScene.traverse((mesh) => {
      if (!mesh.isMesh) return;
      const matName = (mesh.material?.name || '').toLowerCase();
      // Identify walls mesh by bounding height (~4.8m) if material was replaced
      const box = new THREE.Box3().setFromObject(mesh);
      const isWalls = matName.includes('wall') || (box.max.y > 4.0 && box.min.y < 0.2 && box.max.y < 5.2);
      if (!isWalls) return;

      this.glbWallsMesh = mesh;
      const pos = mesh.geometry.attributes.position;
      const idx = mesh.geometry.index;
      const matrix = mesh.matrixWorld;
      const triCount = idx ? idx.count / 3 : pos.count / 3;

      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

        v0.fromBufferAttribute(pos, i0).applyMatrix4(matrix);
        v1.fromBufferAttribute(pos, i1).applyMatrix4(matrix);
        v2.fromBufferAttribute(pos, i2).applyMatrix4(matrix);

        minX = Math.min(minX, v0.x, v1.x, v2.x);
        maxX = Math.max(maxX, v0.x, v1.x, v2.x);
        minZ = Math.min(minZ, v0.z, v1.z, v2.z);
        maxZ = Math.max(maxZ, v0.z, v1.z, v2.z);

        const yMin = Math.min(v0.y, v1.y, v2.y);
        const yMax = Math.max(v0.y, v1.y, v2.y);
        if (yMin < 3.2 && yMax > 0.35) {
          const bMinX = Math.min(v0.x, v1.x, v2.x);
          const bMaxX = Math.max(v0.x, v1.x, v2.x);
          const bMinZ = Math.min(v0.z, v1.z, v2.z);
          const bMaxZ = Math.max(v0.z, v1.z, v2.z);
          if (bMaxX - bMinX > 0.02 || bMaxZ - bMinZ > 0.02) {
            wallBoxes.push({ minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ });
          }
        }
      }
    });

    this.glbBounds = {
      minX: minX + WALL_HALF,
      maxX: maxX - WALL_HALF,
      minZ: minZ + WALL_HALF,
      maxZ: maxZ - WALL_HALF,
    };
    const cellSz = (this.glbBounds.maxX - this.glbBounds.minX) / 12;

    const probeTol = 0.15 * WORLD_SCALE;
    const minSpan = 0.22 * WORLD_SCALE;
    const hasWallAt = (x, z) => {
      for (let i = 0; i < wallBoxes.length; i++) {
        const b = wallBoxes[i];
        if (
          b.minX <= x + probeTol &&
          b.maxX >= x - probeTol &&
          b.minZ <= z + probeTol &&
          b.maxZ >= z - probeTol
        ) {
          if (
            (b.maxX - b.minX > minSpan && b.minX <= x && x <= b.maxX) ||
            (b.maxZ - b.minZ > minSpan && b.minZ <= z && z <= b.maxZ)
          ) {
            return true;
          }
        }
      }
      return false;
    };

    const nav = [];
    for (let r = 0; r < 12; r++) {
      const rowArr = [];
      const zTop = this.glbBounds.minZ + r * cellSz;
      const zBot = zTop + cellSz;
      const zMid = (zTop + zBot) * 0.5;
      for (let c = 0; c < 12; c++) {
        const xLeft = this.glbBounds.minX + c * cellSz;
        const xRight = xLeft + cellSz;
        const xMid = (xLeft + xRight) * 0.5;
        rowArr.push({
          n: hasWallAt(xMid, zTop),
          s: hasWallAt(xMid, zBot),
          w: hasWallAt(xLeft, zMid),
          e: hasWallAt(xRight, zMid),
        });
      }
      nav.push(rowArr);
    }
    this.glbNavGrid = nav;
  }

  /**
   * Extracts clean tileable stone-brick and stone-floor textures directly from
   * labyrinth.glb's embedded maps so Levels 2 & 3 share the exact visual DNA
   * without Level 1's baked shadow artifacts.
   */
  _createSeamlessMaterialsFromGlb() {
    const makeMirroredTile = (img, sx, sy, sw, sh, tint = null) => {
      if (!img) return null;
      const size = 256;
      const half = size / 2;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');

      // 2x2 mirrored blit ensures zero hard UV seams on RepeatWrapping
      for (let my = 0; my < 2; my++) {
        for (let mx = 0; mx < 2; mx++) {
          ctx.save();
          ctx.translate(mx * half + (mx ? half : 0), my * half + (my ? half : 0));
          ctx.scale(mx ? -1 : 1, my ? -1 : 1);
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, half, half);
          ctx.restore();
        }
      }

      if (tint) {
        ctx.fillStyle = tint;
        ctx.fillRect(0, 0, size, size);
      }

      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      return tex;
    };

    const wallImg = this.originalTextures.walls?.image;
    const floorImg = this.originalTextures.ground?.image;

    // Clean stone-brick strip in top-left of lab_img_2.jpg (1024x1024)
    const brickTex = makeMirroredTile(wallImg, 10, 20, 48, 180);
    this.tiledWallMat = new THREE.MeshStandardMaterial({
      color: 0x6b6f7c,
      map: brickTex,
      bumpMap: brickTex,
      bumpScale: 0.06,
      roughness: 0.9,
      metalness: 0.1,
    });

    // Clean light tiled marble patch in top-left corridor of lab_img_0.jpg
    const floorTex = makeMirroredTile(floorImg, 24, 24, 64, 64);
    if (floorTex) floorTex.repeat.set(14, 14);
    this.tiledFloorMat = new THREE.MeshStandardMaterial({
      color: 0x686e7a,
      map: floorTex,
      bumpMap: floorTex,
      bumpScale: 0.03,
      roughness: 0.88,
      metalness: 0.08,
    });
  }

  _buildStaticBackdrop() {
    const outerFloorGeo = new THREE.PlaneGeometry(160, 160);
    const outerFloorMat = new THREE.MeshStandardMaterial({
      color: 0x10141d,
      roughness: 0.94,
      metalness: 0.05,
    });
    const outerFloor = new THREE.Mesh(outerFloorGeo, outerFloorMat);
    outerFloor.rotation.x = -Math.PI / 2;
    outerFloor.position.y = -0.05;
    outerFloor.receiveShadow = true;
    this.scene.add(outerFloor);

    const skyGeo = new THREE.SphereGeometry(110, 32, 20);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x060b16) },
        horizonColor: { value: new THREE.Color(0x1a2639) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        varying vec3 vWorldPos;
        void main() {
          float h = clamp(normalize(vWorldPos).y, 0.0, 1.0);
          gl_FragColor = vec4(mix(horizonColor, topColor, pow(h, 0.55)), 1.0);
        }
      `,
    });
    this.scene.add(new THREE.Mesh(skyGeo, this.skyMat));
  }

  _buildAmbientParticles() {
    const count = 280;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 40;
      positions[i * 3 + 1] = 0.4 + Math.random() * 4.6;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 40;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0x9fa8c4,
      size: 0.075,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ambientParticles = new THREE.Points(geo, mat);
    this.scene.add(this.ambientParticles);
  }

  /** Clears the active level's meshes/lights and mounts the requested level config. */
  loadLevel(levelConfig, lightingRefs = null) {
    this._clearCurrentLevel();
    this.currentLevel = levelConfig;

    // Apply atmospheric palette for this level
    if (this.scene.fog) {
      this.scene.fog.color.setHex(levelConfig.fogColor);
      this.scene.fog.density = levelConfig.fogDensity;
    }
    this.scene.background = new THREE.Color(levelConfig.fogColor);
    if (this.skyMat) {
      this.skyMat.uniforms.topColor.value.setHex(levelConfig.skyTop);
      this.skyMat.uniforms.horizonColor.value.setHex(levelConfig.skyHorizon);
    }
    if (lightingRefs?.sunLight) {
      lightingRefs.sunLight.color.setHex(levelConfig.sunColor);
      lightingRefs.sunLight.intensity = levelConfig.sunIntensity;
    }
    if (lightingRefs?.hemiLight) {
      lightingRefs.hemiLight.intensity = levelConfig.hemiIntensity;
    }

    // Apply dark weathered horror tint to stone materials
    const stoneTint = levelConfig.stoneTint ?? 0x767c8a;
    if (this.tiledWallMat) this.tiledWallMat.color.setHex(stoneTint);
    if (this.tiledFloorMat) this.tiledFloorMat.color.setHex(stoneTint);
    if (this.glbScene) {
      this.glbScene.traverse((obj) => {
        if (!obj.isMesh || !obj.material) return;
        const isSign = this.signMeshes.includes(obj);
        if (!isSign && obj.material.color) {
          obj.material.color.setHex(stoneTint);
        }
      });
    }

    this.levelGroup = new THREE.Group();
    this.scene.add(this.levelGroup);

    this.gridRows = levelConfig.gridSize;
    this.gridCols = levelConfig.gridSize;
    this.cellSize = CELL_SIZE;

    if (levelConfig.mode === 'glb') {
      this.bounds = { ...this.glbBounds };
      this.navGrid = this.glbNavGrid.map((row) => row.map((c) => ({ ...c })));
      this.levelGroup.add(this.glbScene);
      this.wallMeshes = this.glbWallsMesh ? [this.glbWallsMesh] : [];
      this.startCell = { r: 0, c: 5 };
      this.exitCell = { r: 11, c: 6 };
      for (let c = 0; c < this.gridCols; c++) {
        if (!this.navGrid[0][c].n) this.startCell = { r: 0, c };
        if (!this.navGrid[this.gridRows - 1][c].s) this.exitCell = { r: this.gridRows - 1, c };
      }
    } else {
      const totalSpan = this.gridCols * this.cellSize;
      const halfSpan = totalSpan * 0.5;
      this.bounds = {
        minX: -halfSpan,
        maxX: halfSpan,
        minZ: -halfSpan,
        maxZ: halfSpan,
      };
      const startCol = Math.floor(this.gridCols / 2) - 1;
      const exitCol = startCol + 1;
      this.startCell = { r: 0, c: startCol };
      this.exitCell = { r: this.gridRows - 1, c: exitCol };

      this.navGrid = generateMazeGrid({
        rows: this.gridRows,
        cols: this.gridCols,
        seed: levelConfig.seed,
        algorithm: levelConfig.algorithm,
        twistBias: levelConfig.twistBias,
        braidFraction: levelConfig.braidFraction,
        startCol,
        exitCol,
      });

      // Single merged wall mesh (1 draw call!)
      const mergedGeo = buildMergedMazeGeometry({
        grid: this.navGrid,
        minX: this.bounds.minX,
        minZ: this.bounds.minZ,
        cellSize: this.cellSize,
        wallHeight: WALL_HEIGHT,
        wallThickness: WALL_THICKNESS,
      });
      const wallMesh = new THREE.Mesh(mergedGeo, this.tiledWallMat);
      wallMesh.castShadow = true;
      wallMesh.receiveShadow = true;
      this.levelGroup.add(wallMesh);
      this.wallMeshes = [wallMesh];

      // Floor using tiled stone material from labyrinth.glb
      if (this.tiledFloorMat?.map) {
        this.tiledFloorMat.map.repeat.set(this.gridCols, this.gridRows);
      }
      const floorGeo = new THREE.PlaneGeometry(totalSpan + 1.4, totalSpan + 1.4);
      const floorMesh = new THREE.Mesh(floorGeo, this.tiledFloorMat);
      floorMesh.rotation.x = -Math.PI / 2;
      floorMesh.receiveShadow = true;
      this.levelGroup.add(floorMesh);

      // Reuse START & EXIT signs from labyrinth.glb aligned to north & south gates
      if (this.signMeshes.length > 0) {
        const signWrapper = new THREE.Group();
        signWrapper.scale.set(1, 1, this.gridCols / 12);
        const rotGroup = new THREE.Group();
        rotGroup.rotation.x = -Math.PI / 2;
        rotGroup.scale.setScalar(WORLD_SCALE);
        for (const origSign of this.signMeshes) {
          rotGroup.add(origSign.clone());
        }
        signWrapper.add(rotGroup);
        this.levelGroup.add(signWrapper);
      }
    }

    const startCenter = this.cellToWorld(this.startCell.r, this.startCell.c);
    this.startPosition.set(startCenter.x, 0, this.bounds.minZ + this.cellSize * 0.45);
    this.startYaw = 0;

    const exitCenter = this.cellToWorld(this.exitCell.r, this.exitCell.c);
    this.exitPosition.set(exitCenter.x, 0, this.bounds.maxZ + 0.85);

    this.extraColliders = [
      {
        minX: startCenter.x - this.cellSize,
        maxX: startCenter.x + this.cellSize,
        minZ: this.bounds.minZ - 0.6,
        maxZ: this.bounds.minZ - 0.05,
      },
    ];

    // Solve shortest path via BFS
    const { parent } = bfsDistances(this.navGrid, this.startCell);
    this.solutionPath = reconstructPath(parent, this.exitCell);

    this._buildStartAndExitMarkers();
    this._buildSealsAndCheckpoints(levelConfig);
    this.resetProgress();
  }

  _clearCurrentLevel() {
    if (this.levelGroup) {
      if (this.glbScene && this.glbScene.parent === this.levelGroup) {
        this.levelGroup.remove(this.glbScene);
      }
      this.levelGroup.traverse((obj) => {
        if (obj.isMesh && obj !== this.glbWallsMesh) {
          obj.geometry?.dispose?.();
          // Don't dispose shared tiledWallMat / tiledFloorMat / glb materials
          if (
            obj.material &&
            obj.material !== this.tiledWallMat &&
            obj.material !== this.tiledFloorMat &&
            !this.signMeshes.some((s) => s.material === obj.material)
          ) {
            obj.material.dispose?.();
          }
        }
      });
      this.scene.remove(this.levelGroup);
      this.levelGroup = null;
    }

    for (const b of this.burstParticles) {
      this.scene.remove(b.points);
      b.points.geometry.dispose();
      b.points.material.dispose();
    }
    this.burstParticles = [];
    this.torchLights = [];
    this.checkpoints = [];
    this.seals = [];
    this.wallMeshes = [];
  }

  _buildStartAndExitMarkers() {
    const startGatePos = new THREE.Vector3(
      this.startPosition.x,
      1.6,
      this.bounds.minZ - 0.15
    );
    const barrierGeo = new THREE.PlaneGeometry(this.cellSize * 0.88, 3.2);
    const barrierMat = new THREE.MeshBasicMaterial({
      color: 0xd9a148,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const barrier = new THREE.Mesh(barrierGeo, barrierMat);
    barrier.position.copy(startGatePos);
    this.levelGroup.add(barrier);

    const startLight = new THREE.PointLight(0xffb454, 4.5, 11, 1.6);
    startLight.position.set(this.startPosition.x, 3.4, this.bounds.minZ + 0.8);
    this.levelGroup.add(startLight);
    this.torchLights.push({ light: startLight, base: 4.5, phase: 0 });

    // Exit Escape Portal
    this.exitPortalGroup = new THREE.Group();
    this.exitPortalGroup.position.copy(this.exitPosition);

    const padGeo = new THREE.CylinderGeometry(1.45, 1.6, 0.14, 32);
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x262e3d,
      roughness: 0.4,
      metalness: 0.65,
    });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.y = 0.05;
    pad.receiveShadow = true;
    this.exitPortalGroup.add(pad);

    const ringGeo = new THREE.TorusGeometry(1.35, 0.08, 16, 48);
    this.portalRingMat = new THREE.MeshStandardMaterial({
      color: 0xffd98e,
      emissive: 0xffb347,
      emissiveIntensity: 1.6,
      roughness: 0.2,
      metalness: 0.8,
    });
    this.portalRing = new THREE.Mesh(ringGeo, this.portalRingMat);
    this.portalRing.position.y = 1.65;
    this.exitPortalGroup.add(this.portalRing);

    const beamGeo = new THREE.CylinderGeometry(0.95, 1.2, 14, 24, 1, true);
    this.portalBeamMat = new THREE.MeshBasicMaterial({
      color: 0xffcf70,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const beam = new THREE.Mesh(beamGeo, this.portalBeamMat);
    beam.position.y = 7.0;
    this.exitPortalGroup.add(beam);

    // Translucent lock barrier shown when Seals remain unbroken
    const lockGeo = new THREE.CircleGeometry(1.25, 32);
    const lockMat = new THREE.MeshBasicMaterial({
      color: 0xff3b5c,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.exitLockBarrier = new THREE.Mesh(lockGeo, lockMat);
    this.exitLockBarrier.position.y = 1.65;
    this.exitPortalGroup.add(this.exitLockBarrier);

    const exitLight = new THREE.PointLight(0xffcb66, 9, 18, 1.4);
    exitLight.position.set(0, 2.5, 0);
    this.exitPortalGroup.add(exitLight);
    this.exitLight = exitLight;
    this.torchLights.push({ light: exitLight, base: 9.0, phase: 2.1 });

    this.levelGroup.add(this.exitPortalGroup);
  }

  _buildSealsAndCheckpoints(levelConfig) {
    this.seals = [];
    this.checkpoints = [];

    // 1. Place Seal Runes (for Levels 2 & 3) at farthest dispersed wings
    const sealCells = pickSealCells(
      this.navGrid,
      this.startCell,
      this.exitCell,
      levelConfig.requiredSeals
    );
    const occupied = new Set(sealCells.map((c) => `${c.r},${c.c}`));

    sealCells.forEach((cell, idx) => {
      const worldPos = this.cellToWorld(cell.r, cell.c);
      const group = new THREE.Group();
      group.position.copy(worldPos);

      const discGeo = new THREE.RingGeometry(0.55, 0.85, 32);
      const discMat = new THREE.MeshBasicMaterial({
        color: 0xff4d6d,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.y = 0.025;
      group.add(disc);

      // Tall Seal Pillar Crystal (high above head height so player passes right under)
      const crystalGeo = new THREE.OctahedronGeometry(0.32, 0);
      const crystalMat = new THREE.MeshStandardMaterial({
        color: 0xff6b8b,
        emissive: 0xd61e4b,
        emissiveIntensity: 1.8,
        roughness: 0.15,
        metalness: 0.4,
      });
      const crystal = new THREE.Mesh(crystalGeo, crystalMat);
      crystal.position.y = 2.45;
      group.add(crystal);

      const sealBeamGeo = new THREE.CylinderGeometry(0.18, 0.42, 6.5, 16, 1, true);
      const sealBeamMat = new THREE.MeshBasicMaterial({
        color: 0xff4d6d,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const sealBeam = new THREE.Mesh(sealBeamGeo, sealBeamMat);
      sealBeam.position.y = 3.25;
      group.add(sealBeam);

      const sealLight = new THREE.PointLight(0xff4d6d, 5.5, 11, 1.5);
      sealLight.position.set(0, 2.45, 0);
      group.add(sealLight);

      this.levelGroup.add(group);

      this.seals.push({
        index: idx,
        cell,
        position: worldPos.clone(),
        respawnYaw: 0,
        radius: 1.0,
        activated: false,
        disc,
        discMat,
        crystal,
        crystalMat,
        sealBeamMat,
        light: sealLight,
      });
    });

    // 2. Place Runestone Checkpoints along the main solution path
    const path = this.solutionPath;
    const cpCount = levelConfig.checkpointCount || 0;
    for (let i = 0; i < cpCount; i++) {
      const frac = (i + 1) / (cpCount + 1);
      let cellIdx = Math.min(path.length - 2, Math.max(1, Math.floor(path.length * frac)));
      while (cellIdx < path.length - 1 && occupied.has(`${path[cellIdx].r},${path[cellIdx].c}`)) {
        cellIdx++;
      }
      const cell = path[cellIdx];
      if (occupied.has(`${cell.r},${cell.c}`)) continue;
      occupied.add(`${cell.r},${cell.c}`);

      const worldPos = this.cellToWorld(cell.r, cell.c);
      const group = new THREE.Group();
      group.position.copy(worldPos);

      const discGeo = new THREE.RingGeometry(0.45, 0.68, 32);
      const discMat = new THREE.MeshBasicMaterial({
        color: 0xe4b863,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.72,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.y = 0.02;
      group.add(disc);

      const crystalGeo = new THREE.OctahedronGeometry(0.24, 0);
      const crystalMat = new THREE.MeshStandardMaterial({
        color: 0xffd17a,
        emissive: 0xd98a26,
        emissiveIntensity: 1.4,
        roughness: 0.18,
        metalness: 0.35,
      });
      const crystal = new THREE.Mesh(crystalGeo, crystalMat);
      crystal.position.y = 2.35;
      group.add(crystal);

      const cpLight = new THREE.PointLight(0xffb54d, 3.8, 9.5, 1.7);
      cpLight.position.set(0, 2.35, 0);
      group.add(cpLight);

      this.levelGroup.add(group);

      const nextCell = path[Math.min(path.length - 1, cellIdx + 1)];
      const nextPos = this.cellToWorld(nextCell.r, nextCell.c);
      const yaw = Math.atan2(nextPos.x - worldPos.x, nextPos.z - worldPos.z);

      this.checkpoints.push({
        index: this.checkpoints.length,
        cell,
        position: worldPos.clone(),
        respawnYaw: yaw,
        radius: 0.95,
        activated: false,
        disc,
        discMat,
        crystal,
        crystalMat,
        light: cpLight,
      });
    }
  }

  resetProgress() {
    this.visitedCells.clear();
    this.activeRespawn = {
      position: this.startPosition.clone(),
      yaw: this.startYaw,
    };

    for (const cp of this.checkpoints) {
      cp.activated = false;
      cp.discMat.color.setHex(0xe4b863);
      cp.discMat.opacity = 0.72;
      cp.crystalMat.color.setHex(0xffd17a);
      cp.crystalMat.emissive.setHex(0xd98a26);
      cp.light.color.setHex(0xffb54d);
      cp.light.intensity = 3.8;
    }

    for (const s of this.seals) {
      s.activated = false;
      s.discMat.color.setHex(0xff4d6d);
      s.crystalMat.color.setHex(0xff6b8b);
      s.crystalMat.emissive.setHex(0xd61e4b);
      s.sealBeamMat.color.setHex(0xff4d6d);
      s.light.color.setHex(0xff4d6d);
      s.light.intensity = 5.5;
    }

    this._syncExitPortalLockVisual();
  }

  _syncExitPortalLockVisual() {
    const locked = !this.isExitUnlocked();
    if (this.exitLockBarrier) {
      this.exitLockBarrier.visible = locked;
    }
    if (this.portalRingMat) {
      this.portalRingMat.color.setHex(locked ? 0xff7088 : 0xffd98e);
      this.portalRingMat.emissive.setHex(locked ? 0xc91e42 : 0xffb347);
    }
    if (this.portalBeamMat) {
      this.portalBeamMat.color.setHex(locked ? 0xff4d6d : 0xffcf70);
    }
    if (this.exitLight) {
      this.exitLight.color.setHex(locked ? 0xff4d6d : 0xffcb66);
    }
  }

  isExitUnlocked() {
    return this.getActivatedSealCount() >= this.seals.length;
  }

  getActivatedSealCount() {
    let n = 0;
    for (const s of this.seals) if (s.activated) n++;
    return n;
  }

  getActivatedCheckpointCount() {
    let n = 0;
    for (const cp of this.checkpoints) if (cp.activated) n++;
    return n;
  }

  cellToWorld(r, c) {
    return new THREE.Vector3(
      this.bounds.minX + (c + 0.5) * this.cellSize,
      0,
      this.bounds.minZ + (r + 0.5) * this.cellSize
    );
  }

  worldToCell(x, z) {
    const c = Math.floor((x - this.bounds.minX) / this.cellSize);
    const r = Math.floor((z - this.bounds.minZ) / this.cellSize);
    return {
      r: Math.max(0, Math.min(this.gridRows - 1, r)),
      c: Math.max(0, Math.min(this.gridCols - 1, c)),
    };
  }

  markCellVisited(x, z) {
    if (
      x < this.bounds.minX ||
      x > this.bounds.maxX ||
      z < this.bounds.minZ ||
      z > this.bounds.maxZ
    ) {
      return;
    }
    const { r, c } = this.worldToCell(x, z);
    this.visitedCells.add(`${r},${c}`);
  }

  /**
   * O(1) Grid-Cell + Corner-Pillar sliding collision against the active maze walls.
   * Performs ~8-12 local checks per frame regardless of maze size, eliminating seam snags.
   */
  resolveCollision(position, radius = 0.34) {
    if (!this.navGrid.length) return false;
    let collided = false;
    const rSq = radius * radius;

    const pushCircleAABB = (minX, maxX, minZ, maxZ) => {
      const closestX = Math.max(minX, Math.min(position.x, maxX));
      const closestZ = Math.max(minZ, Math.min(position.z, maxZ));
      const dx = position.x - closestX;
      const dz = position.z - closestZ;
      const distSq = dx * dx + dz * dz;
      if (distSq < rSq) {
        collided = true;
        const dist = Math.sqrt(distSq);
        if (dist > 0.0001) {
          const overlap = radius - dist;
          position.x += (dx / dist) * overlap;
          position.z += (dz / dist) * overlap;
        } else {
          const l = position.x - minX;
          const r = maxX - position.x;
          const t = position.z - minZ;
          const b = maxZ - position.z;
          const m = Math.min(l, r, t, b);
          if (m === l) position.x = minX - radius;
          else if (m === r) position.x = maxX + radius;
          else if (m === t) position.z = minZ - radius;
          else position.z = maxZ + radius;
        }
      }
    };

    for (let iter = 0; iter < 2; iter++) {
      // Only test cells within ±1 of player (handles outer gateway transitions cleanly too)
      const baseC = Math.floor((position.x - this.bounds.minX) / this.cellSize);
      const baseR = Math.floor((position.z - this.bounds.minZ) / this.cellSize);

      for (let dr = -1; dr <= 1; dr++) {
        const r = baseR + dr;
        if (r < 0 || r >= this.gridRows) continue;
        const zTop = this.bounds.minZ + r * this.cellSize;
        const zBot = zTop + this.cellSize;

        for (let dc = -1; dc <= 1; dc++) {
          const c = baseC + dc;
          if (c < 0 || c >= this.gridCols) continue;
          const cell = this.navGrid[r][c];
          const xLeft = this.bounds.minX + c * this.cellSize;
          const xRight = xLeft + this.cellSize;

          if (cell.n) pushCircleAABB(xLeft - WALL_HALF, xRight + WALL_HALF, zTop - WALL_HALF, zTop + WALL_HALF);
          if (cell.s) pushCircleAABB(xLeft - WALL_HALF, xRight + WALL_HALF, zBot - WALL_HALF, zBot + WALL_HALF);
          if (cell.w) pushCircleAABB(xLeft - WALL_HALF, xLeft + WALL_HALF, zTop - WALL_HALF, zBot + WALL_HALF);
          if (cell.e) pushCircleAABB(xRight - WALL_HALF, xRight + WALL_HALF, zTop - WALL_HALF, zBot + WALL_HALF);
        }
      }

      // Extra gate barriers (Start behind-gate, or Exit barrier if seals are locked)
      for (let i = 0; i < this.extraColliders.length; i++) {
        const b = this.extraColliders[i];
        pushCircleAABB(b.minX, b.maxX, b.minZ, b.maxZ);
      }
    }

    return collided;
  }

  spawnBurst(pos, colorHex = 0x4ef5b8) {
    const count = 44;
    const positions = new Float32Array(count * 3);
    const velocities = [];
    for (let i = 0; i < count; i++) {
      positions[i * 3] = pos.x;
      positions[i * 3 + 1] = 1.1;
      positions[i * 3 + 2] = pos.z;
      const angle = Math.random() * Math.PI * 2;
      const speed = 1.3 + Math.random() * 2.5;
      velocities.push(
        new THREE.Vector3(Math.cos(angle) * speed, 1.6 + Math.random() * 2.9, Math.sin(angle) * speed)
      );
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: colorHex,
      size: 0.14,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const points = new THREE.Points(geo, mat);
    this.scene.add(points);
    this.burstParticles.push({ points, velocities, life: 0, maxLife: 1.25 });
  }

  update(dt, elapsed, playerPos) {
    for (const cp of this.checkpoints) {
      cp.crystal.rotation.y += dt * (cp.activated ? 2.1 : 1.0);
      cp.crystal.position.y = 2.35 + Math.sin(elapsed * 2.4 + cp.index) * 0.14;
      cp.disc.rotation.z += dt * 0.6;
    }

    for (const s of this.seals) {
      s.crystal.rotation.y -= dt * (s.activated ? 2.4 : 1.3);
      s.crystal.position.y = 2.45 + Math.sin(elapsed * 2.8 + s.index) * 0.16;
      s.disc.rotation.z -= dt * 0.85;
    }

    if (this.portalRing) {
      this.portalRing.rotation.z = elapsed * 0.9;
      this.portalRing.rotation.y = Math.sin(elapsed * 0.7) * 0.25;
    }

    for (const t of this.torchLights) {
      t.light.intensity = t.base + Math.sin(elapsed * 7.5 + t.phase) * 0.45 + Math.cos(elapsed * 13.0) * 0.2;
    }

    if (this.ambientParticles) {
      const attr = this.ambientParticles.geometry.attributes.position;
      for (let i = 0; i < attr.count; i++) {
        let y = attr.getY(i) + dt * 0.18;
        if (y > 5.0) y = 0.4;
        attr.setY(i, y);
      }
      attr.needsUpdate = true;
    }

    for (let b = this.burstParticles.length - 1; b >= 0; b--) {
      const burst = this.burstParticles[b];
      burst.life += dt;
      const attr = burst.points.geometry.attributes.position;
      for (let i = 0; i < attr.count; i++) {
        const v = burst.velocities[i];
        v.y -= dt * 3.8;
        attr.setXYZ(
          i,
          attr.getX(i) + v.x * dt,
          Math.max(0.05, attr.getY(i) + v.y * dt),
          attr.getZ(i) + v.z * dt
        );
      }
      attr.needsUpdate = true;
      burst.points.material.opacity = Math.max(0, 1 - burst.life / burst.maxLife);
      if (burst.life >= burst.maxLife) {
        this.scene.remove(burst.points);
        burst.points.geometry.dispose();
        burst.points.material.dispose();
        this.burstParticles.splice(b, 1);
      }
    }

    const events = {
      newlyActivatedCheckpoint: null,
      newlyActivatedSeal: null,
      justUnlockedExit: false,
      blockedByLockedExit: false,
      reachedExit: false,
    };

    if (!playerPos) return events;

    this.markCellVisited(playerPos.x, playerPos.z);

    // Check Seal Runes
    for (const s of this.seals) {
      if (!s.activated) {
        const dx = playerPos.x - s.position.x;
        const dz = playerPos.z - s.position.z;
        if (dx * dx + dz * dz <= s.radius * s.radius) {
          s.activated = true;
          s.discMat.color.setHex(0x3dd6a3);
          s.crystalMat.color.setHex(0x7affd4);
          s.crystalMat.emissive.setHex(0x16b87f);
          s.sealBeamMat.color.setHex(0x3dd6a3);
          s.light.color.setHex(0x3dd6a3);
          s.light.intensity = 6.5;

          this.activeRespawn = {
            position: s.position.clone(),
            yaw: 0,
          };
          this.spawnBurst(s.position, 0x3dd6a3);
          events.newlyActivatedSeal = s.index + 1;
          if (this.isExitUnlocked()) {
            events.justUnlockedExit = true;
          }
          this._syncExitPortalLockVisual();
        }
      }
    }

    // Check Checkpoints
    for (const cp of this.checkpoints) {
      if (!cp.activated) {
        const dx = playerPos.x - cp.position.x;
        const dz = playerPos.z - cp.position.z;
        if (dx * dx + dz * dz <= cp.radius * cp.radius) {
          cp.activated = true;
          cp.discMat.color.setHex(0x3dd6a3);
          cp.discMat.opacity = 0.95;
          cp.crystalMat.color.setHex(0x7affd4);
          cp.crystalMat.emissive.setHex(0x16b87f);
          cp.light.color.setHex(0x3dd6a3);
          cp.light.intensity = 5.8;

          this.activeRespawn = {
            position: cp.position.clone(),
            yaw: cp.respawnYaw,
          };
          this.spawnBurst(cp.position, 0xffe08a);
          events.newlyActivatedCheckpoint = cp.index + 1;
        }
      }
    }

    // Check Exit Portal
    const ex = playerPos.x - this.exitPosition.x;
    const ez = playerPos.z - this.exitPosition.z;
    if (ex * ex + ez * ez <= this.exitTriggerRadius * this.exitTriggerRadius) {
      if (this.isExitUnlocked()) {
        events.reachedExit = true;
      } else {
        events.blockedByLockedExit = true;
      }
    }

    return events;
  }
}
