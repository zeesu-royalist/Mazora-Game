/**
 * Procedural Web Audio synthesizer for MAZORA.
 * Produces atmospheric music, labyrinth wind ambience, stone footsteps,
 * checkpoint chimes, wall impacts, UI clicks, and victory fanfare.
 */
export class AudioManager {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.musicGain = null;
    this.sfxGain = null;

    this.musicVolume = 0.65;
    this.sfxVolume = 0.8;
    this.muted = false;
    this.initialized = false;
    this.ambienceStarted = false;

    this.padOscs = [];
    this.arpeggioTimer = null;
    this.lastBumpTime = 0;
    this.lastHeartbeatTime = 0;
    this.noteStep = 0;
  }

  /** Must be called on a user gesture (click / keydown). */
  init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 1;
    this.masterGain.connect(this.ctx.destination);

    this.musicGain = this.ctx.createGain();
    this.musicGain.gain.value = this.musicVolume * 0.45;
    this.musicGain.connect(this.masterGain);

    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = this.sfxVolume * 0.75;
    this.sfxGain.connect(this.masterGain);

    this.initialized = true;
    this.startAmbienceAndMusic();
  }

  setMusicVolume(val01) {
    this.musicVolume = Math.max(0, Math.min(1, val01));
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(this.musicVolume * 0.45, this.ctx.currentTime, 0.08);
    }
  }

  setSfxVolume(val01) {
    this.sfxVolume = Math.max(0, Math.min(1, val01));
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.sfxVolume * 0.75, this.ctx.currentTime, 0.08);
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.08);
    }
    return this.muted;
  }

  setPaused(isPaused) {
    if (!this.musicGain || !this.ctx) return;
    const target = isPaused ? this.musicVolume * 0.18 : this.musicVolume * 0.45;
    this.musicGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.2);
  }

  startAmbienceAndMusic() {
    if (this.ambienceStarted || !this.ctx) return;
    this.ambienceStarted = true;

    const now = this.ctx.currentTime;

    // 1. Deep atmospheric labyrinth pad (D minor 9th drone)
    const padFilter = this.ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 380;
    padFilter.Q.value = 1.4;
    padFilter.connect(this.musicGain);

    // Slow LFO sweeping pad filter cutoff
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 0.07;
    lfoGain.gain.value = 160;
    lfo.connect(lfoGain);
    lfoGain.connect(padFilter.frequency);
    lfo.start(now);

    const droneFreqs = [73.42, 110.0, 146.83, 174.61, 220.0]; // D2, A2, D3, F3, A3
    droneFreqs.forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.value = freq;
      osc.detune.value = (i - 2) * 4.5;
      gain.gain.value = i === 0 ? 0.14 : 0.06;
      osc.connect(gain);
      gain.connect(padFilter);
      osc.start(now);
      this.padOscs.push(osc);
    });

    // 2. Environmental cavern wind bed (filtered noise)
    const bufferSize = this.ctx.sampleRate * 3;
    const noiseBuf = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.03 * white) / 1.03;
      data[i] = lastOut * 2.5;
    }

    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = noiseBuf;
    windSrc.loop = true;

    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 260;
    windFilter.Q.value = 1.8;

    const windGain = this.ctx.createGain();
    windGain.gain.value = 0.14;

    const windLfo = this.ctx.createOscillator();
    const windLfoGain = this.ctx.createGain();
    windLfo.frequency.value = 0.11;
    windLfoGain.gain.value = 110;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(windFilter.frequency);
    windLfo.start(now);

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(this.sfxGain);
    windSrc.start(now);

    // 3. Sparse mysterious labyrinth chimes
    const scale = [293.66, 349.23, 440.0, 523.25, 659.25, 587.33, 440.0, 392.0];
    this.arpeggioTimer = window.setInterval(() => {
      if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
      if (Math.random() < 0.25) return; // organic breathing rests
      const freq = scale[this.noteStep % scale.length];
      this.noteStep++;
      this._playSoftBell(freq, 1.8, 0.08);
    }, 1850);
  }

  _playSoftBell(freq, duration = 1.4, volume = 0.1) {
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.value = freq;
    osc2.type = 'triangle';
    osc2.frequency.value = freq * 2.0;

    const g2 = this.ctx.createGain();
    g2.gain.value = 0.18;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    osc2.connect(g2);
    g2.connect(gain);
    gain.connect(this.musicGain);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + duration + 0.05);
    osc2.stop(now + duration + 0.05);
  }

  playFootstep(isSprinting = false) {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const now = this.ctx.currentTime;

    // Low stone heel thud
    const osc = this.ctx.createOscillator();
    const thudGain = this.ctx.createGain();
    osc.type = 'sine';
    const baseFreq = isSprinting ? 115 : 92;
    osc.frequency.setValueAtTime(baseFreq + Math.random() * 20, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.08);

    const amp = isSprinting ? 0.24 : 0.14;
    thudGain.gain.setValueAtTime(amp, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(thudGain);
    thudGain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.1);

    // Subtle stone grit click
    const len = Math.floor(this.ctx.sampleRate * 0.045);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = isSprinting ? 1350 : 950;
    filter.Q.value = 1.2;

    const nGain = this.ctx.createGain();
    nGain.gain.value = isSprinting ? 0.14 : 0.08;

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.sfxGain);
    noise.start(now);
  }

  playWallBump() {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const now = performance.now();
    if (now - this.lastBumpTime < 420) return;
    this.lastBumpTime = now;

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(85, t);
    osc.frequency.exponentialRampToValueAtTime(32, t + 0.12);
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.14);
  }

  playCheckpoint() {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const notes = [587.33, 739.99, 880.0, 1174.66]; // D5, F#5, A5, D6
    notes.forEach((freq, idx) => {
      const start = this.ctx.currentTime + idx * 0.085;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.65);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(start);
      osc.stop(start + 0.7);
    });
  }

  playUiClick() {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, t);
    osc.frequency.exponentialRampToValueAtTime(880, t + 0.05);
    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + 0.07);
  }

  playVictory() {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const chord = [293.66, 440.0, 587.33, 739.99, 880.0, 1174.66];
    chord.forEach((freq, idx) => {
      const start = this.ctx.currentTime + idx * 0.11;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = idx < 2 ? 'triangle' : 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.22, start + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 2.2);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(start);
      osc.stop(start + 2.3);
    });
  }

  /** Eerie spawn sting + monster vocalization (girl wail or monster growl). */
  playHorrorSpawn(type = 'girl') {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const t = this.ctx.currentTime;

    // Deep sub-bass horror drop
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92, t);
    sub.frequency.exponentialRampToValueAtTime(28, t + 0.9);
    subGain.gain.setValueAtTime(0.45, t);
    subGain.gain.exponentialRampToValueAtTime(0.001, t + 0.95);
    sub.connect(subGain);
    subGain.connect(this.sfxGain);
    sub.start(t);
    sub.stop(t + 1.0);

    // Dissonant tritone sting
    const stingFreqs = type === 'girl' ? [523.25, 739.99, 783.99] : [110.0, 155.56, 233.08];
    stingFreqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type === 'girl' ? 'sawtooth' : 'square';
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * (type === 'girl' ? 0.72 : 0.65), t + 1.1);

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = type === 'girl' ? 1100 : 380;
      filter.Q.value = 2.4;

      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(idx === 0 ? 0.16 : 0.1, t + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 1.15);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 1.2);
    });
  }

  /** Periodic creepy monster sound while chasing nearby. */
  playHorrorChaseCue(type = 'girl', proximity01 = 0.5) {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const t = this.ctx.currentTime;
    const vol = 0.1 + proximity01 * 0.22;

    const osc = this.ctx.createOscillator();
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    if (type === 'girl') {
      // Haunting tremolo wail
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(640 + Math.random() * 140, t);
      osc.frequency.exponentialRampToValueAtTime(410, t + 0.75);
      lfo.frequency.value = 11;
      lfoGain.gain.value = 32;
      filter.type = 'bandpass';
      filter.frequency.value = 980;
      filter.Q.value = 3.2;
    } else {
      // Guttural monster growl
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(68 + Math.random() * 16, t);
      osc.frequency.linearRampToValueAtTime(46, t + 0.7);
      lfo.frequency.value = 18;
      lfoGain.gain.value = 14;
      filter.type = 'lowpass';
      filter.frequency.value = 340;
      filter.Q.value = 2.0;
    }

    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    gain.gain.setValueAtTime(0.001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.8);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(t);
    lfo.start(t);
    osc.stop(t + 0.85);
    lfo.stop(t + 0.85);
  }

  /** Proximity heartbeat pulse that accelerates as danger closes in. */
  playHeartbeat(proximity01) {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const nowMs = performance.now();
    const intervalMs = 820 - proximity01 * 480; // 820ms far -> 340ms right behind you
    if (nowMs - this.lastHeartbeatTime < intervalMs) return;
    this.lastHeartbeatTime = nowMs;

    const beat = (delay, amp) => {
      const t = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(64, t);
      osc.frequency.exponentialRampToValueAtTime(34, t + 0.11);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(amp, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.16);
    };

    const strength = 0.12 + proximity01 * 0.28;
    beat(0, strength);
    beat(0.14, strength * 0.65);
  }

  /** Intense jumpscare shriek + impact when a horror entity catches the hero. */
  playHorrorAttack() {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const t = this.ctx.currentTime;

    // Loud impact thud
    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(140, t);
    sub.frequency.exponentialRampToValueAtTime(26, t + 0.45);
    subG.gain.setValueAtTime(0.55, t);
    subG.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    sub.connect(subG);
    subG.connect(this.sfxGain);
    sub.start(t);
    sub.stop(t + 0.52);

    // Dissonant shriek chord
    [415.3, 587.33, 830.61, 1174.66].forEach((freq) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.55, t + 0.65);
      gain.gain.setValueAtTime(0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.72);
    });
  }

  /** Eerie dissolving whisper when a monster vanishes. */
  playHorrorVanish() {
    if (!this.ctx || !this.sfxGain || this.muted) return;
    const t = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * 0.55);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(900, t);
    filter.frequency.exponentialRampToValueAtTime(220, t + 0.5);
    filter.Q.value = 2.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.22, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.52);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    noise.start(t);
  }
}
