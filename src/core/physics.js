// Motor de discos 2D con paso fijo. Solo usa + - * / y Math.sqrt, que IEEE 754
// define de forma exacta: mismas entradas => mismo resultado en cualquier motor JS.

export function makeDisc(o) {
  const x = o.x ?? 0;
  const y = o.y ?? 0;
  return {
    x, y, px: x, py: y,
    vx: o.vx ?? 0, vy: o.vy ?? 0,
    gx: o.gx ?? 0, gy: o.gy ?? 0,
    radius: o.radius, bCoef: o.bCoef, invMass: o.invMass, damping: o.damping ?? 0.99,
    cGroup: o.cGroup, cMask: o.cMask,
    hit: 0, // rapidez del impacto más fuerte del tick (para sonido, no afecta la física)
  };
}

export const canCollide = (a, b) => (a.cMask & b.cGroup) !== 0 && (b.cMask & a.cGroup) !== 0;

/** Euler semi-implícito: primero velocidad, después posición (sección 2.2). */
export function integrate(d, ix, iy, accel, damping) {
  if (ix !== 0 || iy !== 0) {
    const len = Math.sqrt(ix * ix + iy * iy);
    d.vx += (ix / len) * accel;
    d.vy += (iy / len) * accel;
  }
  d.vx += d.gx;
  d.vy += d.gy;
  d.vx *= damping;
  d.vy *= damping;
  d.px = d.x;
  d.py = d.y;
  if (d.invMass > 0) {
    d.x += d.vx;
    d.y += d.vy;
  }
}

/** Disco contra disco (sección 3.1). Devuelve true si hubo contacto. */
export function collideDiscs(a, b) {
  if (!canCollide(a, b)) return false;
  const total = a.invMass + b.invMass;
  if (total === 0) return false;
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  const r = a.radius + b.radius;
  const d2 = dx * dx + dy * dy;
  if (d2 >= r * r) return false;
  let d = Math.sqrt(d2);
  if (d === 0) { dx = 1; dy = 0; d = 1; } // centros idénticos: normal arbitraria pero fija
  const nx = dx / d;
  const ny = dy / d;
  const p = r - (d2 === 0 ? 0 : d);
  const sa = p * (a.invMass / total);
  const sb = p * (b.invMass / total);
  a.x -= nx * sa; a.y -= ny * sa;
  b.x += nx * sb; b.y += ny * sb;
  const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
  if (vn > 0) return true;
  const j = (-(1 + a.bCoef * b.bCoef) * vn) / total;
  a.vx -= j * a.invMass * nx; a.vy -= j * a.invMass * ny;
  b.vx += j * b.invMass * nx; b.vy += j * b.invMass * ny;
  if (-vn > a.hit) a.hit = -vn;
  if (-vn > b.hit) b.hit = -vn;
  return true;
}

/** Empuja `d` a lo largo de la normal y rebota contra algo de masa infinita. */
function resolveStatic(d, nx, ny, pen, bCoef) {
  d.x += nx * pen;
  d.y += ny * pen;
  const vn = d.vx * nx + d.vy * ny;
  if (vn < 0) {
    const k = (1 + d.bCoef * bCoef) * vn;
    d.vx -= k * nx;
    d.vy -= k * ny;
    if (-vn > d.hit) d.hit = -vn;
  }
  return true;
}

export function collideVertex(d, v) {
  if (!canCollide(d, v)) return false;
  return collidePoint(d, v.x, v.y, v.bCoef);
}

function collidePoint(d, x, y, bCoef) {
  const dx = d.x - x;
  const dy = d.y - y;
  const d2 = dx * dx + dy * dy;
  if (d2 >= d.radius * d.radius || d2 === 0) return false;
  const l = Math.sqrt(d2);
  return resolveStatic(d, dx / l, dy / l, d.radius - l, bCoef);
}

export function collidePlane(d, p) {
  if (!canCollide(d, p)) return false;
  const s = d.x * p.nx + d.y * p.ny - p.dist;
  if (s >= d.radius) return false;
  return resolveStatic(d, p.nx, p.ny, d.radius - s, p.bCoef);
}

/** Cruce de los segmentos A->B y C->D (también se usa para detectar goles). */
export function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const rx = bx - ax, ry = by - ay;
  const sx = dx - cx, sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (den === 0) return false;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / den;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

/** Disco contra segmento recto o arco (sección 3.3), con protección anti-túnel. */
export function collideSegment(d, s) {
  if (!canCollide(d, s)) return false;
  return s.R ? collideArc(d, s) : collideLine(d, s);
}

function collideLine(d, s) {
  const { x0, y0, sx, sy, len2, nx, ny } = s;
  let side = (d.x - x0) * nx + (d.y - y0) * ny;
  const before = (d.px - x0) * nx + (d.py - y0) * ny;
  // Si el centro atravesó la pared en este tick, se resuelve desde el lado de origen.
  if (side * before < 0 && segmentsCross(d.px, d.py, d.x, d.y, x0, y0, s.x1, s.y1)) {
    const k = before > 0 ? 1 : -1;
    return resolveStatic(d, nx * k, ny * k, d.radius - side * k, s.bCoef);
  }
  const t = ((d.x - x0) * sx + (d.y - y0) * sy) / len2;
  if (t <= 0) return collidePoint(d, x0, y0, s.bCoef);
  if (t >= 1) return collidePoint(d, s.x1, s.y1, s.bCoef);
  const k = side === 0 ? (before >= 0 ? 1 : -1) : side > 0 ? 1 : -1;
  side *= k;
  if (side >= d.radius) return false;
  return resolveStatic(d, nx * k, ny * k, d.radius - side, s.bCoef);
}

/** ¿El vector (cx,cy) desde el centro del arco cae dentro del sector angular? */
export function inArc(s, cx, cy) {
  const k = s.sign;
  if (s.big) {
    const out = (s.a1x * cy - s.a1y * cx) * k > 0 && (cx * s.a0y - cy * s.a0x) * k > 0;
    return !out;
  }
  return (s.a0x * cy - s.a0y * cx) * k >= 0 && (cx * s.a1y - cy * s.a1x) * k >= 0;
}

function collideArc(d, s) {
  const cx = d.x - s.ox;
  const cy = d.y - s.oy;
  if (!inArc(s, cx, cy)) {
    return collidePoint(d, s.x0, s.y0, s.bCoef) || collidePoint(d, s.x1, s.y1, s.bCoef);
  }
  const dist = Math.sqrt(cx * cx + cy * cy);
  if (dist === 0) return false;
  const bx = d.px - s.ox;
  const by = d.py - s.oy;
  const before = Math.sqrt(bx * bx + by * by) - s.R;
  const side = dist - s.R;
  const crossed = side * before < 0 && inArc(s, bx, by);
  const k = (crossed ? before : side) >= 0 ? 1 : -1;
  if (!crossed && side * k >= d.radius) return false;
  return resolveStatic(d, (cx / dist) * k, (cy / dist) * k, d.radius - side * k, s.bCoef);
}
