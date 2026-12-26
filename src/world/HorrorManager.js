import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { bfsDistances, reconstructPath } from './MazeGenerator.js';

/**
 * Manages horror stalker encounters:
 * - Normalizes horror_girl.glb and smily_horror_monster.glb
 * - Synthesizes real bipedal stalking walk (horror_girl) and 4-limb crawling
 *   stride (smily_horror_monster) on their actual skeletons
 * - Spawns entities STRICTLY IN FRONT of the hero so they emerge from the
 *   corridor ahead into the flashlight beam, chase via BFS, and vanish after a few seconds
 */
export class HorrorManager {
  constructor(scene, world, audio) {
    this.scene = scene;
    this.world = world;
    this.audio = audio;

    this.templates = {
      girl: null,
      monster: null,
    };

    this.activeEntities = [];
    this.lastSpawnType = 'monster';
    this.spawnTimer = 6;
    this.graceTimer = 0;
    this.levelHorror = null;
    this.minDistanceToPlayer = Infinity;
  }

  async loadAssets(onProgress) {
    const loader = new GLTFLoader();
    const loadOne = (url, weightStart, weightSpan) =>
      new Promise((resolve, reject) => {
        loader.load(
          url,
          resolve,
          (xhr) => {
            if (xhr.total > 0 && onProgress) {
              onProgress(weightStart + (xhr.loaded / xhr.total) * weightSpan);
            }
          },
          reject
        );
      });

    const [girlGltf, monsterGltf] = await Promise.all([
      loadOne('/modal/Horror/horror_girl.glb', 0, 0.5),
      loadOne('/modal/Horror/smily_horror_monster.glb', 0.5, 0.5),
    ]);

    this.templates.girl = this._prepareGirlTemplate(girlGltf);
    this.templates.monster = this._prepareMonsterTemplate(monsterGltf);
  }

  _normalizeScene(gltf, { targetHeight, yawOffset }) {
    const raw = gltf.scene;
    raw.updateMatrixWorld(true);

    const rawBox = new THREE.Box3().setFromObject(raw);
    const rawSize = new THREE.Vector3();
    const rawCenter = new THREE.Vector3();
    rawBox.getSize(rawSize);
    rawBox.getCenter(rawCenter);

    const scale = rawSize.y > 0.01 ? targetHeight / rawSize.y : 0.01;

    const pivot = new THREE.Group();
    const inner = new THREE.Group();
    raw.scale.setScalar(scale);
    raw.position.set(
      -rawCenter.x * scale,
      -rawBox.min.y * scale,
      -rawCenter.z * scale
    );
    raw.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        if (obj.material?.map) {
          obj.material.map.colorSpace = THREE.SRGBColorSpace;
        }
      }
    });

    inner.add(raw);
    inner.rotation.y = yawOffset;
    pivot.add(inner);

    const bindQuats = {};
    const bindPos = {};
    raw.traverse((obj) => {
      if (obj.isBone && obj.name) {
        bindQuats[obj.name] = obj.quaternion.clone();
        bindPos[obj.name] = obj.position.clone();
      }
    });

    return { pivot, bindQuats, bindPos };
  }

  _makeQuatTrack(boneName, baseQuat, times, eulerOffsets) {
    const vals = [];
    const tmpQ = new THREE.Quaternion();
    const offQ = new THREE.Quaternion();
    const euler = new THREE.Euler();
    let px = 0;
    let py = 0;
    let pz = 0;
    let pw = 1;

    eulerOffsets.forEach(([rx, ry, rz], idx) => {
      euler.set(rx, ry, rz);
      offQ.setFromEuler(euler);
      tmpQ.copy(baseQuat).multiply(offQ);
      if (idx > 0) {
        const dot = px * tmpQ.x + py * tmpQ.y + pz * tmpQ.z + pw * tmpQ.w;
        if (dot < 0) tmpQ.set(-tmpQ.x, -tmpQ.y, -tmpQ.z, -tmpQ.w);
      }
      px = tmpQ.x;
      py = tmpQ.y;
      pz = tmpQ.z;
      pw = tmpQ.w;
      vals.push(px, py, pz, pw);
    });

    return new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, vals);
  }

  /** Builds a creepy stalking bipedal walk clip on horror_girl.glb's skeleton. */
  _prepareGirlTemplate(gltf) {
    const { pivot, bindQuats, bindPos } = this._normalizeScene(gltf, {
      targetHeight: 1.88,
      yawOffset: Math.PI / 2,
    });

    const dur = 0.84;
    const times = [0, 0.25 * dur, 0.5 * dur, 0.75 * dur, dur];
    const origClip = gltf.animations?.[0];

    // Preserve eerie head/neck/spine twitch tracks from original GLB (re-timed to 0.84s loop)
    const replaceBones = new Set([
      'Hips_1',
      'LeftUpLeg_61',
      'LeftLeg_62',
      'LeftFoot_63',
      'RightUpLeg_56',
      'RightLeg_57',
      'RightFoot_58',
      'LeftArm_33',
      'LeftForeArm_34',
      'RightArm_6',
      'RightForeArm_7',
    ]);

    const tracks = [];
    if (origClip) {
      const ratio = dur / origClip.duration;
      for (const t of origClip.tracks) {
        const [boneName] = t.name.split('.');
        if (replaceBones.has(boneName)) continue;
        const cloned = t.clone();
        for (let i = 0; i < cloned.times.length; i++) cloned.times[i] *= ratio;
        tracks.push(cloned);
      }
    }

    const add = (bone, offsets) => {
      if (bindQuats[bone]) {
        tracks.push(this._makeQuatTrack(bone, bindQuats[bone], times, offsets));
      }
    };

    // Verified axes: LeftUpLeg/RightUpLeg +X = forward, LeftLeg/RightLeg -X = knee bend back
    add('LeftUpLeg_61', [[0.22, 0, 0], [0.48, 0, 0], [-0.08, 0, 0], [-0.36, 0, 0], [0.22, 0, 0]]);
    add('RightUpLeg_56', [[-0.08, 0, 0], [-0.36, 0, 0], [0.22, 0, 0], [0.48, 0, 0], [-0.08, 0, 0]]);
    add('LeftLeg_62', [[-0.78, 0, 0], [-0.12, 0, 0], [-0.16, 0, 0], [-0.32, 0, 0], [-0.78, 0, 0]]);
    add('RightLeg_57', [[-0.16, 0, 0], [-0.32, 0, 0], [-0.78, 0, 0], [-0.12, 0, 0], [-0.16, 0, 0]]);

    // Eerie outstretched clawing arms reaching toward the hero (LeftArm +Z forward, RightArm -Z forward)
    add('LeftArm_33', [[0, 0, 0.72], [0.1, 0, 0.92], [0, 0, 0.78], [-0.1, 0, 0.65], [0, 0, 0.72]]);
    add('RightArm_6', [[0, 0, -0.78], [-0.1, 0, -0.65], [0, 0, -0.72], [0.1, 0, -0.92], [0, 0, -0.78]]);
    add('Hips_1', [[0.06, 0.05, 0], [0.08, 0.09, 0], [0.06, -0.05, 0], [0.08, -0.09, 0], [0.06, 0.05, 0]]);

    if (bindPos.Hips_1) {
      const hp = bindPos.Hips_1;
      tracks.push(
        new THREE.VectorKeyframeTrack('Hips_1.position', times, [
          hp.x, hp.y, hp.z + 1.2,
          hp.x, hp.y, hp.z - 2.4,
          hp.x, hp.y, hp.z + 1.2,
          hp.x, hp.y, hp.z - 2.4,
          hp.x, hp.y, hp.z + 1.2,
        ])
      );
    }

    return {
      root: pivot,
      clip: new THREE.AnimationClip('girl_stalk', dur, tracks),
      lightColor: 0xff1e42,
    };
  }

  /** Builds a creepy 4-limb crawling/charging stride on smily_horror_monster.glb's skeleton. */
  _prepareMonsterTemplate(gltf) {
    const { pivot, bindQuats } = this._normalizeScene(gltf, {
      targetHeight: 1.56,
      yawOffset: 0.17,
    });

    const dur = 0.64;
    const times = [0, 0.25 * dur, 0.5 * dur, 0.75 * dur, dur];
    const origClip = gltf.animations?.[0];

    const replaceBones = new Set([
      'ArmL_09',
      'ForearmL_010',
      'ArmR_022',
      'ForearmR_023',
      'legL_036',
      'sheenL_037',
      'legR_041',
      'sheenR_042',
      'head_05',
      'jaw_06',
    ]);

    const tracks = [];
    if (origClip) {
      const ratio = dur / origClip.duration;
      for (const t of origClip.tracks) {
        const [boneName] = t.name.split('.');
        if (replaceBones.has(boneName)) continue;
        const cloned = t.clone();
        for (let i = 0; i < cloned.times.length; i++) cloned.times[i] *= ratio;
        tracks.push(cloned);
      }
    }

    const add = (bone, offsets) => {
      if (bindQuats[bone]) {
        tracks.push(this._makeQuatTrack(bone, bindQuats[bone], times, offsets));
      }
    };

    // Verified axes: ArmL -Z forward / +Z back; ArmR +Z forward / -Z back
    add('ArmL_09', [[0, 0, -0.45], [0, 0, 0.05], [0, 0, 0.42], [0, 0, -0.15], [0, 0, -0.45]]);
    add('ForearmL_010', [[0, 0, -0.25], [0, 0, 0.05], [0, 0, 0.15], [0, 0, -0.45], [0, 0, -0.25]]);
    add('ArmR_022', [[0, 0, -0.42], [0, 0, 0.15], [0, 0, 0.45], [0, 0, -0.05], [0, 0, -0.42]]);
    add('ForearmR_023', [[0, 0, -0.15], [0, 0, 0.45], [0, 0, 0.25], [0, 0, -0.05], [0, 0, -0.15]]);

    // Diagonal quadruped gait (Hind R moves with Front L; Hind L moves with Front R)
    // Verified axes: legL -Z forward / +Z back; legR +Z forward / -Z back
    add('legL_036', [[0, 0, 0.35], [0, 0, -0.12], [0, 0, -0.42], [0, 0, 0.08], [0, 0, 0.35]]);
    add('sheenL_037', [[0, 0, -0.1], [0, 0, 0.45], [0, 0, 0.12], [0, 0, -0.15], [0, 0, -0.1]]);
    add('legR_041', [[0, 0, 0.42], [0, 0, -0.08], [0, 0, -0.35], [0, 0, 0.12], [0, 0, 0.42]]);
    add('sheenR_042', [[0, 0, -0.12], [0, 0, 0.15], [0, 0, 0.1], [0, 0, -0.45], [0, 0, -0.12]]);

    // Creepy twitching head tilt & chattering jaw
    add('head_05', [[0.06, 0, -0.14], [-0.04, 0, 0.12], [0.08, 0, 0.16], [-0.03, 0, -0.10], [0.06, 0, -0.14]]);
    add('jaw_06', [[0.22, 0, 0], [0.02, 0, 0], [0.28, 0, 0], [0.04, 0, 0], [0.22, 0, 0]]);

    return {
      root: pivot,
      clip: new THREE.AnimationClip('monster_crawl', dur, tracks),
      lightColor: 0xff3c1f,
    };
  }

  configureForLevel(levelConfig) {
    this.clearActive();
    this.levelHorror = levelConfig.horror || {
      maxActive: 1,
      spawnIntervalMin: 14,
      spawnIntervalMax: 20,
      durationMin: 7,
      durationMax: 9,
      chaseSpeed: 2.7,
      firstSpawnDelay: 6,
    };
    this.spawnTimer = this.levelHorror.firstSpawnDelay;
    this.graceTimer = 2.0;
  }

  clearActive() {
    for (const ent of this.activeEntities) {
      this._removeEntity(ent);
    }
    this.activeEntities = [];
    this.minDistanceToPlayer = Infinity;
  }

  _removeEntity(ent) {
    ent.mixer?.stopAllAction();
    this.scene.remove(ent.group);
  }

  /**
   * Spawns the horror entity STRICTLY IN FRONT of the hero along the corridor ahead,
   * never behind his back.
   */
  _spawnEntity(playerPos, playerYaw) {
    if (!this.world.navGrid.length || !this.templates.girl || !this.templates.monster) return null;

    const playerCell = this.world.worldToCell(playerPos.x, playerPos.z);
    const { dist } = bfsDistances(this.world.navGrid, playerCell);

    const fwdX = Math.sin(playerYaw);
    const fwdZ = Math.cos(playerYaw);

    const directFront = []; // Narrow corridor cone right ahead of flashlight
    const frontHalf = [];   // Anywhere in the front hemisphere
    const fallback = [];

    for (let r = 0; r < this.world.gridRows; r++) {
      for (let c = 0; c < this.world.gridCols; c++) {
        const d = dist[r][c];
        if (!Number.isFinite(d) || d < 3 || d > 10) continue;

        const wp = this.world.cellToWorld(r, c);
        const dx = wp.x - playerPos.x;
        const dz = wp.z - playerPos.z;
        const len = Math.hypot(dx, dz) || 1;
        const dot = (dx / len) * fwdX + (dz / len) * fwdZ;

        if (d >= 3 && d <= 8 && dot >= 0.52) {
          directFront.push({ r, c });
        } else if (d >= 3 && d <= 9 && dot >= 0.12) {
          frontHalf.push({ r, c });
        } else if (d >= 3 && d <= 8 && dot >= -0.2) {
          fallback.push({ r, c });
        }
      }
    }

    const pool =
      directFront.length > 0
        ? directFront
        : frontHalf.length > 0
          ? frontHalf
          : fallback;
    if (pool.length === 0) return null;

    const spawnCell = pool[Math.floor(Math.random() * pool.length)];
    const spawnPos = this.world.cellToWorld(spawnCell.r, spawnCell.c);

    let type = this.lastSpawnType === 'girl' ? 'monster' : 'girl';
    if (this.activeEntities.length === 1) {
      type = this.activeEntities[0].type === 'girl' ? 'monster' : 'girl';
    }
    this.lastSpawnType = type;

    const tpl = this.templates[type];
    const cloneRoot = SkeletonUtils.clone(tpl.root);

    const group = new THREE.Group();
    group.position.copy(spawnPos);
    group.scale.setScalar(0.15);
    group.add(cloneRoot);

    const light = new THREE.PointLight(tpl.lightColor, 6.2, 10.5, 1.5);
    light.position.set(0, 1.5, 0.35);
    group.add(light);

    this.scene.add(group);

    let mixer = null;
    if (tpl.clip) {
      mixer = new THREE.AnimationMixer(cloneRoot);
      const action = mixer.clipAction(tpl.clip);
      action.setEffectiveTimeScale(type === 'monster' ? 1.2 : 1.15);
      action.play();
    }

    const hCfg = this.levelHorror;
    const lifetime =
      hCfg.durationMin + Math.random() * (hCfg.durationMax - hCfg.durationMin);

    const ent = {
      type,
      group,
      light,
      mixer,
      position: spawnPos.clone(),
      yaw: Math.atan2(playerPos.x - spawnPos.x, playerPos.z - spawnPos.z),
      age: 0,
      lifetime,
      repathTimer: 0,
      path: [],
      nextCueAt: 1.6 + Math.random() * 1.4,
    };

    group.rotation.y = ent.yaw;
    this.activeEntities.push(ent);

    this.world.spawnBurst(spawnPos, tpl.lightColor);
    this.audio.playHorrorSpawn(type);

    return type;
  }

  update(dt, elapsed, playerPos, playerYaw = 0) {
    const events = {
      spawnedType: null,
      attackedBy: null,
      vanishedCount: 0,
      danger01: 0,
    };

    if (this.graceTimer > 0) {
      this.graceTimer = Math.max(0, this.graceTimer - dt);
    }

    if (!this.levelHorror || !playerPos) return events;

    this.spawnTimer -= dt;
    if (
      this.spawnTimer <= 0 &&
      this.activeEntities.length < this.levelHorror.maxActive &&
      this.graceTimer <= 0.5
    ) {
      const spawned = this._spawnEntity(playerPos, playerYaw);
      if (spawned) {
        events.spawnedType = spawned;
      }
      const { spawnIntervalMin, spawnIntervalMax } = this.levelHorror;
      this.spawnTimer =
        spawnIntervalMin + Math.random() * (spawnIntervalMax - spawnIntervalMin);
    }

    const playerCell = this.world.worldToCell(playerPos.x, playerPos.z);
    let closestDist = Infinity;

    for (let i = this.activeEntities.length - 1; i >= 0; i--) {
      const ent = this.activeEntities[i];
      ent.age += dt;
      ent.repathTimer -= dt;

      if (ent.age >= ent.lifetime) {
        this.world.spawnBurst(ent.position, 0x7a1228);
        this.audio.playHorrorVanish();
        this._removeEntity(ent);
        this.activeEntities.splice(i, 1);
        events.vanishedCount++;
        continue;
      }

      const fadeIn = Math.min(1, ent.age / 0.45);
      const fadeOut = Math.min(1, (ent.lifetime - ent.age) / 0.55);
      const scaleMult = Math.max(0.08, Math.min(fadeIn, fadeOut));
      ent.group.scale.setScalar(scaleMult);
      ent.light.intensity =
        (5.5 + Math.sin(elapsed * 21 + i * 3) * 1.8) * scaleMult;

      if (ent.repathTimer <= 0) {
        ent.repathTimer = 0.25;
        const entCell = this.world.worldToCell(ent.position.x, ent.position.z);
        const { parent } = bfsDistances(this.world.navGrid, entCell);
        ent.path = reconstructPath(parent, playerCell);
      }

      const distToPlayer = Math.hypot(
        playerPos.x - ent.position.x,
        playerPos.z - ent.position.z
      );
      closestDist = Math.min(closestDist, distToPlayer);

      let targetX = playerPos.x;
      let targetZ = playerPos.z;
      if (ent.path.length > 1 && distToPlayer > this.world.cellSize * 0.95) {
        const nextCell = ent.path[1];
        const wp = this.world.cellToWorld(nextCell.r, nextCell.c);
        targetX = wp.x;
        targetZ = wp.z;
      }

      const dx = targetX - ent.position.x;
      const dz = targetZ - ent.position.z;
      const dLen = Math.hypot(dx, dz);
      if (dLen > 0.01) {
        const speedBoost = distToPlayer < 4.2 ? 1.12 : 1.0;
        const stepSpeed = this.levelHorror.chaseSpeed * speedBoost;
        ent.position.x += (dx / dLen) * stepSpeed * dt;
        ent.position.z += (dz / dLen) * stepSpeed * dt;
        this.world.resolveCollision(ent.position, 0.34);

        const targetYaw = Math.atan2(dx, dz);
        let diff = targetYaw - ent.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        ent.yaw += diff * (1 - Math.exp(-10 * dt));
      }

      ent.group.position.copy(ent.position);
      ent.group.rotation.y = ent.yaw;
      ent.mixer?.update(dt);

      if (ent.age >= ent.nextCueAt) {
        ent.nextCueAt = ent.age + 2.0 + Math.random() * 1.3;
        const prox = THREE.MathUtils.clamp(1 - distToPlayer / 15, 0, 1);
        this.audio.playHorrorChaseCue(ent.type, prox);
      }

      if (distToPlayer < 0.92 && this.graceTimer <= 0 && ent.age > 0.65) {
        events.attackedBy = ent.type;
        this.graceTimer = 3.5;
        this.world.spawnBurst(ent.position, 0xff1122);
        this._removeEntity(ent);
        this.activeEntities.splice(i, 1);
        break;
      }
    }

    this.minDistanceToPlayer = closestDist;
    if (Number.isFinite(closestDist) && closestDist < 12.5) {
      const danger = THREE.MathUtils.clamp(1 - (closestDist - 1.2) / 11.3, 0, 1);
      events.danger01 = danger;
      this.audio.playHeartbeat(danger);
    }

    return events;
  }
}
