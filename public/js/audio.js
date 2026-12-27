// All sound effects are generated with the Web Audio API.
// No audio files are downloaded, so the game works fully offline.

class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.enabled = true;
    this.volume = 0.6;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? this.volume : 0;
      this.master.connect(this.ctx.destination);
      const len = Math.floor(this.ctx.sampleRate * 0.8);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    } catch (e) {
      this.ctx = null;
    }
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (this.master) this.master.gain.value = this.enabled ? this.volume : 0;
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.enabled) this.master.gain.value = this.volume;
  }

  _tone(opt) {
    if (!this.ctx || !this.enabled) return;
    const { f = 440, f2 = null, d = 0.12, type = 'sine', v = 0.25, delay = 0 } = opt;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    try {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, f), t0);
      if (f2) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + d);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, v), t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + d + 0.04);
    } catch (e) { /* ignore */ }
  }

  _noise(opt) {
    if (!this.ctx || !this.enabled || !this.noiseBuf) return;
    const { d = 0.15, v = 0.25, f = 1200, f2 = 300, q = 0.8, delay = 0 } = opt;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delay;
    try {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.Q.value = q;
      flt.frequency.setValueAtTime(f, t0);
      if (f2) flt.frequency.exponentialRampToValueAtTime(Math.max(40, f2), t0 + d);
      const g = ctx.createGain();
      g.gain.setValueAtTime(Math.max(0.0002, v), t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
      src.connect(flt);
      flt.connect(g);
      g.connect(this.master);
      src.start(t0);
      src.stop(t0 + d + 0.05);
    } catch (e) { /* ignore */ }
  }

  click() { this._tone({ f: 900, f2: 1300, d: 0.05, type: 'sine', v: 0.1 }); }

  pickup(combo = 0, gold = false) {
    if (gold) {
      [660, 880, 1100, 1320, 1760].forEach((f, i) => this._tone({ f, d: 0.16, type: 'triangle', v: 0.24, delay: i * 0.06 }));
      return;
    }
    const p = Math.pow(1.0595, Math.min(combo, 12) * 2);
    this._tone({ f: 520 * p, f2: 780 * p, d: 0.09, type: 'triangle', v: 0.2 });
  }

  goldSpawn() {
    [880, 1175, 1568].forEach((f, i) => this._tone({ f, d: 0.2, type: 'sine', v: 0.16, delay: i * 0.08 }));
  }

  dash() {
    this._noise({ d: 0.18, v: 0.22, f: 2400, f2: 500, q: 1.1 });
    this._tone({ f: 520, f2: 170, d: 0.16, type: 'sawtooth', v: 0.06 });
  }

  hit() {
    this._noise({ d: 0.22, v: 0.4, f: 900, f2: 120, q: 0.6 });
    this._tone({ f: 170, f2: 55, d: 0.22, type: 'square', v: 0.14 });
  }

  hitSoft() {
    this._noise({ d: 0.14, v: 0.14, f: 700, f2: 160, q: 0.6 });
  }

  steal() {
    this._tone({ f: 300, f2: 110, d: 0.3, type: 'sawtooth', v: 0.16 });
    this._tone({ f: 520, f2: 220, d: 0.24, type: 'triangle', v: 0.14, delay: 0.03 });
  }

  count(n) {
    this._tone({ f: n > 0 ? 440 : 880, d: n > 0 ? 0.14 : 0.4, type: 'square', v: 0.12 });
  }

  go() { this.count(0); }

  win() {
    [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => this._tone({ f, d: 0.3, type: 'triangle', v: 0.22, delay: i * 0.11 }));
    this._tone({ f: 131, d: 0.9, type: 'sine', v: 0.14 });
  }

  join() {
    this._tone({ f: 520, d: 0.09, type: 'sine', v: 0.16 });
    this._tone({ f: 780, d: 0.12, type: 'sine', v: 0.16, delay: 0.08 });
  }

  leave() {
    this._tone({ f: 600, d: 0.1, type: 'sine', v: 0.14 });
    this._tone({ f: 380, d: 0.16, type: 'sine', v: 0.14, delay: 0.09 });
  }

  error() {
    this._tone({ f: 220, f2: 160, d: 0.2, type: 'square', v: 0.1 });
  }
}

export const sfx = new Sfx();
