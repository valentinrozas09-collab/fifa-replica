// Teclado y pantalla táctil -> el byte de 5 bits de la sección 6.1.
import { IN } from '../core/constants.js';

const WASD = { KeyW: IN.UP, KeyS: IN.DOWN, KeyA: IN.LEFT, KeyD: IN.RIGHT };
const ARROWS = { ArrowUp: IN.UP, ArrowDown: IN.DOWN, ArrowLeft: IN.LEFT, ArrowRight: IN.RIGHT };
const MAPS = {
  uno: [{ ...WASD, ...ARROWS, Space: IN.KICK, KeyX: IN.KICK, ShiftLeft: IN.KICK, ShiftRight: IN.KICK }, {}],
  dos: [
    { ...WASD, Space: IN.KICK, ShiftLeft: IN.KICK },
    { ...ARROWS, Enter: IN.KICK, NumpadEnter: IN.KICK, ShiftRight: IN.KICK, Numpad0: IN.KICK },
  ],
};
const typing = (e) => e.target instanceof HTMLElement && e.target.closest('input,select,textarea');

export class Input {
  constructor() {
    this.maps = MAPS.uno;
    this.active = false;
    this.down = new Set();
    this.tap = new Set(); // teclas apretadas y soltadas entre dos ticks: no se pierden
    this.touch = 0;
    this.touchTap = 0;
    addEventListener('keydown', (e) => {
      if (!this.active || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!this.maps.some((m) => m[e.code])) return;
      e.preventDefault();
      if (!e.repeat) { this.down.add(e.code); this.tap.add(e.code); }
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.clear());
  }

  mode(m) { this.maps = MAPS[m]; this.clear(); }
  clear() { this.down.clear(); this.tap.clear(); this.touch = 0; this.touchTap = 0; }

  /** Lee ambos jugadores y consume los toques breves. Se llama una vez por tick. */
  read() {
    const out = this.maps.map((m) => {
      let b = 0;
      for (const k of this.down) b |= m[k] ?? 0;
      for (const k of this.tap) b |= m[k] ?? 0;
      return b;
    });
    out[0] |= this.touch | this.touchTap;
    this.tap.clear();
    this.touchTap = 0;
    return this.active ? out : [0, 0];
  }

  bindTouch(stick, kick) {
    const knob = stick.firstElementChild;
    const move = (e) => {
      const r = stick.getBoundingClientRect();
      let x = e.clientX - r.left - r.width / 2;
      let y = e.clientY - r.top - r.height / 2;
      const l = Math.hypot(x, y);
      const max = r.width / 2 - 14;
      if (l > max) { x *= max / l; y *= max / l; }
      knob.style.transform = `translate(${x}px,${y}px)`;
      let b = 0;
      if (l > 12) {
        if (Math.abs(x) > Math.hypot(x, y) * 0.383) b |= x > 0 ? IN.RIGHT : IN.LEFT;
        if (Math.abs(y) > Math.hypot(x, y) * 0.383) b |= y > 0 ? IN.DOWN : IN.UP;
      }
      this.touch = (this.touch & IN.KICK) | b;
    };
    const end = () => { knob.style.transform = ''; this.touch &= IN.KICK; };
    stick.addEventListener('pointerdown', (e) => { stick.setPointerCapture(e.pointerId); move(e); });
    stick.addEventListener('pointermove', (e) => stick.hasPointerCapture(e.pointerId) && move(e));
    for (const t of ['pointerup', 'pointercancel']) stick.addEventListener(t, end);
    kick.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      kick.setPointerCapture(e.pointerId);
      this.touch |= IN.KICK;
      this.touchTap |= IN.KICK;
    });
    for (const t of ['pointerup', 'pointercancel']) kick.addEventListener(t, () => { this.touch &= ~IN.KICK; });
    kick.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}
