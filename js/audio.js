// Tetherfield sound. Small generated WebAudio blips, no audio files.

export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.failed = false;
  }

  unlock() {
    if (this.failed) return;
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) { this.failed = true; return; }
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.8;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        const p = this.ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
    } catch (err) {
      this.failed = true;
      this.ctx = null;
    }
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.master && this.ctx) {
      try {
        this.master.gain.setTargetAtTime(this.muted ? 0 : 0.8, this.ctx.currentTime, 0.01);
      } catch (err) { /* ignore */ }
    }
  }

  tone({ freq, freqEnd = 0, type = 'sine', start = 0, dur = 0.1, gain = 0.12 }) {
    if (!this.ctx || this.muted || this.failed) return;
    try {
      const t0 = this.ctx.currentTime + start;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), t0);
      if (freqEnd > 0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    } catch (err) { /* sound must never break the game */ }
  }

  fire() {
    this.tone({ freq: 280, freqEnd: 820, type: 'triangle', dur: 0.11, gain: 0.14 });
    this.tone({ freq: 980, freqEnd: 1500, type: 'sine', dur: 0.06, gain: 0.045 });
  }

  release() {
    this.tone({ freq: 720, freqEnd: 300, type: 'sine', dur: 0.085, gain: 0.09 });
  }

  gate() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => this.tone({ freq: f, type: 'triangle', start: i * 0.065, dur: 0.2, gain: 0.1 }));
  }

  death() {
    this.tone({ freq: 230, freqEnd: 55, type: 'sawtooth', dur: 0.3, gain: 0.11 });
    this.tone({ freq: 140, freqEnd: 42, type: 'square', dur: 0.24, gain: 0.05 });
  }

  ui() {
    this.tone({ freq: 540, freqEnd: 700, type: 'sine', dur: 0.055, gain: 0.06 });
  }

  unlockJingle() {
    const notes = [392, 523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => this.tone({ freq: f, type: 'triangle', start: i * 0.08, dur: 0.24, gain: 0.09 }));
  }
}
