import { LEVELS } from '../world/LevelConfig.js';

const BEST_TIME_PREFIX = 'mazora_best_time_lvl_';
const UNLOCKED_LEVEL_KEY = 'mazora_unlocked_level';

/**
 * Manages UI overlays, 3-level selection, objective HUD (Seals + Checkpoints),
 * fog-of-war minimap rendering, toast alerts, and per-level best-time persistence.
 */
export class UIManager {
  constructor() {
    this.screens = {
      loading: document.getElementById('loading-screen'),
      title: document.getElementById('title-screen'),
      pause: document.getElementById('pause-screen'),
      victory: document.getElementById('victory-screen'),
    };
    this.hud = document.getElementById('hud');

    this.loadingBar = document.getElementById('loading-bar');
    this.loadingStatus = document.getElementById('loading-status');

    this.levelSelectorEl = document.getElementById('level-selector');
    this.levelDescEl = document.getElementById('level-desc');
    this.btnStart = document.getElementById('btn-start');

    this.hudLevelBadge = document.getElementById('hud-level-badge');
    this.pauseLevelBadge = document.getElementById('pause-level-badge');
    this.timerEl = document.getElementById('hud-timer');
    this.bestEl = document.getElementById('hud-best');

    this.objLabel = document.getElementById('hud-obj-label');
    this.objPipsWrap = document.getElementById('hud-obj-pips');
    this.objText = document.getElementById('hud-obj-text');

    this.staminaBar = document.getElementById('hud-stamina-bar');
    this.gaitBadge = document.getElementById('hud-gait');
    this.sprintOverlay = document.getElementById('sprint-overlay');
    this.horrorOverlay = document.getElementById('horror-overlay');
    this.damageFlash = document.getElementById('damage-flash');
    this.pointerPrompt = document.getElementById('pointer-prompt');
    this.toastContainer = document.getElementById('toast-container');

    this.minimapWrap = document.getElementById('minimap-wrap');
    this.minimapCanvas = document.getElementById('minimap-canvas');
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    this.minimapVisible = true;

    this.btnAudio = document.getElementById('btn-hud-audio');
    this.victoryTitle = document.getElementById('victory-title');
    this.victorySubtitle = document.getElementById('victory-subtitle');
    this.victoryTime = document.getElementById('victory-time');
    this.victoryObjLabel = document.getElementById('victory-obj-label');
    this.victoryCheckpoints = document.getElementById('victory-checkpoints');
    this.victoryDistance = document.getElementById('victory-distance');
    this.victoryStars = document.getElementById('victory-stars');
    this.victoryRecordBadge = document.getElementById('victory-record-badge');
    this.btnNextLevel = document.getElementById('btn-next-level');

    this.selectedLevelId = 1;
    this.onSelectLevel = null;
  }

  initLevelCards(onSelect) {
    this.onSelectLevel = onSelect;
    this.renderLevelCards();
  }

  getUnlockedLevel() {
    const raw = Number(localStorage.getItem(UNLOCKED_LEVEL_KEY));
    if (!Number.isFinite(raw) || raw < 1) return 1;
    return Math.min(LEVELS.length, Math.floor(raw));
  }

  unlockUpTo(levelId) {
    const next = Math.min(LEVELS.length, Math.max(this.getUnlockedLevel(), levelId));
    localStorage.setItem(UNLOCKED_LEVEL_KEY, String(next));
    this.renderLevelCards();
    return next;
  }

  renderLevelCards() {
    if (!this.levelSelectorEl) return;
    const unlockedLevel = this.getUnlockedLevel();
    if (this.selectedLevelId > unlockedLevel) {
      this.selectedLevelId = unlockedLevel;
    }

    this.levelSelectorEl.innerHTML = '';

    for (const lvl of LEVELS) {
      const isLocked = lvl.id > unlockedLevel;
      const card = document.createElement('button');
      card.type = 'button';
      card.disabled = isLocked;
      card.className = `level-card ${lvl.id === this.selectedLevelId ? 'selected' : ''} ${isLocked ? 'locked' : ''}`;
      const diffClass = isLocked
        ? 'locked'
        : lvl.difficulty === 'VERY TOUGH'
          ? 'extreme'
          : lvl.difficulty === 'TOUGH'
            ? 'tough'
            : '';
      const best = this.getBestTime(lvl.id);
      const footerText = isLocked
        ? `Unlock: Beat Level ${lvl.id - 1}`
        : `BEST: ${best !== null ? this.formatTime(best) : '--:--.--'}`;

      card.innerHTML = `
        <div class="level-card-top">
          <span class="level-num">LEVEL ${lvl.id}</span>
          <span class="diff-pill ${diffClass}">${isLocked ? 'LOCKED' : lvl.difficulty}</span>
        </div>
        <div class="level-name">${lvl.name}</div>
        <div class="level-sub">${lvl.subtitle}</div>
        <div class="level-best">${footerText}</div>
      `;

      if (!isLocked) {
        card.addEventListener('click', () => {
          this.selectedLevelId = lvl.id;
          this.renderLevelCards();
          this.onSelectLevel?.(lvl);
        });
      }
      this.levelSelectorEl.appendChild(card);
    }

    const activeLvl = LEVELS.find((l) => l.id === this.selectedLevelId) || LEVELS[0];
    if (this.levelDescEl) this.levelDescEl.textContent = activeLvl.description;
    if (this.btnStart) {
      this.btnStart.querySelector('span').textContent = `Enter Level ${activeLvl.id}`;
    }
  }

  setActiveLevelHud(levelConfig) {
    if (this.hudLevelBadge) {
      this.hudLevelBadge.textContent = `LVL ${levelConfig.id} · ${levelConfig.difficulty}`;
    }
    if (this.pauseLevelBadge) {
      this.pauseLevelBadge.textContent = `LEVEL ${levelConfig.id} PAUSED`;
    }
    const best = this.getBestTime(levelConfig.id);
    if (this.bestEl) {
      this.bestEl.textContent = `BEST: ${best !== null ? this.formatTime(best) : '--:--.--'}`;
    }

    // Build objective pips (Seals if required, otherwise Checkpoints)
    const usesSeals = levelConfig.requiredSeals > 0;
    const pipTotal = usesSeals ? levelConfig.requiredSeals : levelConfig.checkpointCount;
    if (this.objLabel) {
      this.objLabel.textContent = usesSeals ? 'ANCIENT SEALS' : 'CHECKPOINTS';
    }
    if (this.objPipsWrap) {
      this.objPipsWrap.innerHTML = '';
      for (let i = 0; i < pipTotal; i++) {
        const pip = document.createElement('span');
        pip.className = `pip ${usesSeals ? 'seal' : ''}`;
        this.objPipsWrap.appendChild(pip);
      }
    }
  }

  setLoadingProgress(pct, label) {
    if (this.loadingBar) this.loadingBar.style.width = `${Math.round(pct * 100)}%`;
    if (label && this.loadingStatus) this.loadingStatus.textContent = label;
  }

  showScreen(name) {
    Object.entries(this.screens).forEach(([key, el]) => {
      if (el) el.classList.toggle('active', key === name);
    });
    if (this.hud) {
      this.hud.classList.toggle('hidden', name !== 'none');
    }
  }

  formatTime(ms) {
    const totalCs = Math.floor(ms / 10);
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const sec = totalSec % 60;
    const min = Math.floor(totalSec / 60);
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  }

  getBestTime(levelId) {
    const raw = localStorage.getItem(`${BEST_TIME_PREFIX}${levelId}`);
    return raw ? Number(raw) : null;
  }

  saveBestTime(levelId, ms) {
    const prev = this.getBestTime(levelId);
    const isRecord = prev === null || ms < prev;
    if (isRecord) {
      localStorage.setItem(`${BEST_TIME_PREFIX}${levelId}`, String(Math.round(ms)));
    }
    this.renderLevelCards();
    return isRecord;
  }

  updateHud({
    levelConfig,
    elapsedMs,
    sealsLit,
    totalSeals,
    checkpointsLit,
    totalCheckpoints,
    stamina,
    gait,
    isSprinting,
    danger01 = 0,
    pointerLocked,
  }) {
    if (this.timerEl) this.timerEl.textContent = this.formatTime(elapsedMs);

    const usesSeals = levelConfig.requiredSeals > 0;
    const litCount = usesSeals ? sealsLit : checkpointsLit;
    const totalCount = usesSeals ? totalSeals : totalCheckpoints;

    if (this.objPipsWrap) {
      Array.from(this.objPipsWrap.children).forEach((pip, idx) => {
        pip.classList.toggle('lit', idx < litCount);
      });
    }
    if (this.objText) {
      if (usesSeals) {
        this.objText.textContent =
          litCount >= totalCount ? 'EXIT UNSEALED!' : `${litCount} / ${totalCount} SEALS`;
      } else {
        this.objText.textContent = `${litCount} / ${totalCount} LIT`;
      }
    }

    if (this.staminaBar) {
      this.staminaBar.style.width = `${Math.round(stamina * 100)}%`;
      this.staminaBar.classList.toggle('low', stamina < 0.28);
    }
    if (this.gaitBadge) this.gaitBadge.textContent = gait;
    if (this.sprintOverlay) this.sprintOverlay.classList.toggle('active', isSprinting);
    if (this.horrorOverlay) {
      this.horrorOverlay.style.opacity = danger01 > 0.02 ? (danger01 * 0.95).toFixed(3) : '0';
    }
    if (this.pointerPrompt) this.pointerPrompt.classList.toggle('hidden', pointerLocked);
  }

  triggerDamageFlash() {
    if (!this.damageFlash) return;
    this.damageFlash.classList.remove('active');
    void this.damageFlash.offsetWidth;
    this.damageFlash.classList.add('active');
  }

  toggleMinimap() {
    this.minimapVisible = !this.minimapVisible;
    if (this.minimapWrap) {
      this.minimapWrap.classList.toggle('hidden', !this.minimapVisible);
    }
  }

  setAudioLabel(muted) {
    if (this.btnAudio) this.btnAudio.textContent = muted ? 'MUTED' : 'SOUND ON';
  }

  showToast(message, variant = 'normal') {
    if (!this.toastContainer) return;
    // Prevent duplicate rapid spam
    if (this.toastContainer.children.length >= 2) {
      this.toastContainer.firstElementChild.remove();
    }
    const el = document.createElement('div');
    el.className = `toast ${variant === 'warn' ? 'warn' : ''}`;
    el.textContent = message;
    this.toastContainer.appendChild(el);
    window.setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.35s ease';
      window.setTimeout(() => el.remove(), 380);
    }, 2400);
  }

  showVictory({
    levelConfig,
    elapsedMs,
    sealsLit,
    totalSeals,
    checkpointsLit,
    totalCheckpoints,
    distanceMeters,
    isRecord,
    hasNextLevel,
  }) {
    const isFinalCampaign = !hasNextLevel;
    this.victoryTitle.textContent = isFinalCampaign
      ? 'ALL LABYRINTHS CONQUERED'
      : `LEVEL ${levelConfig.id} ESCAPED`;
    this.victorySubtitle.textContent = isFinalCampaign
      ? `You mastered ${levelConfig.name} and escaped Mazora!`
      : `Cleared "${levelConfig.name}". Ready for the next challenge?`;

    this.victoryTime.textContent = this.formatTime(elapsedMs);
    if (totalSeals > 0) {
      this.victoryObjLabel.textContent = 'SEALS BROKEN';
      this.victoryCheckpoints.textContent = `${sealsLit} / ${totalSeals}`;
    } else {
      this.victoryObjLabel.textContent = 'CHECKPOINTS';
      this.victoryCheckpoints.textContent = `${checkpointsLit} / ${totalCheckpoints}`;
    }
    this.victoryDistance.textContent = `${Math.round(distanceMeters)} m`;
    this.victoryRecordBadge.classList.toggle('hidden', !isRecord);

    const [t3, t2] = levelConfig.starThresholdsSec;
    const sec = elapsedMs / 1000;
    this.victoryStars.textContent = sec <= t3 ? '★★★' : sec <= t2 ? '★★☆' : '★☆☆';

    if (this.btnNextLevel) {
      this.btnNextLevel.classList.toggle('hidden', !hasNextLevel);
      if (hasNextLevel) {
        this.btnNextLevel.textContent = `Proceed to Level ${levelConfig.id + 1} →`;
      }
    }

    this.showScreen('victory');
  }

  drawMinimap(world, playerPos, playerYaw, horrorEntities = []) {
    if (!this.minimapVisible || !this.minimapCtx || !world.navGrid.length) return;
    const ctx = this.minimapCtx;
    const w = this.minimapCanvas.width;
    const h = this.minimapCanvas.height;
    const pad = 10;
    const cellPx = (w - pad * 2) / world.gridCols;

    ctx.clearRect(0, 0, w, h);

    for (let r = 0; r < world.gridRows; r++) {
      for (let c = 0; c < world.gridCols; c++) {
        const visited = world.visitedCells.has(`${r},${c}`);
        const x = pad + c * cellPx;
        const y = pad + r * cellPx;
        ctx.fillStyle = visited ? 'rgba(228, 184, 99, 0.14)' : 'rgba(14, 18, 28, 0.85)';
        ctx.fillRect(x, y, cellPx, cellPx);
      }
    }

    ctx.strokeStyle = 'rgba(228, 184, 99, 0.85)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let r = 0; r < world.gridRows; r++) {
      for (let c = 0; c < world.gridCols; c++) {
        if (!world.visitedCells.has(`${r},${c}`)) continue;
        const cell = world.navGrid[r][c];
        const x = pad + c * cellPx;
        const y = pad + r * cellPx;
        if (cell.n) {
          ctx.moveTo(x, y);
          ctx.lineTo(x + cellPx, y);
        }
        if (cell.s) {
          ctx.moveTo(x, y + cellPx);
          ctx.lineTo(x + cellPx, y + cellPx);
        }
        if (cell.w) {
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + cellPx);
        }
        if (cell.e) {
          ctx.moveTo(x + cellPx, y);
          ctx.lineTo(x + cellPx, y + cellPx);
        }
      }
    }
    ctx.stroke();

    // Start marker
    ctx.fillStyle = '#7ea6ff';
    ctx.beginPath();
    ctx.arc(
      pad + (world.startCell.c + 0.5) * cellPx,
      pad + (world.startCell.r + 0.5) * cellPx,
      3,
      0,
      Math.PI * 2
    );
    ctx.fill();

    // Exit marker (crimson if sealed, gold if unlocked)
    ctx.fillStyle = world.isExitUnlocked() ? '#ffd98e' : '#ff5b77';
    ctx.beginPath();
    ctx.arc(
      pad + (world.exitCell.c + 0.5) * cellPx,
      pad + (world.exitCell.r + 0.5) * cellPx,
      3.8,
      0,
      Math.PI * 2
    );
    ctx.fill();

    // Seal Runes (only revealed once visited or on Level 2 faint radar; hidden in Level 3 until visited)
    for (const s of world.seals) {
      const visited = world.visitedCells.has(`${s.cell.r},${s.cell.c}`);
      if (world.currentLevel?.id === 3 && !visited && !s.activated) continue;
      const sx = pad + (s.cell.c + 0.5) * cellPx;
      const sy = pad + (s.cell.r + 0.5) * cellPx;
      ctx.fillStyle = s.activated ? '#3dd6a3' : '#ff5b77';
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-3, -3, 6, 6);
      ctx.restore();
    }

    // Checkpoints
    for (const cp of world.checkpoints) {
      if (!cp.activated && !world.visitedCells.has(`${cp.cell.r},${cp.cell.c}`)) continue;
      ctx.fillStyle = cp.activated ? '#3dd6a3' : '#f0a742';
      ctx.beginPath();
      ctx.arc(
        pad + (cp.cell.c + 0.5) * cellPx,
        pad + (cp.cell.r + 0.5) * cellPx,
        2.8,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }

    // Active horror entities nearby
    if (horrorEntities && horrorEntities.length > 0) {
      for (const ent of horrorEntities) {
        const d = Math.hypot(playerPos.x - ent.position.x, playerPos.z - ent.position.z);
        if (d > 14 && world.currentLevel?.id === 3) continue;
        const ex = pad + ((ent.position.x - world.bounds.minX) / world.cellSize) * cellPx;
        const ey = pad + ((ent.position.z - world.bounds.minZ) / world.cellSize) * cellPx;
        ctx.fillStyle = '#ff2947';
        ctx.beginPath();
        ctx.arc(ex, ey, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Player arrow
    const px = pad + ((playerPos.x - world.bounds.minX) / world.cellSize) * cellPx;
    const py = pad + ((playerPos.z - world.bounds.minZ) / world.cellSize) * cellPx;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-playerYaw);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, 5.5);
    ctx.lineTo(-4, -4);
    ctx.lineTo(0, -2);
    ctx.lineTo(4, -4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
