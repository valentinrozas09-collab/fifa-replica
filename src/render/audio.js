// Sonidos sintetizados con WebAudio: no hay archivos de audio.
import { EV } from '../core/constants.js';

export class Sound {
  constructor() { this.on = true; }

  /** Los navegadores exigen un gesto del usuario antes de sonar. */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); return; }
    const AC = window.AudioContext ?? window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.out = this.ctx.createGain();
    this.out.gain.value = 0.35;
    this.out.connect(this.ctx.destination);
    const n = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, n, n);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  }

  tone(type, f0, f1, dur, vol, at = 0) {
    const t = this.ctx.currentTime + at;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + dur);
  }

  hiss(freq, q, dur, vol, attack = 0.005) {
    const t = this.ctx.currentTime;
    const s = this.ctx.createBufferSource();
    const f = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();
    s.buffer = this.noise;
    s.loop = true;
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(this.out);
    s.start(t);
    s.stop(t + dur);
  }

  play(e) {
    if (!this.on || !this.ctx || this.ctx.state !== 'running') return;
    if (e.type === EV.KICK) { this.tone('sine', 210, 62, 0.12, 0.9); this.hiss(1800, 1, 0.04, 0.4); }
    else if (e.type === EV.BOUNCE) this.tone('triangle', 330, 190, 0.06, 0.35);
    else if (e.type === EV.POST) { this.tone('sine', 1240, 1180, 0.5, 0.4); this.tone('sine', 1890, 1830, 0.3, 0.2); }
    else if (e.type === EV.WHISTLE) { this.tone('square', 2150, 2250, 0.16, 0.1); this.tone('square', 2250, 2150, 0.22, 0.1, 0.2); }
    else if (e.type === EV.OVERTIME) for (let i = 0; i < 3; i++) this.tone('square', 2200, 2250, 0.14, 0.1, i * 0.2);
    else if (e.type === EV.GOAL) {
      this.hiss(850, 0.6, 2.4, 0.8, 0.25);
      [392, 494, 587, 784].forEach((f, i) => this.tone('triangle', f, f, 0.35, 0.4, i * 0.11));
    } else if (e.type === EV.END) [784, 587, 494, 392].forEach((f, i) => this.tone('triangle', f, f, 0.4, 0.4, i * 0.16));
  }
}
