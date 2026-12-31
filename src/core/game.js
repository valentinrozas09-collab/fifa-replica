// Reglas del partido y máquina de estados (sección 5). El anfitrión corre esta clase
// completa; los clientes la usan solo para predecir física (stepPhysics).
import {
  PHASE, RESET_TICKS, GOAL_TICKS, OVER_TICKS, KICKOFF_TIMEOUT, KICK_MARGIN, TPS, CHARGE_TICKS, SHOT_TICKS,
  GROUP, IN, RED, BLUE, SPEC, EV, teamGroup, teamKO, rival,
} from './constants.js';
import {
  makeDisc, integrate, collideDiscs, collideVertex, collideSegment, collidePlane, segmentsCross,
} from './physics.js';

const KO = GROUP.redKO | GROUP.blueKO;

/** Un toque da la potencia base; crece en forma lineal hasta la carga completa. */
export const kickPower = (charge, pp) => pp.kickStrength * (1 + (Math.max(0, charge - 1) / (CHARGE_TICKS - 1)) * (pp.chargeFactor - 1));

export class Game {
  constructor(stadium, { scoreLimit = 3, timeLimit = 3 } = {}) {
    this.scoreLimit = scoreLimit;
    this.timeLimit = timeLimit; // minutos; 0 = sin límite
    this.players = [];
    this.events = [];
    this.tick = 0;
    this.phase = PHASE.WAITING_PLAYERS;
    this.phaseTicks = 0;
    this.paused = false;
    this.resetMatch();
    this.setStadium(stadium);
  }

  resetMatch() {
    this.clock = 0;
    this.score = [0, 0, 0]; // índice = equipo
    this.kickTeam = RED;
    this.overtime = false;
    this.winner = SPEC;
    this.lastTouch = 0;
    this.lastKick = { id: 0, clock: 0 };
    this.lastGoal = null;
    this.touched = false;
    for (const p of this.players) { p.goals = 0; p.ownGoals = 0; }
  }

  setStadium(st) {
    this.stadium = st;
    // Copia propia: las barreras de saque cambian de grupo durante el partido.
    this.segments = st.segments.map((s) => ({ ...s, baseGroup: s.cGroup }));
    this.ball = makeDisc({ ...st.ballPhysics, cGroup: GROUP.ball, cMask: GROUP.all });
    this.extras = st.discs.map(makeDisc);
    this.moving = this.extras.filter((d) => d.invMass > 0);
    for (const p of this.players) p.disc = null;
    this.placeAll();
  }

  // ---------- jugadores ----------
  addPlayer({ id, name, team = SPEC, bot = false, number }) {
    const p = {
      id, name, team: SPEC, bot, number: number ?? id, input: 0, prevKick: false, charge: 0, shot: 0,
      disc: null, goals: 0, ownGoals: 0, idle: 0, level: null,
    };
    this.players.push(p);
    this.players.sort((a, b) => a.id - b.id); // orden fijo = resolución determinista
    if (team) this.setTeam(id, team);
    return p;
  }

  removePlayer(id) { this.players = this.players.filter((p) => p.id !== id); }
  getPlayer(id) { return this.players.find((p) => p.id === id); }

  setTeam(id, team) {
    const p = this.getPlayer(id);
    if (!p || p.team === team) return;
    p.team = team;
    p.disc = null;
    if (team) this.spawn(p);
  }

  spawn(p) {
    const mates = this.players.filter((q) => q.team === p.team);
    const [x, y] = this.spawnPoint(p.team, mates.indexOf(p));
    p.disc = makeDisc({ ...this.stadium.playerPhysics, x, y, cGroup: teamGroup(p.team), cMask: this.playerMask(p.team) });
    p.charge = 0;
    p.shot = 0;
  }

  /** Formación: 1 al medio, luego pares abiertos, cada fila un poco más atrás. */
  spawnPoint(team, i) {
    const dir = team === RED ? -1 : 1;
    const row = Math.floor((i + 1) / 2);
    const side = i === 0 ? 0 : i % 2 ? -1 : 1;
    const maxX = this.stadium.field.w - 30;
    const maxY = this.stadium.field.h - 30;
    const col = Math.floor(row / 3);
    return [
      dir * Math.min(maxX, this.stadium.spawnDistance + (row % 3) * 38 + col * 45),
      Math.max(-maxY, Math.min(maxY, side * (((row - 1) % 3) + 1) * 55)),
    ];
  }

  playerMask(team) {
    const base = GROUP.ball | GROUP.red | GROUP.blue | GROUP.wall;
    return this.kickoff ? base | teamKO(team) : base;
  }

  get kickoff() {
    return this.phase === PHASE.KICKOFF_RESET || this.phase === PHASE.KICKOFF_ACTIVE;
  }

  /** Durante el saque, quien saca puede entrar al círculo desde su campo; el resto queda afuera. */
  barrierGroup(group) {
    const ko = group & KO;
    if (ko === 0 || ko === KO) return group;
    return ko === teamKO(this.kickTeam) ? group & ~KO : group | KO;
  }

  refreshMasks() {
    for (const p of this.players) if (p.disc) p.disc.cMask = this.playerMask(p.team);
    for (const s of this.segments) s.cGroup = this.kickoff ? this.barrierGroup(s.baseGroup) : s.baseGroup;
  }

  placeAll() {
    Object.assign(this.ball, { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, hit: 0 });
    this.stadium.discs.forEach((d, i) => {
      Object.assign(this.extras[i], { x: d.x, y: d.y, px: d.x, py: d.y, vx: d.vx, vy: d.vy });
    });
    for (const p of this.players) if (p.team) this.spawn(p);
    this.refreshMasks();
  }

  // ---------- ciclo del partido ----------
  setPhase(phase) {
    this.phase = phase;
    this.phaseTicks = 0;
    if (phase === PHASE.KICKOFF_RESET) {
      this.touched = false;
      this.placeAll();
    } else {
      this.refreshMasks();
    }
  }

  start() {
    this.resetMatch();
    this.paused = false;
    this.setPhase(PHASE.KICKOFF_RESET);
  }

  stop() {
    this.paused = false;
    this.setPhase(PHASE.WAITING_PLAYERS);
    this.placeAll();
  }

  get running() { return this.phase !== PHASE.WAITING_PLAYERS; }

  emit(type, x = 0, y = 0, who = 0) { this.events.push({ type, x, y, who }); }

  /** Un tick autoritativo completo. */
  step() {
    this.tick++;
    if (!this.running || this.paused) return;
    this.phaseTicks++;
    switch (this.phase) {
      case PHASE.KICKOFF_RESET:
        if (this.phaseTicks >= RESET_TICKS) {
          this.setPhase(PHASE.KICKOFF_ACTIVE);
          this.emit(EV.WHISTLE);
        }
        return;
      case PHASE.KICKOFF_ACTIVE:
        this.stepPhysics();
        if (this.touched || this.phaseTicks >= KICKOFF_TIMEOUT) this.setPhase(PHASE.PLAYING);
        return;
      case PHASE.PLAYING:
        this.stepPhysics();
        this.clock++;
        if (!this.checkGoal()) this.checkTime();
        return;
      case PHASE.GOAL_SCORED:
        this.stepPhysics();
        if (this.phaseTicks >= GOAL_TICKS) {
          if (this.isDecided()) this.finish();
          else this.setPhase(PHASE.KICKOFF_RESET);
        }
        return;
      case PHASE.GAME_OVER:
        this.stepPhysics();
        if (this.phaseTicks >= OVER_TICKS) this.stop();
    }
  }

  isDecided() {
    const [, r, b] = this.score;
    if (this.overtime) return r !== b;
    const byScore = this.scoreLimit > 0 && Math.max(r, b) >= this.scoreLimit;
    const byTime = this.timeLimit > 0 && this.clock >= this.timeLimit * 60 * TPS && r !== b;
    return byScore || byTime;
  }

  finish() {
    this.winner = this.score[RED] > this.score[BLUE] ? RED : BLUE;
    this.setPhase(PHASE.GAME_OVER);
    this.emit(EV.END, 0, 0, this.winner);
  }

  checkTime() {
    if (this.timeLimit <= 0 || this.overtime || this.clock < this.timeLimit * 60 * TPS) return;
    if (this.score[RED] !== this.score[BLUE]) this.finish();
    else {
      this.overtime = true; // gol de oro
      this.emit(EV.OVERTIME);
    }
  }

  /** Cruce del recorrido de la pelota con la línea de meta (sección 5.1). */
  checkGoal() {
    const b = this.ball;
    for (const g of this.stadium.goals) {
      if (!segmentsCross(b.px, b.py, b.x, b.y, g.p0[0], g.p0[1], g.p1[0], g.p1[1])) continue;
      const team = rival(g.team);
      this.score[team]++;
      this.kickTeam = g.team;
      let p = this.getPlayer(this.lastTouch);
      // Un desvío del defensor no es gol en contra si el remate del rival es reciente.
      const shooter = this.getPlayer(this.lastKick.id);
      if (p && p.team !== team && shooter?.team === team && this.clock - this.lastKick.clock < 90) p = shooter;
      const own = !!p && p.team !== team;
      if (p) own ? p.ownGoals++ : p.goals++;
      this.lastGoal = { team, by: p?.id ?? 0, name: p?.name ?? '', own };
      this.setPhase(PHASE.GOAL_SCORED);
      this.emit(EV.GOAL, b.x, b.y, team);
      return true;
    }
    return false;
  }

  // ---------- física ----------
  stepPhysics() {
    if (this.phase === PHASE.KICKOFF_RESET || !this.running || this.paused) return;
    const { ball, extras, stadium } = this;
    const pp = stadium.playerPhysics;
    const active = this.players.filter((p) => p.disc);

    for (const p of active) {
      const d = p.disc;
      const kick = (p.input & IN.KICK) !== 0;
      if (kick) {
        if (!p.prevKick) p.charge = 0;
        p.shot = 0;
        if (p.charge < CHARGE_TICKS) p.charge++;
      } else if (p.prevKick) p.shot = SHOT_TICKS;
      p.prevKick = kick;
      p.idle = p.input === 0 ? p.idle + 1 : 0;
      d.hit = 0;
      if (p.shot > 0) {
        this.tryKick(p, pp);
        if (p.shot > 0) p.shot--;
        if (p.shot === 0) p.charge = 0;
      }
      const ix = (p.input & IN.RIGHT ? 1 : 0) - (p.input & IN.LEFT ? 1 : 0);
      const iy = (p.input & IN.DOWN ? 1 : 0) - (p.input & IN.UP ? 1 : 0);
      const accel = (kick ? pp.kickingAcceleration : pp.acceleration) * (p.input & IN.SPRINT ? pp.sprintFactor : 1);
      integrate(d, ix, iy, accel, kick ? pp.kickingDamping : pp.damping);
    }
    ball.hit = 0;
    integrate(ball, 0, 0, 0, ball.damping);
    for (const d of extras) { d.hit = 0; if (d.invMass > 0) integrate(d, 0, 0, 0, d.damping); }

    // Disco contra disco
    let post = false;
    for (let i = 0; i < active.length; i++) {
      const a = active[i].disc;
      if (collideDiscs(a, ball)) this.touch(active[i]);
      for (let j = i + 1; j < active.length; j++) collideDiscs(a, active[j].disc);
      for (const e of extras) collideDiscs(a, e);
    }
    const beforePost = ball.hit;
    for (let i = 0; i < extras.length; i++) {
      if (collideDiscs(ball, extras[i]) && ball.hit > beforePost) post = true;
      for (let j = i + 1; j < extras.length; j++) collideDiscs(extras[i], extras[j]);
    }
    const soft = ball.hit;

    // Contra la geometría fija
    this.collideStatic(ball);
    for (const p of active) this.collideStatic(p.disc);
    for (const d of this.moving) this.collideStatic(d);

    if (post && ball.hit > 0.6) this.emit(EV.POST, ball.x, ball.y);
    else if (ball.hit > soft && ball.hit > 0.8) this.emit(EV.BOUNCE, ball.x, ball.y);
  }

  collideStatic(d) {
    const { planes, vertexes } = this.stadium;
    for (const s of this.segments) collideSegment(d, s);
    for (const v of vertexes) collideVertex(d, v);
    for (const p of planes) collidePlane(d, p);
  }

  tryKick(p, pp) {
    const d = p.disc;
    const power = kickPower(p.charge, pp);
    let done = false;
    const hit = (o) => {
      const dx = o.x - d.x;
      const dy = o.y - d.y;
      const reach = d.radius + o.radius + KICK_MARGIN;
      const d2 = dx * dx + dy * dy;
      if (d2 > reach * reach || d2 === 0) return;
      const l = Math.sqrt(d2);
      const k = power * o.invMass;
      o.vx += (dx / l) * k;
      o.vy += (dy / l) * k;
      done = true;
      if (o === this.ball) {
        this.touch(p);
        this.lastKick = { id: p.id, clock: this.clock };
      }
    };
    hit(this.ball);
    for (const o of this.moving) if (o.cGroup & GROUP.ball) hit(o);
    if (done) {
      p.shot = 0; // un disparo por pulsación
      this.emit(EV.KICK, d.x, d.y, p.id);
    }
  }

  touch(p) {
    this.touched = true;
    if (this.phase === PHASE.KICKOFF_ACTIVE || this.phase === PHASE.PLAYING) this.lastTouch = p.id;
  }
}
