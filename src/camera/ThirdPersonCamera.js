import * as THREE from 'three';

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Locked third-person chase camera:
 * - Always stays behind the hero's back and turns immediately whichever way he turns.
 * - Supports optional mouse free-look / pointer-lock peeking, smoothly recentering
 *   behind his back once you stop moving the mouse or move with WASD / Arrow keys.
 * - Raycasts against labyrinth walls so the camera never clips behind walls.
 */
export class ThirdPersonCamera {
  constructor(camera, domElement, world) {
    this.camera = camera;
    this.domElement = domElement;
    this.world = world;

    this.yaw = Math.PI;
    this.lookOffsetYaw = 0;
    this.lastMouseLookAt = -Infinity;
    this.pitch = 0.27;
    this.targetDistance = 2.85;
    this.currentDistance = 2.85;

    this.sensitivity = 0.0022;
    this.baseFov = 62;
    this.sprintFov = 68;

    this.currentPos = new THREE.Vector3();
    this.currentLookAt = new THREE.Vector3();
    this.raycaster = new THREE.Raycaster();
    this.isDragging = false;
    this.enabled = false;

    this._pivot = new THREE.Vector3();
    this._offset = new THREE.Vector3();
    this._rayDir = new THREE.Vector3();
    this._desiredPos = new THREE.Vector3();

    this._onMouseMove = this._handleMouseMove.bind(this);
    this._onMouseDown = this._handleMouseDown.bind(this);
    this._onMouseUp = this._handleMouseUp.bind(this);
    this._onWheel = this._handleWheel.bind(this);

    window.addEventListener('mousemove', this._onMouseMove);
    this.domElement.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    this.domElement.addEventListener('wheel', this._onWheel, { passive: true });
  }

  dispose() {
    window.removeEventListener('mousemove', this._onMouseMove);
    this.domElement.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mouseup', this._onMouseUp);
    this.domElement.removeEventListener('wheel', this._onWheel);
  }

  setEnabled(flag) {
    this.enabled = flag;
    if (!flag) this.isDragging = false;
  }

  setSensitivityScale(scale) {
    this.sensitivity = 0.0022 * scale;
  }

  _writeOffset(dist, out) {
    const horiz = Math.cos(this.pitch) * dist;
    const vert = Math.sin(this.pitch) * dist;
    out.set(Math.sin(this.yaw) * horiz, vert, Math.cos(this.yaw) * horiz);
    return out;
  }

  resetBehindPlayer(playerPos, playerYaw) {
    this.lookOffsetYaw = 0;
    this.yaw = playerYaw + Math.PI;
    this.pitch = 0.27;
    this.currentDistance = this.targetDistance;

    this._pivot.set(playerPos.x, playerPos.y + 1.42, playerPos.z);
    this._writeOffset(this.currentDistance, this._offset);
    this.currentPos.copy(this._pivot).add(this._offset);
    this.currentLookAt.copy(this._pivot);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);
  }

  _handleMouseDown(e) {
    if (!this.enabled) return;
    if (e.button === 0) {
      this.isDragging = true;
      if (document.pointerLockElement !== this.domElement && this.domElement.requestPointerLock) {
        try {
          this.domElement.requestPointerLock();
        } catch {
          // Optional
        }
      }
    }
  }

  _handleMouseUp() {
    this.isDragging = false;
  }

  _handleMouseMove(e) {
    if (!this.enabled) return;
    const locked = document.pointerLockElement === this.domElement;
    if (!locked && !this.isDragging) return;

    if (Math.abs(e.movementX) > 0 || Math.abs(e.movementY) > 0) {
      this.lastMouseLookAt = performance.now();
    }

    this.lookOffsetYaw = normalizeAngle(this.lookOffsetYaw - e.movementX * this.sensitivity);
    this.pitch = THREE.MathUtils.clamp(
      this.pitch + e.movementY * this.sensitivity,
      -0.2,
      1.0
    );
  }

  _handleWheel(e) {
    if (!this.enabled) return;
    this.targetDistance = THREE.MathUtils.clamp(
      this.targetDistance + e.deltaY * 0.002,
      1.9,
      4.3
    );
  }

  updatePlaying(dt, playerPos, playerYaw, isSprinting, isControlling) {
    // Always keep camera directly behind hero's back; temporarily allow mouse peek then snap back
    const recentlyLooked = performance.now() - this.lastMouseLookAt < 400;
    if (isControlling || !recentlyLooked) {
      this.lookOffsetYaw = THREE.MathUtils.lerp(
        this.lookOffsetYaw,
        0,
        1 - Math.exp(-8.0 * dt)
      );
    }

    const behindYaw = playerYaw + Math.PI + this.lookOffsetYaw;
    const yawDiff = normalizeAngle(behindYaw - this.yaw);
    this.yaw = normalizeAngle(this.yaw + yawDiff * (1 - Math.exp(-16.0 * dt)));

    this._pivot.set(playerPos.x, playerPos.y + 1.42, playerPos.z);
    this._writeOffset(this.targetDistance, this._offset);
    this._rayDir.copy(this._offset).normalize();

    let safeDist = this.targetDistance;
    if (this.world.wallMeshes.length > 0) {
      this.raycaster.set(this._pivot, this._rayDir);
      this.raycaster.near = 0.05;
      this.raycaster.far = this.targetDistance + 0.25;
      const hits = this.raycaster.intersectObjects(this.world.wallMeshes, false);
      if (hits.length > 0) {
        safeDist = Math.max(0.75, hits[0].distance - 0.28);
      }
    }

    const distLerpSpeed = safeDist < this.currentDistance ? 18 : 7;
    this.currentDistance = THREE.MathUtils.lerp(
      this.currentDistance,
      safeDist,
      1 - Math.exp(-distLerpSpeed * dt)
    );

    this._writeOffset(this.currentDistance, this._offset);
    this._desiredPos.copy(this._pivot).add(this._offset);
    this._desiredPos.y = Math.max(0.35, this._desiredPos.y);

    this.currentPos.lerp(this._desiredPos, 1 - Math.exp(-16 * dt));
    this.currentLookAt.lerp(this._pivot, 1 - Math.exp(-18 * dt));

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);

    const targetFov = isSprinting ? this.sprintFov : this.baseFov;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, 1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
    }
  }

  updateCinematicMenu(elapsed) {
    const angle = elapsed * 0.14;
    const radius = 22.5;
    this.camera.position.set(
      Math.sin(angle) * radius,
      15.0 + Math.sin(elapsed * 0.3) * 1.5,
      Math.cos(angle) * radius
    );
    this.camera.lookAt(0, 1.0, 0);
  }

  updateVictoryOrbit(dt, elapsed, targetPos) {
    const angle = elapsed * 0.55;
    const radius = 4.2;
    this._desiredPos.set(
      targetPos.x + Math.sin(angle) * radius,
      targetPos.y + 2.3,
      targetPos.z + Math.cos(angle) * radius
    );
    this._pivot.set(targetPos.x, targetPos.y + 1.2, targetPos.z);
    this.currentPos.lerp(this._desiredPos, 1 - Math.exp(-3.5 * dt));
    this.currentLookAt.lerp(this._pivot, 1 - Math.exp(-5 * dt));
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);
  }
}
