// Cargador de estadios JSON (sección 4). Valida, resuelve máscaras y precalcula geometría.
import { GROUP, PLAYER_PHYSICS, BALL_PHYSICS, RED, BLUE } from './constants.js';
import { inArc } from './physics.js';

const LIMITS = { vertexes: 400, segments: 400, planes: 60, discs: 60, goals: 16 };

export class StadiumError extends Error {}

const fail = (msg) => { throw new StadiumError(msg); };

function num(v, def, where, min = -1e4, max = 1e4) {
  if (v === undefined || v === null) {
    if (def === undefined) fail(`Falta un número en ${where}.`);
    return def;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`Valor no numérico en ${where}.`);
  if (v < min || v > max) fail(`Valor fuera de rango en ${where}: ${v}.`);
  return v;
}

function mask(list, def, where) {
  if (list === undefined) return def;
  if (!Array.isArray(list)) fail(`${where} debe ser una lista de grupos.`);
  let m = 0;
  for (const g of list) {
    if (!Object.hasOwn(GROUP, g)) fail(`Grupo de colisión desconocido en ${where}: "${String(g)}".`);
    m |= GROUP[g];
  }
  return m;
}

function pair(v, where) {
  if (!Array.isArray(v) || v.length !== 2) fail(`${where} debe ser un par [x, y].`);
  return [num(v[0], undefined, where), num(v[1], undefined, where)];
}

const color = (c, def) => (typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c) ? '#' + c.replace('#', '') : def);

/** Acepta texto JSON u objeto. Lanza StadiumError con un mensaje entendible. */
export function loadStadium(source) {
  let raw = source;
  if (typeof source === 'string') {
    if (source.length > 1_000_000) fail('El archivo de estadio es demasiado grande.');
    try { raw = JSON.parse(source); } catch { fail('El archivo no es JSON válido.'); }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('El estadio debe ser un objeto JSON.');

  const traits = raw.traits && typeof raw.traits === 'object' ? raw.traits : {};
  const list = (key) => {
    const l = raw[key] ?? [];
    if (!Array.isArray(l)) fail(`"${key}" debe ser una lista.`);
    if (l.length > LIMITS[key]) fail(`"${key}" supera el máximo de ${LIMITS[key]} elementos.`);
    return l.map((o, i) => {
      if (!o || typeof o !== 'object') fail(`${key}[${i}] no es un objeto.`);
      return o.trait && Object.hasOwn(traits, o.trait) ? { ...traits[o.trait], ...o } : o;
    });
  };

  const name = String(raw.name ?? 'Sin nombre').slice(0, 40);
  const width = num(raw.width, undefined, 'width', 50, 3000);
  const height = num(raw.height, undefined, 'height', 50, 3000);

  const vertexes = list('vertexes').map((v, i) => ({
    x: num(v.x, undefined, `vertexes[${i}].x`),
    y: num(v.y, undefined, `vertexes[${i}].y`),
    bCoef: num(v.bCoef, 1, `vertexes[${i}].bCoef`, 0, 10),
    cMask: mask(v.cMask, 0, `vertexes[${i}].cMask`),
    cGroup: mask(v.cGroup, GROUP.wall, `vertexes[${i}].cGroup`),
  }));

  const segments = list('segments').map((s, i) => {
    const w = `segments[${i}]`;
    const a = vertexes[s.v0] ?? fail(`${w}.v0 apunta a un vértice inexistente.`);
    const b = vertexes[s.v1] ?? fail(`${w}.v1 apunta a un vértice inexistente.`);
    if (a.x === b.x && a.y === b.y) fail(`${w} tiene largo cero.`);
    return makeSegment(a, b, {
      curve: num(s.curve, 0, `${w}.curve`, -340, 340),
      bCoef: num(s.bCoef, 1, `${w}.bCoef`, 0, 10),
      cMask: mask(s.cMask, GROUP.all, `${w}.cMask`),
      cGroup: mask(s.cGroup, GROUP.wall, `${w}.cGroup`),
      vis: s.vis !== false,
      color: color(s.color, null),
    });
  });

  const planes = list('planes').map((p, i) => {
    const w = `planes[${i}]`;
    const [x, y] = pair(p.normal, `${w}.normal`);
    const l = Math.sqrt(x * x + y * y);
    if (l === 0) fail(`${w}.normal no puede ser nula.`);
    return {
      nx: x / l, ny: y / l, dist: num(p.dist, undefined, `${w}.dist`),
      bCoef: num(p.bCoef, 1, `${w}.bCoef`, 0, 10),
      cMask: mask(p.cMask, GROUP.all, `${w}.cMask`),
      cGroup: mask(p.cGroup, GROUP.wall, `${w}.cGroup`),
    };
  });

  const discs = list('discs').map((d, i) => {
    const w = `discs[${i}]`;
    const [x, y] = pair(d.pos, `${w}.pos`);
    const [vx, vy] = d.speed ? pair(d.speed, `${w}.speed`) : [0, 0];
    return {
      x, y, vx, vy,
      radius: num(d.radius, 10, `${w}.radius`, 1, 500),
      bCoef: num(d.bCoef, 0.5, `${w}.bCoef`, 0, 10),
      invMass: num(d.invMass, 0, `${w}.invMass`, 0, 100),
      damping: num(d.damping, 0.99, `${w}.damping`, 0, 1),
      cMask: mask(d.cMask, GROUP.all, `${w}.cMask`),
      cGroup: mask(d.cGroup, GROUP.wall, `${w}.cGroup`),
      color: color(d.color, '#f4f1ea'),
      kind: typeof d.kind === 'string' ? d.kind.slice(0, 16) : '',
    };
  });

  const goals = list('goals').map((g, i) => {
    const w = `goals[${i}]`;
    if (g.team !== 'red' && g.team !== 'blue') fail(`${w}.team debe ser "red" o "blue".`);
    return { p0: pair(g.p0, `${w}.p0`), p1: pair(g.p1, `${w}.p1`), team: g.team === 'red' ? RED : BLUE };
  });
  if (!goals.some((g) => g.team === RED) || !goals.some((g) => g.team === BLUE)) {
    fail('El estadio necesita al menos un arco por equipo.');
  }

  const phys = (over, base, where) => {
    const out = { ...base };
    for (const k of Object.keys(base)) {
      out[k] = num(over?.[k], base[k], `${where}.${k}`, k === 'radius' ? 1 : 0, 200);
    }
    if (out.damping > 1 || out.kickingDamping > 1) fail(`${where}: la amortiguación no puede superar 1.`);
    return out;
  };

  const bg = raw.bg && typeof raw.bg === 'object' ? raw.bg : {};
  const st = {
    raw, name, width, height,
    spawnDistance: num(raw.spawnDistance, Math.min(width, 400) * 0.45, 'spawnDistance', 0, 3000),
    bg: { type: typeof bg.type === 'string' ? bg.type.slice(0, 20) : '', color: color(bg.color, null) },
    vertexes: vertexes.filter((v) => v.cMask !== 0),
    segments, planes, discs, goals,
    playerPhysics: phys(raw.playerPhysics, PLAYER_PHYSICS, 'playerPhysics'),
    ballPhysics: phys(raw.ballPhysics, BALL_PHYSICS, 'ballPhysics'),
  };
  st.field = fieldBounds(st);
  return st;
}

/** Copia el JSON de un estadio con todas sus distancias multiplicadas por `k`.
 *  Los tejos, la pelota, los postes y los obstáculos conservan su tamaño. */
export function scaleStadium(raw, k) {
  if (k === 1) return raw;
  const n = (v) => (typeof v === 'number' ? Math.round(v * k * 100) / 100 : v);
  const KEYS = ['x', 'y', 'dist', 'pos', 'p0', 'p1'];
  const item = (o) => {
    if (!o || typeof o !== 'object') return o;
    const out = { ...o };
    for (const key of KEYS) if (key in out) out[key] = Array.isArray(out[key]) ? out[key].map(n) : n(out[key]);
    return out;
  };
  const out = { ...raw };
  for (const key of ['width', 'height', 'spawnDistance']) if (key in out) out[key] = n(out[key]);
  for (const key of ['vertexes', 'planes', 'goals', 'discs']) if (Array.isArray(out[key])) out[key] = out[key].map(item);
  if (out.traits && typeof out.traits === 'object') out.traits = Object.fromEntries(Object.entries(out.traits).map(([t, v]) => [t, item(v)]));
  if (out.bg && typeof out.bg === 'object') out.bg = { ...out.bg, circle: n(out.bg.circle) };
  return out;
}

export function makeSegment(a, b, o) {
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const len2 = sx * sx + sy * sy;
  const len = Math.sqrt(len2);
  const s = {
    x0: a.x, y0: a.y, x1: b.x, y1: b.y, sx, sy, len2, nx: -sy / len, ny: sx / len,
    curve: 0, bCoef: 1, cMask: GROUP.all, cGroup: GROUP.wall, vis: true, color: null, R: 0, ...o,
  };
  if (Math.abs(s.curve) > 0.5) {
    // Ángulo de curvatura -> centro O y radio R. Curva positiva = horario en pantalla.
    const half = 1 / (2 * Math.tan((s.curve * Math.PI) / 360));
    s.ox = (a.x + b.x) / 2 - sy * half;
    s.oy = (a.y + b.y) / 2 + sx * half;
    s.a0x = a.x - s.ox; s.a0y = a.y - s.oy;
    s.a1x = b.x - s.ox; s.a1y = b.y - s.oy;
    s.R = Math.sqrt(s.a0x * s.a0x + s.a0y * s.a0y);
    s.sign = s.curve > 0 ? 1 : -1;
    s.big = Math.abs(s.curve) > 180;
  }
  return s;
}

/** Medidas de la zona de juego que usan los bots y la cámara. */
function fieldBounds(st) {
  const mid = (g) => ({
    x: (g.p0[0] + g.p1[0]) / 2,
    y: (g.p0[1] + g.p1[1]) / 2,
    half: Math.sqrt((g.p1[0] - g.p0[0]) ** 2 + (g.p1[1] - g.p0[1]) ** 2) / 2,
  });
  const goal = { [RED]: mid(st.goals.find((g) => g.team === RED)), [BLUE]: mid(st.goals.find((g) => g.team === BLUE)) };
  const w = Math.max(Math.abs(goal[RED].x), Math.abs(goal[BLUE].x));
  // Altura libre de la pelota según x: contempla esquinas y bandas curvas.
  const walls = st.segments.filter((s) => s.cMask & GROUP.ball && s.cGroup & GROUP.wall);
  const edge = [];
  for (let i = 0; i <= 48; i++) {
    const x = -w + (2 * w * i) / 48;
    let best = 0;
    for (const s of walls) {
      if (s.R) {
        const q = s.R * s.R - (x - s.ox) ** 2;
        if (q < 0) continue;
        for (const k of [-1, 1]) {
          const cy = k * Math.sqrt(q);
          if (inArc(s, x - s.ox, cy)) best = Math.max(best, Math.abs(s.oy + cy));
        }
      } else if (x >= Math.min(s.x0, s.x1) && x <= Math.max(s.x0, s.x1)) {
        best = Math.max(best, s.x0 === s.x1 ? Math.max(Math.abs(s.y0), Math.abs(s.y1)) : Math.abs(s.y0 + ((x - s.x0) * s.sy) / s.sx));
      }
    }
    edge.push(best || st.height);
  }
  const limit = (x) => edge[Math.max(0, Math.min(48, Math.round(((x + w) / (2 * w)) * 48)))];
  return { goal, w, h: Math.max(...edge), limit };
}
