/**
 * Procedural Web Audio synthesizer for engine rumble, tire screech, nitro, and race cues.
 */
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.engineOsc = null;
    this.engineGain = null;
    this.screechGain = null;
    this.started = false;
  }

  init() {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.started = true;

    // Continuous engine sawtooth filtered through lowpass
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 55;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;

    const gain = this.ctx.createGain();
    gain.gain.value = 0;

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start();

    this.engineOsc = osc;
    this.engineFilter = filter;
    this.engineGain = gain;

    // Filtered noise for tire drift screech
    const bufferSize = this.ctx.sampleRate;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1400;
    bp.Q.value = 4.5;

    const screechGain = this.ctx.createGain();
    screechGain.gain.value = 0;

    noise.connect(bp);
    bp.connect(screechGain);
    screechGain.connect(this.ctx.destination);
    noise.start();
    this.screechGain = screechGain;
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted && this.ctx) {
      this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      this.screechGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  updateCarAudio(speedRatio, isDrifting, isBoosting, active) {
    if (!this.started || !this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.muted || !active) {
      this.engineGain.gain.setTargetAtTime(0, t, 0.05);
      this.screechGain.gain.setTargetAtTime(0, t, 0.05);
      return;
    }

    const baseFreq = 52 + speedRatio * 135 + (isBoosting ? 35 : 0);
    this.engineOsc.frequency.setTargetAtTime(baseFreq, t, 0.05);
    this.engineFilter.frequency.setTargetAtTime(220 + speedRatio * 680, t, 0.05);
    this.engineGain.gain.setTargetAtTime(0.045 + speedRatio * 0.045, t, 0.06);

    const screechVol = isDrifting && speedRatio > 0.25 ? 0.035 : 0;
    this.screechGain.gain.setTargetAtTime(screechVol, t, 0.05);
  }

  playTone(freq, duration = 0.14, type = 'sine', volume = 0.12) {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);

    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + duration);
  }

  playCountdown(isGo) {
    this.playTone(isGo ? 880 : 440, isGo ? 0.35 : 0.16, 'triangle', 0.14);
  }

  playLap() {
    this.playTone(587.33, 0.12, 'triangle', 0.12);
    setTimeout(() => this.playTone(880, 0.24, 'triangle', 0.12), 110);
  }

  playBump() {
    this.playTone(95, 0.11, 'square', 0.08);
  }
}
