// Bots en tres capas (sección 7): percepción -> táctica -> control motor.
// La única salida es el mismo byte de 6 bits que produce un jugador humano.
import { kickPower } from '../core/game.js';
import { IN, PHASE, KICK_MARGIN, rival, teamGroup } from '../core/constants.js';

export const LEVELS = {
  facil: { label: 'Fácil', delay: 15, horizon: 5, noise: 0.32, patience: 0, dead: 7, rest: 32, sprint: Infinity, load: 0 },
  medio: { label: 'Medio', delay: 8, horizon: 15, noise: 0.17, patience: 0.35, dead: 5, rest: 22, sprint: 170, load: 0.02 },
  dificil: { label: 'Difícil', delay: 4, horizon: 30, noise: 0.09, patience: 0.7, dead: 4, rest: 15, sprint: 95, load: 0.06 },
  leyenda: { label: 'Leyenda', delay: 0, horizon: 45, noise: 0.015, patience: 1, dead: 3, rest: 9, sprint: 60, load: 0.12 },
};

const PLAYER_SPEED = 2.2; // crucero, algo por debajo del máximo teórico de 2,4 px/tick
const SPRINT_SPEED = 2.8; // promedio de un tramo que se corre en parte
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Generador propio (mulberry32) para que las pruebas con bots sean repetibles. */
export function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Desplazamiento libre tras n ticks: v · d · (1 − dⁿ) / (1 − d). */
export function predictBall(b, n, damping, field) {
  const k = (damping * (1 - damping ** n)) / (1 - damping);
  const x = b.x + b.vx * k;
  let y = b.y + b.vy * k;
  const lim = field.limit(x) - 10;
  if (y > lim) y = lim - (y - lim) * 0.5; // rebote en banda con restitución 0,5
  else if (y < -lim) y = -lim + (-lim - y) * 0.5;
  return { x: clamp(x, -field.w + 10, field.w - 10), y: clamp(y, -lim, lim) };
}

export class BotSquad {
  constructor(game, seed = 1) {
    this.game = game;
    this.rng = makeRng(seed);
    this.memory = []; // últimos estados de la pelota (buffer de reacción)
    this.brains = new Map();
  }

  /** Escribe `input` en cada bot. Llamar una vez por tick, antes de game.step(). */
  update() {
    const g = this.game;
    const b = g.ball;
    this.memory.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy });
    if (this.memory.length > 32) this.memory.shift();
    if (g.phase === PHASE.KICKOFF_RESET) this.memory.length = 1;

    for (const team of [1, 2]) {
      const mates = g.players.filter((p) => p.team === team && p.disc);
      const bots = mates.filter((p) => p.bot);
      if (!bots.length) continue;
      this.assignRoles(team, mates, bots);
      for (const p of bots) p.input = this.think(p, mates);
    }
  }

  brain(p) {
    let m = this.brains.get(p.id);
    if (!m) this.brains.set(p.id, (m = { role: 'delantero', aim: 0, aimTicks: 0, stuck: 0, lastKick: 0, dodge: 1, spot: null, loading: false }));
    return m;
  }

  perceive(level) {
    const seen = this.memory[Math.max(0, this.memory.length - 1 - level.delay)];
    // Compensa el retardo extrapolando, hasta donde alcanza el horizonte del nivel.
    // Lo que no puede compensar es un cambio de dirección que todavía no vio.
    const n = Math.min(level.delay, level.horizon);
    if (n === 0) return seen;
    const { ballPhysics: bp, field } = this.game.stadium;
    const k = bp.damping ** n;
    return { ...predictBall(seen, n, bp.damping, field), vx: seen.vx * k, vy: seen.vy * k };
  }

  // ---------- capa táctica ----------
  assignRoles(team, mates, bots) {
    const g = this.game;
    const own = g.stadium.field.goal[team];
    const b = g.ball;
    const cost = (p) => {
      const d = p.disc;
      const behind = (b.x - d.x) * Math.sign(-own.x) > 0 ? 0 : 60; // del lado equivocado de la pelota
      const holds = p.bot && this.brain(p).role === 'delantero' ? -25 : 0; // histéresis
      return Math.hypot(b.x - d.x, b.y - d.y) + behind + holds;
    };
    let rest = [...bots];
    const human = mates.some((p) => !p.bot);

    // El arquero es el bot más cercano al arco, si el equipo tiene al menos dos jugadores.
    if (mates.length >= 2) {
      const gk = rest.reduce((a, p) => {
        const s = Math.hypot(p.disc.x - own.x, p.disc.y - own.y) - (this.brain(p).role === 'arquero' ? 90 : 0);
        return !a || s < a.s ? { p, s } : a;
      }, null).p;
      this.brain(gk).role = 'arquero';
      rest = rest.filter((p) => p !== gk);
    }
    if (!rest.length) return;
    const runner = rest.reduce((a, p) => (!a || cost(p) < cost(a) ? p : a), null);
    // Si una persona está mejor ubicada (y no está quieta), el bot le deja la jugada.
    const humanBest = human && mates.some((p) => !p.bot && p.idle < 90 && cost(p) + 30 < cost(runner));
    for (const p of rest) this.brain(p).role = p === runner && !humanBest ? 'delantero' : 'apoyo';
  }

  think(p, mates) {
    const g = this.game;
    const level = LEVELS[p.level] ?? LEVELS.medio;
    const m = this.brain(p);
    const ball = this.perceive(level);
    if (!g.running || g.phase === PHASE.KICKOFF_RESET || g.phase === PHASE.GAME_OVER) return 0;

    if (--m.aimTicks <= 0) {
      m.aim = (this.rng() * 2 - 1) * level.noise;
      m.aimTicks = 40 + Math.floor(this.rng() * 40);
      if (this.rng() < 0.4) m.dodge = -m.dodge;
      // Trabado: la pelota sigue en el mismo lugar que en el sorteo anterior.
      const still = m.spot && Math.hypot(ball.x - m.spot.x, ball.y - m.spot.y) < 22;
      if (still && g.phase === PHASE.PLAYING && Math.hypot(ball.x - p.disc.x, ball.y - p.disc.y) < 90) m.stuck = 28;
      m.spot = { x: ball.x, y: ball.y };
    }
    if (g.phase === PHASE.KICKOFF_ACTIVE && (g.kickTeam !== p.team || m.role !== 'delantero')) {
      // Único bot junto a una persona quieta: alguien tiene que sacar.
      const alone = g.kickTeam === p.team && g.phaseTicks > 240 && m.role === 'arquero' && mates.length <= 2;
      if (!alone) return this.hold(p, ball, m, level, mates);
      return this.attack(p, ball, m, level);
    }
    if (m.role === 'arquero') return this.keep(p, ball, m, level, mates);
    if (m.role === 'apoyo') return this.support(p, ball, m, level, mates);
    return this.attack(p, ball, m, level);
  }

  hold(p, ball, m, level, mates) {
    return m.role === 'arquero' ? this.keep(p, ball, m, level, mates) : 0;
  }

  // ---------- roles ----------
  attack(p, ball, m, level) {
    const g = this.game;
    const { field, playerPhysics: pp, ballPhysics: bp } = g.stadium;
    const target = field.goal[rival(p.team)];
    const own = field.goal[p.team];
    const d = p.disc;
    const reach = pp.radius + bp.radius;

    // Primer instante, dentro del horizonte, en que el bot llega a la pelota.
    let spot = ball;
    for (let n = 0; n <= level.horizon; n += 3) {
      spot = predictBall(ball, n, bp.damping, field);
      if (Math.hypot(spot.x - d.x, spot.y - d.y) - reach <= n * (level.sprint < 200 ? SPRINT_SPEED : PLAYER_SPEED)) break;
    }

    // Puntería: el palo más lejano al defensor que esté tapando, más el ruido del nivel.
    let aimY = target.y;
    if (level.patience > 0.3) {
      const block = g.players
        .filter((q) => q.team === rival(p.team) && q.disc && Math.abs(q.disc.x - target.x) < 150)
        .sort((a, b) => Math.abs(a.disc.x - target.x) - Math.abs(b.disc.x - target.x))[0];
      const open = block ? (block.disc.y > target.y ? -1 : 1) : 0;
      aimY += open * target.half * 0.7;
    }
    let dx = target.x - spot.x;
    let dy = aimY - spot.y;
    const len = Math.hypot(dx, dy) || 1;
    const cos = Math.cos(m.aim), sin = Math.sin(m.aim);
    [dx, dy] = [(dx * cos - dy * sin) / len, (dx * sin + dy * cos) / len];

    // Rival parado justo adelante: gambetear en diagonal en vez de chocar de frente.
    const front = level.horizon > 5 && g.players.some((q) => {
      if (q.team !== rival(p.team) || !q.disc) return false;
      const ex = q.disc.x - spot.x, ey = q.disc.y - spot.y;
      const along = ex * dx + ey * dy;
      return along > 0 && along < 75 && Math.abs(ex * -dy + ey * dx) < 24;
    });
    if (front) {
      const t = 0.75 * m.dodge;
      [dx, dy] = [dx * Math.cos(t) - dy * Math.sin(t), dx * Math.sin(t) + dy * Math.cos(t)];
    }

    const bx = spot.x - d.x;
    const by = spot.y - d.y;
    const bd = Math.hypot(bx, by) || 1;
    const dot = (bx * dx + by * dy) / bd;
    let tx, ty;
    if (m.stuck > 0) {
      m.stuck--; // despegarse un momento y volver a entrar por otro lado
      tx = d.x - dy * 50 * m.dodge - Math.sign(-own.x) * 40;
      ty = d.y + dx * 50 * m.dodge;
    } else if (dot > 0.65 && bd < 120) {
      tx = spot.x + dx * 14; // alineado: atravesar la pelota
      ty = spot.y + dy * 14;
    } else {
      const off = reach + 6; // punto de aproximación detrás de la pelota
      tx = spot.x - dx * off;
      ty = spot.y - dy * off;
      if (dot < 0.1 && bd < 110) {
        // Está adelante de la pelota: rodearla por el costado más corto, sin tocarla.
        const side = -dy * -bx + dx * -by >= 0 ? 1 : -1;
        tx = spot.x - dy * side * (off + 12) - dx * 12;
        ty = spot.y + dx * side * (off + 12) - dy * 12;
      }
    }
    return this.steer(p, tx, ty, level) | this.maybeKick(p, ball, m, level, dx, dy, own, target, true);
  }

  support(p, ball, m, level, mates) {
    const g = this.game;
    const { field } = g.stadium;
    const own = field.goal[p.team];
    const d = p.disc;
    const near = Math.hypot(ball.x - d.x, ball.y - d.y);
    const pushed = Math.sign(own.x) * ball.x > field.w * 0.35;
    const attacking = -Math.sign(own.x) * ball.x > field.w * 0.1;
    if (near < 75 && !mates.some((q) => q !== p && q.disc && Math.hypot(ball.x - q.disc.x, ball.y - q.disc.y) < near)) {
      return this.attack(p, ball, m, level);
    }
    // Entre la pelota y el arco propio, corrido hacia el rival que está libre.
    const slot = mates.filter((q) => q.bot && this.brain(q).role === 'apoyo').indexOf(p);
    const f = (attacking ? 0.9 : pushed ? 0.5 : 0.62) - slot * 0.14;
    let tx = own.x + (ball.x - own.x) * f;
    let ty = own.y + (ball.y - own.y) * f;
    const free = g.players
      .filter((q) => q.team === rival(p.team) && q.disc)
      .map((q) => ({ q, s: Math.hypot(q.disc.x - own.x, q.disc.y - own.y) + 0.4 * Math.hypot(q.disc.x - tx, q.disc.y - ty) }))
      .sort((a, b) => a.s - b.s)[slot];
    if (free) {
      tx += (free.q.disc.x - tx) * 0.2;
      ty += (free.q.disc.y - ty) * 0.35;
    }
    ty += (slot % 2 ? -1 : 1) * 40;
    return this.steer(p, tx, clamp(ty, -field.limit(tx) + 25, field.limit(tx) - 25), level);
  }

  keep(p, ball, m, level, mates) {
    const g = this.game;
    const { field, ballPhysics: bp } = g.stadium;
    const own = field.goal[p.team];
    const d = p.disc;
    const out = -Math.sign(own.x); // sentido hacia el centro
    const dist = Math.hypot(ball.x - own.x, ball.y - own.y);
    const near = Math.hypot(ball.x - d.x, ball.y - d.y);
    const covered = mates.some((q) => q !== p && q.disc && Math.hypot(ball.x - q.disc.x, ball.y - q.disc.y) + 20 < near);

    if (g.phase === PHASE.PLAYING && !covered && (near < 60 || (dist < 110 && Math.hypot(ball.vx, ball.vy) < 1.8))) {
      return this.attack(p, ball, m, level); // salir a despejar
    }
    // Bisectriz del ángulo pelota -> palos.
    const a = this.unit(own.x - ball.x, own.y - own.half - ball.y);
    const b = this.unit(own.x - ball.x, own.y + own.half - ball.y);
    const bis = this.unit(a.x + b.x, a.y + b.y);
    const lineX = own.x + out * clamp(dist * 0.08, 20, 38);
    let ty = Math.abs(bis.x) > 0.05 ? ball.y + (bis.y * (lineX - ball.x)) / bis.x : own.y;
    // Remate en camino: ir a donde va a cruzar, si el horizonte del nivel alcanza a verlo.
    if (ball.vx * out < -1.5) {
      for (let n = 2; n <= level.horizon; n += 2) {
        const f = predictBall(ball, n, bp.damping, field);
        if ((f.x - lineX) * out <= 0) { ty = f.y; break; }
      }
    }
    ty = clamp(ty + m.aim * own.half * 2.2, own.y - own.half + 8, own.y + own.half - 8);
    return this.steer(p, lineX, ty, level) | this.maybeKick(p, ball, m, level, out, 0, own, field.goal[rival(p.team)]);
  }

  unit(x, y) {
    const l = Math.hypot(x, y) || 1;
    return { x: x / l, y: y / l };
  }

  // ---------- control motor ----------
  /** Decide la tecla de patada: toque corto, seguir cargando o soltar. */
  maybeKick(p, ball, m, level, dx, dy, own, target, canLoad = false) {
    const g = this.game;
    m.lastKick++;
    const { playerPhysics: pp, ballPhysics: bp } = g.stadium;
    const bx = ball.x - p.disc.x;
    const by = ball.y - p.disc.y;
    const dist = Math.hypot(bx, by) || 1;
    const reach = pp.radius + bp.radius + KICK_MARGIN;
    const dot = (bx * dx + by * dy) / dist;
    const ready = dist < reach && dot > 0.65 && this.goodShot(p, ball, level, bx / dist, by / dist, own, target);

    if (p.prevKick) {
      if (!m.loading) return 0; // era un toque: soltar ya
      if (!ready && canLoad && dist < 130) return IN.KICK;
      m.loading = false; // soltar: dispara, o se cancela si la pelota quedó lejos
      m.lastKick = 0;
      return 0;
    }
    if (m.lastKick < level.rest) return 0;
    if (ready) {
      m.lastKick = 0;
      return IN.KICK;
    }
    // Llegando a la pelota bien perfilado y sin nadie encima: ir cargando el remate.
    const toGoal = Math.hypot(target.x - ball.x, target.y - ball.y);
    if (canLoad && dist > reach && dist < 100 && dot > 0.6 && toGoal > 150 && toGoal < 620 && this.rng() < level.load) {
      m.loading = true;
      return IN.KICK;
    }
    return 0;
  }

  goodShot(p, ball, level, nx, ny, own, target) {
    const g = this.game;
    const { playerPhysics: pp, ballPhysics: bp, field } = g.stadium;
    const out = -Math.sign(own.x);
    if (nx * out < -0.1) return false; // nunca hacia el arco propio

    // Los niveles altos no rematan a cualquier lado si nadie los presiona.
    if (level.patience > 0 && nx * out > 0) {
      const power = kickPower(p.charge, pp);
      const vx = ball.vx + nx * power;
      const vy = ball.vy + ny * power;
      const t = (target.x - ball.x) / (vx || 1e-6);
      const y = this.fold(ball.y + vy * t, field.h - 10);
      // La pelota pierde velocidad en forma lineal con la distancia: exigir que llegue viva.
      const arrive = Math.hypot(vx, vy) - (1 - bp.damping) * Math.hypot(target.x - ball.x, target.y - ball.y);
      const onGoal = t > 0 && arrive > 2.6 && Math.abs(y - target.y) < target.half - 6;
      const pressed = g.players.some((q) => q.team === rival(p.team) && q.disc && Math.hypot(q.disc.x - ball.x, q.disc.y - ball.y) < 60);
      const deep = Math.abs(ball.x - own.x) < field.w * 0.55;
      if (!onGoal && !pressed && !deep && this.rng() < level.patience) return false;
    }
    return true;
  }

  /** Refleja una coordenada contra las bandas ±lim. */
  fold(y, lim) {
    for (let i = 0; i < 4 && Math.abs(y) > lim; i++) y = y > 0 ? 2 * lim - y : -2 * lim - y;
    return y;
  }

  /** Punto objetivo -> teclas, descontando la inercia y con zona muerta. */
  steer(p, tx, ty, level) {
    const d = p.disc;
    const { field } = this.game.stadium;
    // Rodear postes y faroles que se crucen en el camino.
    for (const e of this.game.extras) {
      if (e.invMass > 0 || !(e.cMask & teamGroup(p.team))) continue;
      const ex = e.x - d.x, ey = e.y - d.y;
      const gap = e.radius + d.radius + 6;
      const l = Math.hypot(tx - d.x, ty - d.y) || 1;
      const ux = (tx - d.x) / l, uy = (ty - d.y) / l;
      const along = ex * ux + ey * uy;
      const across = ex * -uy + ey * ux;
      if (along > 0 && along < Math.min(l, 70) && Math.abs(across) < gap) {
        const side = across > 0 ? -1 : 1;
        tx = e.x - uy * side * (gap + 8);
        ty = e.y + ux * side * (gap + 8);
        break;
      }
    }
    tx = clamp(tx, -field.w - 25, field.w + 25);
    const dx = tx - d.x - d.vx * 9;
    const dy = ty - d.y - d.vy * 9;
    const l = Math.hypot(dx, dy);
    if (l < level.dead) return 0;
    let input = 0;
    if (Math.abs(dx) > l * 0.383) input |= dx > 0 ? IN.RIGHT : IN.LEFT;
    if (Math.abs(dy) > l * 0.383) input |= dy > 0 ? IN.DOWN : IN.UP;
    if (l > level.sprint) input |= IN.SPRINT;
    return input;
  }
}
