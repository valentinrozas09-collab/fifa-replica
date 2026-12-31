// Pisos de cada cancha, dibujados por código sobre un lienzo que se arma una sola vez.
import { GROUP } from '../core/constants.js';
import { makeRng } from '../ai/bots.js';

const FLOORS = {
  baldosa: { out: '#14555c', line: '#f3f7f2' },
  patio: { out: '#7d3b27', line: '#fbeedd' },
  parquet: { out: '#5d2f22', line: '#fff6e4' },
  piedra: { out: '#454a63', line: '#ffffff' },
  plaza: { out: '#1d2a3f', line: '#dbe6f5' },
};

const paint = {
  // Mosaico calcáreo: baldosas con rombo y cuartos de círculo que se completan entre vecinas.
  baldosa(c, W, H) {
    const s = 60;
    for (let x = -Math.ceil(W / s); x < W / s; x++) {
      for (let y = -Math.ceil(H / s); y < H / s; y++) {
        c.save();
        c.translate(x * s, y * s);
        c.fillStyle = (x + y) & 1 ? '#1f7a80' : '#24858a';
        c.fillRect(0, 0, s, s);
        c.fillStyle = '#1a6d74';
        for (const [cx, cy] of [[0, 0], [s, 0], [0, s], [s, s]]) {
          c.beginPath();
          c.moveTo(cx, cy);
          c.arc(cx, cy, 17, 0, 7);
          c.save(); c.clip(); c.fillRect(0, 0, s, s); c.restore();
        }
        c.fillStyle = '#2f959a';
        c.beginPath();
        c.moveTo(s / 2, 16); c.lineTo(s - 16, s / 2); c.lineTo(s / 2, s - 16); c.lineTo(16, s / 2);
        c.fill();
        c.strokeStyle = 'rgba(8,48,54,.35)';
        c.strokeRect(0, 0, s, s);
        c.restore();
      }
    }
  },
  // Tierra apisonada con rastrillado y piedritas.
  patio(c, W, H, rnd) {
    c.fillStyle = '#a9553a';
    c.fillRect(-W, -H, 2 * W, 2 * H);
    c.lineWidth = 2;
    for (let i = 0; i < 260; i++) {
      const x = (rnd() * 2 - 1) * W, y = (rnd() * 2 - 1) * H, l = 60 + rnd() * 160;
      c.strokeStyle = rnd() < 0.5 ? 'rgba(125,55,35,.22)' : 'rgba(224,150,110,.16)';
      c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + l / 2, y + rnd() * 24 - 12, x + l, y + rnd() * 10 - 5); c.stroke();
    }
    for (let i = 0; i < 500; i++) {
      c.fillStyle = rnd() < 0.5 ? 'rgba(90,38,24,.4)' : 'rgba(240,190,150,.35)';
      c.beginPath(); c.arc((rnd() * 2 - 1) * W, (rnd() * 2 - 1) * H, 0.8 + rnd() * 1.6, 0, 7); c.fill();
    }
  },
  // Tablas de madera con juntas trabadas.
  parquet(c, W, H, rnd) {
    const h = 22;
    for (let y = -H; y < H; y += h) {
      let x = -W - rnd() * 150;
      while (x < W) {
        const l = 110 + rnd() * 130;
        const k = rnd() * 16;
        c.fillStyle = `rgb(${188 + k},${122 + k},${74 + k * 0.7})`;
        c.fillRect(x, y, l, h);
        c.fillStyle = 'rgba(80,38,18,.3)';
        c.fillRect(x, y + h - 1.2, l, 1.2);
        c.fillRect(x + l - 1.2, y, 1.2, h);
        c.fillStyle = 'rgba(110,58,28,.13)';
        c.fillRect(x + 8, y + 5 + rnd() * 10, l - 24, 1.3);
        x += l;
      }
    }
  },
  // Losas en anillos, como gradas vistas desde arriba.
  piedra(c, W, H, rnd) {
    c.fillStyle = '#6f7591';
    c.fillRect(-W, -H, 2 * W, 2 * H);
    for (let r = 46; r < Math.hypot(W, H); r += 46) {
      const n = Math.max(6, Math.round((r * 6.28) / 92));
      for (let i = 0; i < n; i++) {
        const k = rnd();
        c.strokeStyle = `rgba(${k < 0.5 ? '255,255,255' : '40,44,70'},${0.03 + k * 0.06})`;
        c.lineWidth = 44;
        c.beginPath(); c.arc(0, 0, r - 23, (i / n) * 6.283, ((i + 0.97) / n) * 6.283); c.stroke();
      }
      c.strokeStyle = 'rgba(48,52,80,.4)';
      c.lineWidth = 1.5;
      c.beginPath(); c.arc(0, 0, r, 0, 7); c.stroke();
    }
  },
  // Adoquín nocturno; la luz la ponen los faroles.
  plaza(c, W, H, rnd, st) {
    const s = 24;
    for (let x = -W; x < W; x += s) {
      for (let y = -H; y < H; y += s) {
        const o = Math.round(y / s) & 1 ? s / 2 : 0;
        const k = rnd() * 12;
        c.fillStyle = `rgb(${44 + k},${62 + k},${90 + k})`;
        c.fillRect(x + o + 1, y + 1, s - 2, s - 2);
      }
    }
    for (const d of st.discs.filter((q) => q.kind === 'farol')) {
      const g = c.createRadialGradient(d.x, d.y, 10, d.x, d.y, 250);
      g.addColorStop(0, 'rgba(255,214,140,.5)');
      g.addColorStop(1, 'rgba(255,190,110,0)');
      c.fillStyle = g;
      c.fillRect(d.x - 250, d.y - 250, 500, 500);
    }
  },
};

export function traceSegment(c, s) {
  if (s.R) c.arc(s.ox, s.oy, s.R, Math.atan2(s.a0y, s.a0x), Math.atan2(s.a1y, s.a1x), s.sign < 0);
  else { c.moveTo(s.x0, s.y0); c.lineTo(s.x1, s.y1); }
}

export function floorColor(st) {
  return st.bg.color ?? FLOORS[st.bg.type]?.out ?? '#14555c';
}

/** Devuelve {canvas, scale}: piso, líneas, arcos y redes. */
export function paintFloor(st, scale) {
  const { width: W, height: H, field } = st;
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(2 * W * scale);
  cv.height = Math.ceil(2 * H * scale);
  const c = cv.getContext('2d');
  c.scale(scale, scale);
  c.translate(W, H);
  const f = FLOORS[st.bg.type];
  c.fillStyle = floorColor(st);
  c.fillRect(-W, -H, 2 * W, 2 * H);

  // Zona de juego recortada: usa la altura libre real, así acompaña cortes y curvas.
  c.save();
  c.beginPath();
  for (let i = 0; i <= 96; i++) c.lineTo(-field.w + (i / 48) * field.w, -field.limit(-field.w + (i / 48) * field.w));
  for (let i = 96; i >= 0; i--) c.lineTo(-field.w + (i / 48) * field.w, field.limit(-field.w + (i / 48) * field.w));
  if (f) {
    c.clip();
    paint[st.bg.type](c, W, H, makeRng(11), st);
  } else {
    c.fillStyle = 'rgba(255,255,255,.08)';
    c.fill();
  }
  c.restore();

  const line = f?.line ?? '#ffffff';
  const r = Number(st.raw.bg?.circle) || 0;
  c.strokeStyle = line;
  c.lineCap = 'round';
  c.globalAlpha = 0.5;
  c.lineWidth = 3;
  c.beginPath();
  if (r) {
    c.moveTo(0, -field.limit(0)); c.lineTo(0, -r);
    c.moveTo(0, r); c.lineTo(0, field.limit(0));
    c.moveTo(r, 0); c.arc(0, 0, r, 0, 7);
  }
  for (const k of [1, 2]) { // área de cada arco
    const g = field.goal[k];
    const s = -Math.sign(g.x);
    c.moveTo(g.x, g.y - g.half - 26);
    c.quadraticCurveTo(g.x + s * 104, g.y - g.half - 20, g.x + s * 104, g.y);
    c.quadraticCurveTo(g.x + s * 104, g.y + g.half + 20, g.x, g.y + g.half + 26);
  }
  c.stroke();
  c.globalAlpha = 1;

  // Línea de meta con el color del equipo que la defiende
  for (const g of st.goals) {
    c.strokeStyle = g.team === 1 ? '#ff3b47' : '#3d7dff';
    c.lineWidth = 4;
    c.globalAlpha = 0.85;
    c.beginPath(); c.moveTo(...g.p0); c.lineTo(...g.p1); c.stroke();
  }
  c.globalAlpha = 1;

  for (const s of st.segments) {
    if (!s.vis) continue;
    const net = s.cMask !== GROUP.ball && st.bg.type && !s.color;
    c.strokeStyle = 'rgba(0,0,0,.28)';
    c.lineWidth = net ? 5 : 6;
    c.save(); c.translate(2, 3); c.beginPath(); traceSegment(c, s); c.stroke(); c.restore();
    c.strokeStyle = s.color ?? line;
    c.lineWidth = net ? 3 : 4;
    c.setLineDash(net ? [2, 6] : []);
    c.beginPath(); traceSegment(c, s); c.stroke();
    c.setLineDash([]);
  }
  return { canvas: cv, scale };
}
