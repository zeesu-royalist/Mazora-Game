import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import './styles/main.css';

import { AudioManager } from './audio/AudioManager.js';
import { LEVELS } from './world/LevelConfig.js';
import { LabyrinthWorld } from './world/LabyrinthWorld.js';
import { HorrorManager } from './world/HorrorManager.js';
import { PlayerController } from './player/PlayerController.js';
import { ThirdPersonCamera } from './camera/ThirdPersonCamera.js';
import { UIManager } from './ui/UIManager.js';

class MazoraGame {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.state = 'LOADING'; // LOADING | MENU | PLAYING | PAUSED | VICTORY
    this.wasPointerLocked = false;

    this.currentLevel = LEVELS[0];
    this.runElapsedMs = 0;
    this.clock = new THREE.Clock();
    this.totalElapsed = 0;
    this.lastLockedWarnMs = 0;

    this.audio = new AudioManager();
    this.ui = new UIManager();

    this._initRendererAndScene();
    this.world = new LabyrinthWorld(this.scene);
    this.horror = new HorrorManager(this.scene, this.world, this.audio);
    this.player = new PlayerController(this.scene, this.world, this.audio);
    this.tpCamera = new ThirdPersonCamera(this.camera, this.canvas, this.world);

    this._bindUIEvents();
    this._boot();
  }

  _initRendererAndScene() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090d16);
    this.scene.fog = new THREE.FogExp2(0x0b111e, 0.032);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
    this.scene.environmentIntensity = 0.38;
    roomEnv.dispose();
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.12,
      145
    );

    this.hemiLight = new THREE.HemisphereLight(0x6e8ec4, 0x241d15, 0.65);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xc8dcff, 1.85);
    this.sunLight.position.set(18, 30, -16);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 82;
    this.sunLight.shadow.camera.left = -24;
    this.sunLight.shadow.camera.right = 24;
    this.sunLight.shadow.camera.top = 24;
    this.sunLight.shadow.camera.bottom = -24;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);
  }

  async _boot() {
    try {
      this.ui.setLoadingProgress(0.06, 'Loading labyrinth geometry...');
      await this.world.loadAssets((p) => {
        this.ui.setLoadingProgress(0.06 + p * 0.34, 'Extracting labyrinth architecture...');
      });

      this.ui.setLoadingProgress(0.42, 'Loading character model & animations...');
      await this.player.load((p) => {
        this.ui.setLoadingProgress(0.42 + p * 0.28, 'Preparing character rig...');
      });

      this.ui.setLoadingProgress(0.72, 'Summoning labyrinth horrors...');
      await this.horror.loadAssets((p) => {
        this.ui.setLoadingProgress(0.72 + p * 0.26, 'Loading horror entities...');
      });

      this.mountLevel(LEVELS[0]);
      this.ui.initLevelCards((lvl) => {
        this.audio.init();
        this.audio.playUiClick();
        this.mountLevel(lvl);
      });

      this.ui.setLoadingProgress(1, 'Ready!');
      this.state = 'MENU';
      this.ui.showScreen('title');
      this._animate();
    } catch (err) {
      console.error('Failed to initialize Mazora:', err);
      this.ui.setLoadingProgress(0, 'Failed to load 3D assets. Check console.');
    }
  }

  mountLevel(levelConfig) {
    this.currentLevel = levelConfig;
    this.world.loadLevel(levelConfig, {
      sunLight: this.sunLight,
      hemiLight: this.hemiLight,
    });
    this.player.applyLevelTuning(levelConfig);
    this.player.spawnAt(this.world.startPosition, this.world.startYaw);
    this.tpCamera.resetBehindPlayer(this.player.position, this.player.yaw);
    this.horror.configureForLevel(levelConfig);
    if (this.state === 'MENU') this.horror.clearActive();
  }

  _bindUIEvents() {
    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    document.getElementById('btn-start').addEventListener('click', () => {
      this.audio.init();
      this.audio.playUiClick();
      this.startLevel(this.ui.selectedLevelId);
    });

    document.getElementById('btn-controls-toggle').addEventListener('click', () => {
      this.audio.init();
      this.audio.playUiClick();
      document.getElementById('title-controls-box').classList.toggle('collapsed');
    });

    document.getElementById('btn-resume').addEventListener('click', () => {
      this.audio.playUiClick();
      this.resumeGame();
    });

    document.getElementById('btn-respawn').addEventListener('click', () => {
      this.audio.playUiClick();
      this.respawnAtCheckpoint();
      this.resumeGame();
    });

    document.getElementById('btn-restart').addEventListener('click', () => {
      this.audio.playUiClick();
      this.startLevel(this.currentLevel.id);
    });

    document.getElementById('btn-pause-menu').addEventListener('click', () => {
      this.audio.playUiClick();
      this.returnToMenu();
    });

    document.getElementById('btn-fullscreen-pause').addEventListener('click', () => {
      this.audio.playUiClick();
      this.toggleFullscreen();
    });

    document.getElementById('btn-next-level').addEventListener('click', () => {
      this.audio.playUiClick();
      const nextId = Math.min(LEVELS.length, this.currentLevel.id + 1);
      this.ui.selectedLevelId = nextId;
      this.ui.renderLevelCards();
      this.startLevel(nextId);
    });

    document.getElementById('btn-play-again').addEventListener('click', () => {
      this.audio.playUiClick();
      this.startLevel(this.currentLevel.id);
    });

    document.getElementById('btn-victory-menu').addEventListener('click', () => {
      this.audio.playUiClick();
      this.returnToMenu();
    });

    document.getElementById('btn-hud-map').addEventListener('click', () => {
      this.audio.playUiClick();
      this.ui.toggleMinimap();
    });

    document.getElementById('btn-hud-audio').addEventListener('click', () => {
      this.audio.init();
      const muted = this.audio.toggleMute();
      this.ui.setAudioLabel(muted);
    });

    document.getElementById('btn-hud-fullscreen').addEventListener('click', () => {
      this.audio.playUiClick();
      this.toggleFullscreen();
    });

    document.getElementById('btn-hud-pause').addEventListener('click', () => {
      this.audio.playUiClick();
      this.pauseGame();
    });

    document.getElementById('slider-music').addEventListener('input', (e) => {
      this.audio.setMusicVolume(Number(e.target.value) / 100);
    });

    document.getElementById('slider-sfx').addEventListener('input', (e) => {
      this.audio.setSfxVolume(Number(e.target.value) / 100);
    });

    document.getElementById('slider-sens').addEventListener('input', (e) => {
      this.tpCamera.setSensitivityScale(Number(e.target.value) / 100);
    });

    document.getElementById('toggle-shadows').addEventListener('change', (e) => {
      const enabled = e.target.checked;
      this.renderer.shadowMap.enabled = enabled;
      this.sunLight.castShadow = enabled;
      this.scene.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          obj.material.needsUpdate = true;
        }
      });
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyF') {
        this.toggleFullscreen();
      } else if (e.code === 'KeyM' && this.state === 'PLAYING') {
        this.ui.toggleMinimap();
      } else if (e.code === 'KeyR' && this.state === 'PLAYING') {
        this.respawnAtCheckpoint();
      } else if (e.code === 'Escape' || e.code === 'KeyP') {
        if (this.state === 'PLAYING') {
          this.pauseGame();
        } else if (this.state === 'PAUSED') {
          this.resumeGame();
        }
      }
    });

    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      if (this.wasPointerLocked && !locked && this.state === 'PLAYING') {
        this.pauseGame();
      }
      this.wasPointerLocked = locked;
    });
  }

  startLevel(levelId) {
    const unlocked = this.ui.getUnlockedLevel();
    const safeId = Math.min(levelId, unlocked);
    const levelConfig = LEVELS.find((l) => l.id === safeId) || LEVELS[0];
    this.mountLevel(levelConfig);

    this.player.distanceTraveled = 0;
    this.player.resetInputs();
    this.ui.setActiveLevelHud(levelConfig);

    this.runElapsedMs = 0;
    this.lastLockedWarnMs = 0;
    this.state = 'PLAYING';
    this.tpCamera.setEnabled(true);
    this.audio.setPaused(false);
    this.ui.showScreen('none');

    if (levelConfig.requiredSeals > 0) {
      this.ui.showToast(
        `Level ${levelConfig.id}: Ignite ${levelConfig.requiredSeals} Ancient Seals to unseal the Exit!`
      );
    } else {
      this.ui.showToast(`Level ${levelConfig.id}: Find the Exit Gate!`);
    }

    this._requestPointerLock();
  }

  returnToMenu() {
    this.state = 'MENU';
    this.horror.clearActive();
    this.ui.horrorOverlay && (this.ui.horrorOverlay.style.opacity = '0');
    this.player.resetInputs();
    this.tpCamera.setEnabled(false);
    this._exitPointerLock();
    this.audio.setPaused(false);
    this.ui.renderLevelCards();
    this.ui.showScreen('title');
  }

  pauseGame() {
    if (this.state !== 'PLAYING') return;
    this.state = 'PAUSED';
    this.player.resetInputs();
    this.tpCamera.setEnabled(false);
    this.audio.setPaused(true);
    this.ui.showScreen('pause');
    this._exitPointerLock();
  }

  resumeGame() {
    if (this.state !== 'PAUSED') return;
    this.state = 'PLAYING';
    this.tpCamera.setEnabled(true);
    this.audio.setPaused(false);
    this.ui.showScreen('none');
    this._requestPointerLock();
  }

  respawnAtCheckpoint() {
    if (!this.world.activeRespawn) return;
    this.player.spawnAt(this.world.activeRespawn.position, this.world.activeRespawn.yaw);
    this.tpCamera.resetBehindPlayer(this.player.position, this.player.yaw);
    this.audio.playCheckpoint();
    this.ui.showToast('Returned to last checkpoint');
  }

  triggerVictory() {
    if (this.state !== 'PLAYING') return;
    this.state = 'VICTORY';
    this.horror.clearActive();
    if (this.ui.horrorOverlay) this.ui.horrorOverlay.style.opacity = '0';
    this.player.resetInputs();
    this.tpCamera.setEnabled(false);
    this._exitPointerLock();
    this.audio.playVictory();

    const isRecord = this.ui.saveBestTime(this.currentLevel.id, this.runElapsedMs);
    if (this.currentLevel.id < LEVELS.length) {
      this.ui.unlockUpTo(this.currentLevel.id + 1);
    }
    this.ui.showVictory({
      levelConfig: this.currentLevel,
      elapsedMs: this.runElapsedMs,
      sealsLit: this.world.getActivatedSealCount(),
      totalSeals: this.world.seals.length,
      checkpointsLit: this.world.getActivatedCheckpointCount(),
      totalCheckpoints: this.world.checkpoints.length,
      distanceMeters: this.player.distanceTraveled,
      isRecord,
      hasNextLevel: this.currentLevel.id < LEVELS.length,
    });
  }

  _requestPointerLock() {
    if (document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
      try {
        this.canvas.requestPointerLock();
      } catch {
        // Optional
      }
    }
  }

  _exitPointerLock() {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  _animate() {
    requestAnimationFrame(() => this._animate());

    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.totalElapsed += dt;

    if (this.state === 'MENU') {
      this.world.update(dt, this.totalElapsed, null);
      this.tpCamera.updateCinematicMenu(this.totalElapsed);
    } else if (this.state === 'PLAYING') {
      this.runElapsedMs += dt * 1000;

      const playerState = this.player.update(dt);
      this.tpCamera.updatePlaying(
        dt,
        this.player.position,
        this.player.yaw,
        playerState.isSprinting,
        playerState.isControlling
      );

      const events = this.world.update(dt, this.totalElapsed, this.player.position);

      if (events.newlyActivatedSeal !== null) {
        this.audio.playCheckpoint();
        if (events.justUnlockedExit) {
          this.ui.showToast('All Seals Broken — Exit Gate Unsealed!');
        } else {
          const rem = this.world.seals.length - this.world.getActivatedSealCount();
          this.ui.showToast(`Seal ${events.newlyActivatedSeal} Ignited (${rem} remaining)`);
        }
      }

      if (events.newlyActivatedCheckpoint !== null) {
        this.audio.playCheckpoint();
        this.ui.showToast(`Checkpoint ${events.newlyActivatedCheckpoint} Activated!`);
      }

      if (events.blockedByLockedExit && this.runElapsedMs - this.lastLockedWarnMs > 2600) {
        this.lastLockedWarnMs = this.runElapsedMs;
        const rem = this.world.seals.length - this.world.getActivatedSealCount();
        this.audio.playWallBump();
        this.ui.showToast(`Exit Sealed! Ignite ${rem} more Ancient Seal${rem > 1 ? 's' : ''}`, 'warn');
      }

      if (events.reachedExit) {
        this.triggerVictory();
      }

      const horrorEvents = this.horror.update(
        dt,
        this.totalElapsed,
        this.player.position,
        this.player.yaw
      );
      // Flicker hero's horror flashlight when a monster is close
      if (this.player.flashlight) {
        if (horrorEvents.danger01 > 0.25) {
          const flick = Math.sin(this.totalElapsed * 47) * Math.cos(this.totalElapsed * 31);
          this.player.flashlight.intensity = flick > -0.35 ? 22 : 5;
        } else {
          this.player.flashlight.intensity = 22;
        }
      }
      if (horrorEvents.spawnedType) {
        const name = horrorEvents.spawnedType === 'girl' ? 'Horror Girl' : 'Smily Monster';
        this.ui.showToast(`RUN! ${name} emerged nearby — Use W + Space!`, 'warn');
      }
      if (horrorEvents.attackedBy) {
        this.audio.playHorrorAttack();
        this.ui.triggerDamageFlash();
        this.horror.clearActive();
        this.horror.graceTimer = 3.5;
        if (this.world.activeRespawn) {
          this.player.spawnAt(this.world.activeRespawn.position, this.world.activeRespawn.yaw);
          this.tpCamera.resetBehindPlayer(this.player.position, this.player.yaw);
        }
        const attacker = horrorEvents.attackedBy === 'girl' ? 'Horror Girl' : 'Smily Monster';
        this.ui.showToast(`Caught by ${attacker}! Escaped back to checkpoint!`, 'warn');
      }

      this.ui.updateHud({
        levelConfig: this.currentLevel,
        elapsedMs: this.runElapsedMs,
        sealsLit: this.world.getActivatedSealCount(),
        totalSeals: this.world.seals.length,
        checkpointsLit: this.world.getActivatedCheckpointCount(),
        totalCheckpoints: this.world.checkpoints.length,
        stamina: playerState.stamina,
        gait: playerState.gait,
        isSprinting: playerState.isSprinting,
        danger01: horrorEvents.danger01,
        pointerLocked: document.pointerLockElement === this.canvas,
      });

      this.ui.drawMinimap(
        this.world,
        this.player.position,
        this.player.yaw,
        this.horror.activeEntities
      );
    } else if (this.state === 'PAUSED') {
      this.world.update(dt * 0.25, this.totalElapsed, null);
    } else if (this.state === 'VICTORY') {
      this.world.update(dt, this.totalElapsed, null);
      this.player.resetInputs();
      this.player.update(dt);
      this.tpCamera.updateVictoryOrbit(dt, this.totalElapsed, this.player.position);
    }

    this.renderer.render(this.scene, this.camera);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new MazoraGame();
});
