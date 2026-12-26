import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Loads mark_zuckerberg_running.glb, normalizes scale to human proportions (1.82m),
 * plays the authentic, unmodified Mixamo running animation (mixamo.com) when moving,
 * smoothly cross-fading to a relaxed Idle pose when stopped, and drives smooth
 * camera-relative WASD + Shift movement with O(1) wall-sliding collision.
 */
export class PlayerController {
  constructor(scene, world, audio) {
    this.scene = scene;
    this.world = world;
    this.audio = audio;

    this.group = new THREE.Group();
    this.model = null;
    this.mixer = null;
    this.actions = {};
    this.weights = { idle: 1, run: 0 };

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this._wishDir = new THREE.Vector3();

    this.yaw = 0;
    this.speed = 0;
    this.walkSpeed = 3.2;
    this.sprintSpeed = 6.0;
    this.collisionRadius = 0.34;

    this.stamina = 1.0;
    this.staminaDrain = 0.24;
    this.staminaRegen = 0.24;
    this.sprintExhausted = false;
    this.gait = 'IDLE';
    this.distanceTraveled = 0;

    this.keys = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      sprintShift: false,
      sprintSpace: false,
      get sprint() {
        return this.sprintShift || this.sprintSpace;
      },
      set sprint(val) {
        this.sprintShift = Boolean(val);
        this.sprintSpace = Boolean(val);
      },
    };

    this.lastStepHalf = -1;
    this.lantern = null;

    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
  }

  async load(onProgress) {
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load(
        '/modal/hero/mark_zuckerberg_running.glb',
        resolve,
        (xhr) => {
          if (xhr.total > 0 && onProgress) {
            onProgress(xhr.loaded / xhr.total);
          }
        },
        reject
      );
    });

    this.model = gltf.scene;

    // Normalize character height to 1.82m
    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.model);
    const size = new THREE.Vector3();
    box.getSize(size);
    const targetHeight = 1.82;
    const scaleFactor = size.y > 0.01 ? targetHeight / size.y : 0.56;
    this.model.scale.multiplyScalar(scaleFactor);

    this.model.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(this.model);
    this.model.position.y -= scaledBox.min.y;

    this.model.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        if (obj.material) {
          if (obj.material.map) {
            obj.material.map.colorSpace = THREE.SRGBColorSpace;
          }
          obj.material.roughness = Math.min(0.9, (obj.material.roughness ?? 0.6) + 0.08);
        }
      }
    });

    this.group.add(this.model);

    // Horror flashlight beam pointing down the corridor ahead of the hero
    this.flashlightTarget = new THREE.Object3D();
    this.flashlightTarget.position.set(0, 0.9, 8.5);
    this.group.add(this.flashlightTarget);

    this.flashlight = new THREE.SpotLight(0xdce8ff, 22, 19, 0.52, 0.68, 1.35);
    this.flashlight.position.set(0, 1.48, 0.25);
    this.flashlight.target = this.flashlightTarget;
    this.group.add(this.flashlight);

    // Faint close-range hero rim light so character stays visible in pitch darkness
    this.lantern = new THREE.PointLight(0x8aa4d6, 1.4, 5.5, 1.8);
    this.lantern.position.set(0, 1.65, 0.35);
    this.group.add(this.lantern);

    this.scene.add(this.group);

    this._setupAnimations(gltf.animations);
    this._bindEvents();

    return this;
  }

  applyLevelTuning(levelConfig) {
    this.staminaDrain = levelConfig.staminaDrain ?? 0.24;
    this.staminaRegen = levelConfig.staminaRegen ?? 0.24;
  }

  _bindEvents() {
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
  }

  resetInputs() {
    this.keys.forward = false;
    this.keys.backward = false;
    this.keys.left = false;
    this.keys.right = false;
    this.keys.sprintShift = false;
    this.keys.sprintSpace = false;
  }

  _handleKeyDown(e) {
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        this.keys.forward = true;
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.keys.backward = true;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.keys.left = true;
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.keys.right = true;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        this.keys.sprintShift = true;
        break;
      case 'Space':
        e.preventDefault();
        this.keys.sprintSpace = true;
        break;
    }
  }

  _handleKeyUp(e) {
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        this.keys.forward = false;
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.keys.backward = false;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.keys.left = false;
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.keys.right = false;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        this.keys.sprintShift = false;
        break;
      case 'Space':
        this.keys.sprintSpace = false;
        break;
    }
  }

  _setupAnimations(clips) {
    this.mixer = new THREE.AnimationMixer(this.model);
    if (!clips || clips.length === 0) return;

    const rawRunClip = clips[0];
    const bindQuats = {};
    const bindPos = {};
    this.model.traverse((obj) => {
      if (obj.name) {
        bindQuats[obj.name] = obj.quaternion.clone();
        bindPos[obj.name] = obj.position.clone();
      }
    });

    // 1. RUN clip: Original mixamo.com animation preserved unmodified (only in-place X/Z Hips centering)
    const runTracks = rawRunClip.tracks.map((track) => {
      const cloned = track.clone();
      const [boneName, prop] = cloned.name.split('.');
      if (prop === 'position' && boneName.includes('Hips')) {
        for (let i = 0; i < cloned.values.length; i += 3) {
          cloned.values[i] = 0;
          cloned.values[i + 2] = 0;
        }
      }
      return cloned;
    });
    const runClip = new THREE.AnimationClip('run', rawRunClip.duration, runTracks);

    // 2. IDLE clip: Relaxed standing pose when stationary
    const neutralQuats = {};
    const armDownQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.24);
    const leftElbowQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.22);
    const rightElbowQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.22);

    for (const [name, q] of Object.entries(bindQuats)) {
      const nq = q.clone();
      if (name.includes('LeftArm') || name.includes('RightArm')) {
        nq.multiply(armDownQ);
      } else if (name.includes('LeftForeArm')) {
        nq.multiply(leftElbowQ);
      } else if (name.includes('RightForeArm')) {
        nq.multiply(rightElbowQ);
      }
      neutralQuats[name] = nq;
    }

    const idleTimes = [0, 0.8, 1.6, 2.4, 3.2];
    const zeroRot = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const idleOffsets = {
      LeftUpLeg: zeroRot,
      LeftLeg: zeroRot,
      LeftFoot: zeroRot,
      RightUpLeg: zeroRot,
      RightLeg: zeroRot,
      RightFoot: zeroRot,
      LeftForeArm: zeroRot,
      RightForeArm: zeroRot,
      Hips: [[0, 0, 0], [0.01, 0.025, 0], [0, 0, 0], [0.01, -0.025, 0], [0, 0, 0]],
      Spine1: [[0, 0, 0], [-0.025, 0, 0], [0.01, 0, 0], [-0.025, 0, 0], [0, 0, 0]],
      Head_05: [[0, 0, 0], [-0.02, 0.14, 0], [0, 0, 0], [-0.02, -0.14, 0], [0, 0, 0]],
      LeftArm: [[0, 0, 0], [0, 0, 0.04], [0, 0, 0], [0, 0, -0.03], [0, 0, 0]],
      RightArm: [[0, 0, 0], [0, 0, 0.03], [0, 0, 0], [0, 0, -0.04], [0, 0, 0]],
    };

    const idleTracks = [];
    const tmpQ = new THREE.Quaternion();
    const offsetQ = new THREE.Quaternion();
    const euler = new THREE.Euler();
    for (const [match, offsets] of Object.entries(idleOffsets)) {
      const boneName = Object.keys(neutralQuats).find((k) => k.includes(match));
      if (!boneName) continue;
      const base = neutralQuats[boneName];
      const vals = [];
      for (const [rx, ry, rz] of offsets) {
        euler.set(rx, ry, rz);
        offsetQ.setFromEuler(euler);
        tmpQ.copy(base).multiply(offsetQ);
        vals.push(tmpQ.x, tmpQ.y, tmpQ.z, tmpQ.w);
      }
      idleTracks.push(new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, idleTimes, vals));
    }

    const hipsName = Object.keys(bindPos).find((k) => k.includes('Hips'));
    if (hipsName) {
      const hp = bindPos[hipsName];
      idleTracks.push(
        new THREE.VectorKeyframeTrack(`${hipsName}.position`, idleTimes, [
          0, hp.y, 0,
          0, hp.y - 0.5, 0,
          0, hp.y, 0,
          0, hp.y - 0.5, 0,
          0, hp.y, 0,
        ])
      );
    }
    const idleClip = new THREE.AnimationClip('idle', 3.2, idleTracks);

    this.actions.idle = this.mixer.clipAction(idleClip);
    this.actions.run = this.mixer.clipAction(runClip);

    this.actions.idle.enabled = true;
    this.actions.idle.setEffectiveWeight(1);
    this.actions.idle.play();

    this.actions.run.enabled = true;
    this.actions.run.setEffectiveWeight(0);
    this.actions.run.play();
  }

  spawnAt(pos, yaw = 0) {
    this.position.copy(pos);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.speed = 0;
    this.stamina = 1.0;
    this.sprintExhausted = false;
    this.group.position.copy(this.position);
    this.group.rotation.set(0, this.yaw, 0);
  }

  update(dt) {
    let moveAxis = 0;
    let turnAxis = 0;
    if (this.keys.forward) moveAxis += 1;
    if (this.keys.backward) moveAxis -= 1;
    if (this.keys.left) turnAxis += 1;
    if (this.keys.right) turnAxis -= 1;

    const isMoving = moveAxis !== 0;
    const isTurning = turnAxis !== 0;

    const wantsSprint = this.keys.sprint && moveAxis > 0 && !this.sprintExhausted;
    if (wantsSprint) {
      this.stamina = Math.max(0, this.stamina - dt * this.staminaDrain);
      if (this.stamina <= 0.01) this.sprintExhausted = true;
    } else {
      this.stamina = Math.min(1, this.stamina + dt * this.staminaRegen);
      if (this.sprintExhausted && this.stamina >= 0.25) this.sprintExhausted = false;
    }

    const isSprinting = wantsSprint && this.stamina > 0;

    // Steer hero heading with A/D so camera always stays squarely behind his back
    if (isTurning) {
      const turnRate = isSprinting ? 2.25 : 2.55;
      const turnDir = moveAxis < 0 ? -turnAxis : turnAxis;
      this.yaw += turnDir * turnRate * dt;

      const targetBank = moveAxis > 0 ? THREE.MathUtils.clamp(-turnDir * 0.11, -0.12, 0.12) : 0;
      this.group.rotation.z = THREE.MathUtils.lerp(this.group.rotation.z, targetBank, 1 - Math.exp(-9 * dt));
    } else {
      this.group.rotation.z = THREE.MathUtils.lerp(this.group.rotation.z, 0, 1 - Math.exp(-9 * dt));
    }

    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    let targetSpeed = 0;
    if (moveAxis > 0) {
      targetSpeed = isSprinting ? this.sprintSpeed : this.walkSpeed;
    } else if (moveAxis < 0) {
      targetSpeed = -2.1;
    }

    this._wishDir.set(fwdX * targetSpeed, 0, fwdZ * targetSpeed);
    const accelFactor = 1 - Math.exp(-(isMoving ? 11.5 : 13.5) * dt);
    this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, this._wishDir.x, accelFactor);
    this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, this._wishDir.z, accelFactor);

    const prevX = this.position.x;
    const prevZ = this.position.z;

    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;

    const hitWall = this.world.resolveCollision(this.position, this.collisionRadius);
    const movedDx = this.position.x - prevX;
    const movedDz = this.position.z - prevZ;
    const actualMoveDist = Math.hypot(movedDx, movedDz);
    this.distanceTraveled += actualMoveDist;

    const intendedStepDist = Math.hypot(this.velocity.x * dt, this.velocity.z * dt);
    if (hitWall && intendedStepDist > 0.02 && actualMoveDist < intendedStepDist * 0.35) {
      this.audio.playWallBump();
    }

    this.speed = dt > 0.0001 ? actualMoveDist / dt : 0;

    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;

    // Pure Mixamo run whenever moving; relaxed idle when stopped
    const activeRun = this.speed > 0.3;
    this.gait = isSprinting && this.speed > 3.5 ? 'SPRINT' : activeRun ? 'RUN' : 'IDLE';

    const targetIdle = activeRun ? 0 : 1;
    const targetRun = activeRun ? 1 : 0;
    const blendSpeed = 1 - Math.exp(-12.0 * dt);
    this.weights.idle = THREE.MathUtils.lerp(this.weights.idle, targetIdle, blendSpeed);
    this.weights.run = THREE.MathUtils.lerp(this.weights.run, targetRun, blendSpeed);

    if (this.actions.idle) this.actions.idle.setEffectiveWeight(this.weights.idle);
    if (this.actions.run) {
      this.actions.run.setEffectiveWeight(this.weights.run);
      const dirSign = moveAxis < 0 ? -1 : 1;
      const timeScale = isSprinting ? 1.32 : dirSign * THREE.MathUtils.clamp(this.speed / 3.4, 0.72, 1.0);
      this.actions.run.setEffectiveTimeScale(timeScale);
    }

    if (this.mixer) this.mixer.update(dt);

    if (this.speed > 0.45 && this.actions.run) {
      const normPhase = (this.actions.run.time / this.actions.run.getClip().duration) * 2.0;
      const half = Math.floor(normPhase);
      if (half !== this.lastStepHalf) {
        this.lastStepHalf = half;
        this.audio.playFootstep(isSprinting);
      }
    } else {
      this.lastStepHalf = -1;
    }

    return {
      isSprinting: isSprinting && this.speed > 3.5,
      isControlling: isMoving || isTurning,
      stamina: this.stamina,
      gait: this.gait,
    };
  }
}
