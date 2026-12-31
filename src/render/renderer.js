// Render en Canvas 2D (sección 8), en orden: piso y líneas, sombras y tejos, pelota,
// indicador propio y carteles. No conoce las reglas: solo dibuja lo que recibe.
import { EV, TEAM_NAME } from '../core/constants.js';
import { paintFloor, floorColor } from './floors.js';

const INK = '#2b1430';
const SKIN = [null, { rim: '#f5b800', face: '#ffd23f', core: '#fff3b8', ink: '#4a3200' }, { rim: '#6d1f8a', face: '#9a3fbd', core: '#e9b8f7', ink: '#3b0a4d' }];
const FONT = '"Archivo", "Arial Black", sans-serif';
const lerp = (a, b, t) => a + (b - a) * t;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Renderer {
  constructor(canvas) {
    this.cv = canvas;
    this.c = canvas.getContext('2d');
    this.cam = { x: 0, y: 0, z: 0 };
    this.zoom = 1;
    this.fx = [];
    this.roll = 0;
    this.lastBall = null;
    this.resize();
  }

  resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.w = this.cv.clientWidth || 1;
    this.h = this.cv.clientHeight || 1;
    this.cv.width = Math.round(this.w * dpr);
    this.cv.height = Math.round(this.h * dpr);
    this.dpr = dpr;
    this.cam.z = 0;
  }

  setStadium(st) {
    if (this.st === st) return;
    this.st = st;
    const big = Math.max(st.width, st.height) * 2;
    this.floor = paintFloor(st, Math.min(2, 4096 / big));
    this.cam = { x: 0, y: 0, z: 0 };
    this.fx = [];
    this.lastBall = null;
  }

  event(e) {
    if (e.type === EV.KICK) this.fx.push({ k: 'kick', id: e.who, x: e.x, y: e.y, t: 0, life: 14 });
    else if (e.type === EV.BOUNCE || e.type === EV.POST) this.fx.push({ k: 'dust', x: e.x, y: e.y, t: 0, life: 16 });
    else if (e.type === EV.GOAL && !calm()) {
      for (let i = 0; i < 46; i++) {
        const a = i * 2.4, v = 1.5 + (i % 7) * 0.7;
        this.fx.push({ k: 'bit', x: e.x, y: e.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, a, t: 0, life: 60 + (i % 5) * 12, team: e.who });
      }
    }
    if (this.fx.length > 160) this.fx.splice(0, this.fx.length - 160);
  }

  /** `view`: {ball, players, discs}; `opt`: {meId, meId2, attract, banner, dt}. */
  draw(view, opt) {
    const { c, st } = this;
    if (!st) return;
    this.follow(view, opt);
    const z = this.cam.z * this.dpr;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = floorColor(st);
    c.fillRect(0, 0, this.cv.width, this.cv.height);
    c.setTransform(z, 0, 0, z, this.cv.width / 2 - this.cam.x * z, this.cv.height / 2 - this.cam.y * z);
    c.drawImage(this.floor.canvas, -st.width, -st.height, 2 * st.width, 2 * st.height);

    if (view) {
      const { ball, players } = view;
      const R = st.playerPhysics.radius;
      const rb = st.ballPhysics.radius;
      let mv = 0;
      for (const d of st.discs) if (d.invMass === 0) this.fixed(d);
        else this.plain(view.discs[mv++] ?? d, d);

      // Sombras primero: ninguna cae sobre otro disco.
      c.fillStyle = 'rgba(20,8,24,.32)';
      for (const p of players) this.dot(p.x + 3, p.y + 5, R);
      this.dot(ball.x + 2, ball.y + 4, rb);

      const mine = players.filter((p) => p.id === opt.meId || p.id === opt.meId2);
      for (const p of mine) {
        c.fillStyle = 'rgba(255,255,255,.2)';
        this.dot(p.x, p.y, R + 11);
        c.strokeStyle = 'rgba(255,255,255,.75)';
        c.lineWidth = 1.6;
        c.setLineDash([7, 5]);
        c.beginPath(); c.arc(p.x, p.y, R + 11, 0, 7); c.stroke();
        c.setLineDash([]);
      }
      for (const p of players) this.tejo(p, R);
      this.cap(ball, rb);
      if (!opt.attract) {
        c.font = `600 11px ${FONT}`;
        c.textAlign = 'center';
        c.textBaseline = 'alphabetic';
        for (const p of players) {
          c.lineWidth = 3;
          c.strokeStyle = 'rgba(30,12,34,.7)';
          c.strokeText(p.name, p.x, p.y + R + 15);
          c.fillStyle = '#fff';
          c.fillText(p.name, p.x, p.y + R + 15);
        }
      }
      this.effects(opt.dt, players, R);
    }
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (view && !opt.attract) this.pointer(view.ball);
    if (opt.banner) this.banner(opt.banner);
  }

  // Cámara: 70 % jugador propio + 30 % pelota, suavizada y limitada al estadio.
  follow(view, { meId, attract, dt = 1 }) {
    const { st, cam } = this;
    const base = Math.max(
      Math.min(this.w / Math.min(2 * st.width, 960), this.h / Math.min(2 * st.height, 560)),
      Math.min(this.w, this.h) / 600, // pantallas verticales: priorizar que se distingan los tejos
    );
    const fit = Math.min(this.w / (2 * st.width), this.h / (2 * st.height));
    const z = attract ? Math.max(this.w / (2 * st.width), this.h / (2 * st.height)) : Math.max(fit, base * this.zoom);
    const me = view?.players.find((p) => p.id === meId);
    let x = 0, y = 0;
    if (view) {
      x = me ? me.x * 0.7 + view.ball.x * 0.3 : view.ball.x;
      y = me ? me.y * 0.7 + view.ball.y * 0.3 : view.ball.y;
      if (attract) { x *= 0.4; y *= 0.4; }
    }
    const lx = Math.max(0, st.width - this.w / 2 / z);
    const ly = Math.max(0, st.height - this.h / 2 / z);
    x = Math.max(-lx, Math.min(lx, x));
    const top = !attract && ly > 0 ? 56 / z : 0; // lugar para el marcador
    y = Math.max(-ly - top, Math.min(ly, y));
    const k = cam.z === 0 ? 1 : 1 - 0.92 ** dt;
    cam.x = lerp(cam.x, x, k);
    cam.y = lerp(cam.y, y, k);
    cam.z = cam.z === 0 ? z : lerp(cam.z, z, k);
  }

  /** En canchas grandes la pelota puede salir de cuadro: flecha en el borde hacia ella. */
  pointer(b) {
    const { c, cam, w, h } = this;
    const x = w / 2 + (b.x - cam.x) * cam.z;
    const y = h / 2 + (b.y - cam.y) * cam.z;
    if (x > -8 && x < w + 8 && y > -8 && y < h + 8) return;
    const px = Math.max(30, Math.min(w - 30, x));
    const py = Math.max(80, Math.min(h - 30, y));
    c.save();
    c.translate(px, py);
    c.fillStyle = INK; this.dot(0, 0, 19);
    c.rotate(Math.atan2(y - py, x - px));
    c.fillStyle = '#fffdf6';
    c.beginPath(); c.moveTo(12, 0); c.lineTo(-7, -9); c.lineTo(-3, 0); c.lineTo(-7, 9); c.fill();
    c.restore();
  }

  dot(x, y, r) { const { c } = this; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); }

  /** Tejo: aro, cara y pomo central. Limón lleva gajos; Ciruela, una hendidura y una hoja. */
  tejo(p, R) {
    const { c } = this;
    const s = SKIN[p.team];
    if (!s) return;
    c.save();
    c.translate(p.x, p.y);
    c.fillStyle = p.charge > 0 ? '#fff' : INK;
    this.dot(0, 0, R);
    c.fillStyle = s.rim;
    this.dot(0, 0, R - 2.2);
    c.fillStyle = s.face;
    this.dot(-0.7, -0.9, R - 3.8);
    if (p.team === 1) {
      c.strokeStyle = s.core;
      c.lineWidth = 1.5;
      c.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * 6.2832 + 0.39;
        c.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
        c.lineTo(Math.cos(a) * (R - 4), Math.sin(a) * (R - 4));
      }
      c.stroke();
    } else {
      c.strokeStyle = s.rim;
      c.lineWidth = 2;
      c.beginPath(); c.arc(R * 1.15, 0, R * 0.95, 2.35, 3.93); c.stroke();
      c.fillStyle = '#7fd08a';
      c.beginPath(); c.ellipse(4.5, -R + 5, 4.6, 2.2, 0.5, 0, 7); c.fill();
    }
    c.fillStyle = s.core;
    this.dot(0, 0, 7.4);
    c.fillStyle = s.ink;
    c.font = `800 ${p.number > 9 ? 8.5 : 10.5}px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(p.number, 0, 0.8);
    if (p.charge > 0) {
      // Aro de carga: se completa y vira a coral a medida que crece la potencia.
      c.lineWidth = 4;
      c.lineCap = 'round';
      c.strokeStyle = 'rgba(30,12,34,.55)';
      c.beginPath(); c.arc(0, 0, R + 5, 0, 7); c.stroke();
      c.strokeStyle = p.charge >= 1 ? '#ff5a4a' : '#fff';
      c.beginPath(); c.arc(0, 0, R + 5, -1.571, -1.571 + p.charge * 6.2832); c.stroke();
    }
    c.restore();
  }

  /** La pelota es una chapita de gaseosa: borde dentado que gira al rodar. */
  cap(b, r) {
    const { c } = this;
    if (this.lastBall) {
      const dx = b.x - this.lastBall.x;
      const dist = Math.hypot(dx, b.y - this.lastBall.y);
      if (dist < 40) this.roll += (dist / r) * 0.45 * (dx < 0 ? -1 : 1);
    }
    this.lastBall = { x: b.x, y: b.y };
    c.save();
    c.translate(b.x, b.y);
    c.rotate(this.roll);
    c.fillStyle = INK;
    c.beginPath();
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * 6.2832;
      const q = i & 1 ? r - 1.1 : r + 0.6;
      c.lineTo(Math.cos(a) * q, Math.sin(a) * q);
    }
    c.fill();
    c.fillStyle = '#fffdf6';
    this.dot(0, 0, r - 2.2);
    c.fillStyle = '#ff5a4a';
    c.beginPath(); c.arc(0, 0, r - 4.2, 0, 3.1416); c.fill();
    c.restore();
  }

  fixed(d) {
    const { c } = this;
    c.fillStyle = 'rgba(20,8,24,.35)';
    this.dot(d.x + 3, d.y + 5, d.radius);
    if (d.kind === 'farol') {
      c.fillStyle = '#121a29'; this.dot(d.x, d.y, d.radius);
      c.fillStyle = '#ffb648'; this.dot(d.x, d.y, d.radius - 5);
      c.fillStyle = '#fff1cf'; this.dot(d.x - 1, d.y - 1, d.radius - 11);
    } else {
      c.fillStyle = INK; this.dot(d.x, d.y, d.radius);
      c.fillStyle = d.color; this.dot(d.x, d.y, d.radius - 2);
      c.fillStyle = 'rgba(43,20,48,.18)'; this.dot(d.x + 1, d.y + 1, d.radius * 0.45);
    }
  }

  plain(pos, d) {
    this.c.fillStyle = INK; this.dot(pos.x, pos.y, d.radius);
    this.c.fillStyle = d.color; this.dot(pos.x, pos.y, d.radius - 2);
  }

  effects(dt, players, R) {
    const { c } = this;
    for (const f of this.fx) {
      f.t += dt;
      const k = Math.min(1, f.t / f.life);
      c.globalAlpha = 1 - k;
      if (f.k === 'kick') {
        const p = players.find((q) => q.id === f.id) ?? f;
        c.strokeStyle = '#fff';
        c.lineWidth = 3 * (1 - k) + 0.5;
        c.beginPath(); c.arc(p.x, p.y, R + 2 + k * 12, 0, 7); c.stroke();
      } else if (f.k === 'dust') {
        c.fillStyle = '#fff';
        for (let i = 0; i < 6; i++) this.dot(f.x + Math.cos(i * 1.05) * (8 + k * 14), f.y + Math.sin(i * 1.05) * (8 + k * 14), 2 * (1 - k));
      } else {
        f.x += f.vx * dt; f.y += f.vy * dt;
        f.vx *= 0.96 ** dt; f.vy *= 0.96 ** dt;
        c.save();
        c.translate(f.x, f.y); c.rotate(f.a + f.t * 0.15);
        c.fillStyle = [SKIN[f.team].face, '#fffdf6', SKIN[f.team].rim][Math.floor(f.a) % 3];
        c.fillRect(-4, -2, 8, 4);
        c.restore();
      }
    }
    c.globalAlpha = 1;
    this.fx = this.fx.filter((f) => f.t < f.life);
  }

  banner({ title, sub, team }) {
    const { c, w, h } = this;
    const size = Math.min(76, w / 9);
    const H = size * (sub ? 2.05 : 1.6);
    const y = h * 0.3;
    c.fillStyle = team ? SKIN[team].face : INK;
    c.beginPath();
    c.moveTo(0, y); c.lineTo(w, y - 14); c.lineTo(w, y + H - 14); c.lineTo(0, y + H);
    c.fill();
    const dark = team === 1;
    c.fillStyle = dark ? INK : '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `800 ${size}px ${FONT}`;
    c.fillText(title, w / 2, y + (sub ? size * 0.72 : H / 2) - 5, w - 30);
    if (sub) {
      c.font = `600 ${Math.max(15, size * 0.32)}px ${FONT}`;
      c.fillText(sub, w / 2, y + size * 1.52 - 5, w - 30);
    }
  }
}

export const goalText = (g) => ({
  title: `¡Gol de ${TEAM_NAME[g.team]}!`,
  sub: g.name ? (g.own ? `${g.name}, en contra` : g.name) : '',
  team: g.team,
});
