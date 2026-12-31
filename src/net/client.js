// Cliente: predicción, reconciliación e interpolación (sección 6.1).
// Quien juega ve todo el partido en el presente: su réplica simula la pelota y a los demás
// hasta el instante en que el anfitrión va a recibir sus teclas. Las diferencias con el estado
// real se disuelven en unos cuadros. Quien mira no tiene teclas que adelantar: ve interpolado.
import { Game } from '../core/game.js';
import { loadStadium } from '../core/stadium.js';
import { TICK_MS, PHASE, CHARGE_TICKS, EV, IN } from '../core/constants.js';
import { MSG, encodeInputs, decodeState, encodePing } from './protocol.js';

// Cuánto en el pasado se ve lo remoto: ~83 ms, y más si la red llega a los saltos.
const INTERP_MIN = 5;
const INTERP_MAX = 15;
const STALE_MS = 1500;
const FREEZE_MS = 600; // sin noticias, seguir adivinando solo empeora la vuelta
const HOLD_TICKS = 12; // cuánto se supone que un rival mantiene sus últimas teclas
const SNAP_DIST = 200; // más que esto no es una corrección, es un salto
const DECAY = 0.9;
const lerp = (a, b, t) => a + (b - a) * t;

export class ClientRoom {
  constructor({ link, name, now = () => performance.now(), onChange = () => {}, onChat = () => {}, onBye = () => {}, pase = '' }) {
    Object.assign(this, { link, now, onChange, onChat, onBye });
    this.id = 0;
    this.game = null; // réplica con el mundo predicho
    this.seq = 0;
    this.pending = []; // entradas sin confirmar
    this.snaps = [];
    this.offset = null; // reloj local − reloj del anfitrión
    this.jitter = 0;
    this.interp = INTERP_MIN;
    this.heard = 0;
    this.ping = 0;
    this.events = [];
    this.names = new Map();
    this.corrections = 0;
    link.onCtl = (m) => this.onCtl(m);
    link.onFast = (b) => this.onFast(b);
    link.onClose = () => this.bye('Se perdió la conexión con el anfitrión.');
    const hello = () => link.sendCtl({ t: 'hola', nombre: name, pase });
    link.onBack = hello; // tras un corte, se presenta de nuevo con el mismo pase
    hello();
  }

  bye(reason) {
    if (this.closed) return;
    this.closed = true;
    this.onBye(reason);
  }

  onCtl(m) {
    if (!m || typeof m !== 'object') return;
    try {
      if (m.t === 'bienvenida') {
        this.id = m.id;
        this.game = new Game(loadStadium(m.estadio), {});
        this.snaps = [];
        this.pending = [];
        this.heard = this.now();
      } else if (m.t === 'estadio' && this.game) {
        this.game.setStadium(loadStadium(m.estadio));
        this.snaps = [];
      } else if (m.t === 'plantel' && this.game) this.applyRoster(m.plantel);
      else if (m.t === 'chat' || m.t === 'aviso') this.onChat(m);
      else if (m.t === 'chau') return this.bye(String(m.motivo ?? 'Fin de la conexión.'));
    } catch (e) {
      return this.bye(`La sala envió datos inválidos: ${e.message}`);
    }
    this.onChange();
  }

  applyRoster(list) {
    if (!Array.isArray(list)) return;
    const g = this.game;
    for (const p of [...g.players]) if (!list.some((r) => r.id === p.id)) g.removePlayer(p.id);
    for (const r of list) {
      const p = g.getPlayer(r.id) ?? g.addPlayer({ id: r.id, name: '', bot: !!r.bot, number: r.number });
      p.name = String(r.name).slice(0, 20);
      this.names.set(r.id, p.name);
      g.setTeam(r.id, r.team);
    }
  }

  /** Sin noticias del anfitrión hace rato: hay un corte en algún punto. */
  get stale() { return !!this.game && this.now() - this.heard > STALE_MS; }

  get me() { return this.game?.getPlayer(this.id); }

  onFast(buf) {
    if (!(buf instanceof ArrayBuffer) || !buf.byteLength) return;
    const type = new DataView(buf).getUint8(0);
    if (type === MSG.PONG) {
      const rtt = this.now() - new DataView(buf).getFloat64(1);
      this.ping = this.ping ? this.ping * 0.8 + rtt * 0.2 : rtt;
    } else if (type === MSG.STATE && this.game) {
      let s;
      try { s = decodeState(buf); } catch { return; }
      this.onState(s);
    }
  }

  onState(s) {
    const last = this.snaps[this.snaps.length - 1];
    if (last && s.tick <= last.tick) return; // llegó tarde o repetido
    this.heard = this.now();
    const t = this.heard - s.tick * TICK_MS;
    // El reloj sigue rápido al paquete más veloz y se relaja lento: ignora los picos de red.
    this.offset = this.offset === null || Math.abs(t - this.offset) > 1000 ? t : t < this.offset ? lerp(this.offset, t, 0.3) : lerp(this.offset, t, 0.02);
    this.jitter = Math.max(t - this.offset, this.jitter * 0.985);
    this.interp = lerp(this.interp, Math.max(INTERP_MIN, Math.min(INTERP_MAX, 4 + this.jitter / TICK_MS)), 0.1);
    this.snaps.push(s);
    if (this.snaps.length > 40) this.snaps.shift();
    // Lo que ya sonó en la réplica no se repite cuando lo confirma el anfitrión.
    const mine = !!this.me?.disc;
    for (const e of s.events) if (!mine || !this.isPredicted(e)) this.events.push(e);
    this.reconcile(s, last);
  }

  isPredicted(e) { return e.type === EV.BOUNCE || e.type === EV.POST || (e.type === EV.KICK && e.who === this.id); }

  /** Vuelve al estado confirmado y re-simula lo que el anfitrión todavía no procesó. */
  reconcile(s, prev) {
    const g = this.game;
    const me = this.me;
    const old = me?.disc ? this.discs().map((d) => [d, d.x, d.y]) : [];
    const phaseChanged = !prev || prev.phase !== s.phase || prev.paused !== s.paused || prev.kickTeam !== s.kickTeam;
    Object.assign(g, {
      tick: s.tick, phase: s.phase, phaseTicks: s.phaseTicks, clock: s.clock, score: s.score, paused: s.paused,
      overtime: s.overtime, kickTeam: s.kickTeam, winner: s.winner, scoreLimit: s.scoreLimit, timeLimit: s.timeLimit,
      lastGoal: s.goal && { ...s.goal, name: this.names.get(s.goal.by) ?? '' },
    });
    const put = (d, v) => { 
      d.x = v.x; d.y = v.y; d.vx = v.vx; d.vy = v.vy;
      const k = s.paused || s.phase === PHASE.KICKOFF_RESET ? 0 : 1;
      d.px = v.x - v.vx * k; d.py = v.y - v.vy * k;
    };
    const [ball, ...rest] = s.discs;
    put(g.ball, ball);
    rest.forEach((v, i) => g.moving[i] && put(g.moving[i], v));
    for (const v of s.players) {
      const p = g.getPlayer(v.id);
      if (!p) continue;
      if (p.team !== v.team) g.setTeam(v.id, v.team);
      if (!p.disc) continue;
      put(p.disc, v);
      p.input = v.input; p.prevKick = v.prevKick; p.charge = v.charge; p.shot = v.shot;
    }
    if (phaseChanged) g.refreshMasks();
    this.pending = this.pending.filter((i) => i.seq > s.ack);
    if (!me?.disc) return;
    this.pending.forEach((i, n) => this.simulate(i.input, n));
    g.events.length = 0;
    const cut = !prev || s.phase === PHASE.KICKOFF_RESET;
    for (const [d, x, y] of old) {
      const ex = x - d.x, ey = y - d.y;
      const jump = Math.hypot(ex, ey);
      if (d === me.disc && jump > 0.5) this.corrections++;
      if (cut || jump > SNAP_DIST) d.ex = d.ey = 0;
      else { d.ex = (d.ex || 0) + ex; d.ey = (d.ey || 0) + ey; }
    }
  }

  discs() {
    const g = this.game;
    return [g.ball, ...g.moving, ...g.players.filter((p) => p.disc).map((p) => p.disc)];
  }

  /** Un tick de la réplica, `ahead` ticks después del último estado confirmado. */
  simulate(input, ahead) {
    for (const p of this.game.players) if (p.id !== this.id && ahead >= HOLD_TICKS) p.input &= IN.KICK; // soltar la patada la dispararía
    this.me.input = input;
    this.game.stepPhysics();
  }

  tick(input) {
    if (!this.game || this.closed) return;
    this.seq++;
    this.pending.push({ seq: this.seq, input });
    if (this.pending.length > 120) this.pending.shift();
    this.link.sendFast(encodeInputs(this.seq, this.pending.map((i) => i.input)));
    if (this.seq % 60 === 1) this.link.sendFast(encodePing(MSG.PING, this.now()));
    if (!this.me?.disc || !this.snaps.length) return;
    if (this.now() - this.heard < FREEZE_MS) this.simulate(input, this.pending.length - 1);
    for (const e of this.game.events.splice(0)) if (this.isPredicted(e)) this.events.push(e);
    for (const d of this.discs()) { d.ex = (d.ex || 0) * DECAY; d.ey = (d.ey || 0) * DECAY; }
  }

  /** Posiciones a dibujar. */
  view(alpha = 1) {
    if (!this.game || !this.snaps.length) return null;
    return this.me?.disc ? this.present(alpha) : this.past();
  }

  present(alpha) {
    const g = this.game;
    const k = g.paused || g.phase === PHASE.KICKOFF_RESET || !g.running || this.now() - this.heard >= FREEZE_MS ? 1 : alpha;
    const at = (d) => ({ x: lerp(d.px, d.x, k) + (d.ex || 0), y: lerp(d.py, d.y, k) + (d.ey || 0) });
    return {
      ball: at(g.ball),
      discs: g.moving.map(at),
      players: g.players.filter((p) => p.disc).map((p) => ({ ...at(p.disc), id: p.id, team: p.team, charge: p.charge / CHARGE_TICKS, name: p.name, number: p.number })),
    };
  }

  past() {
    const g = this.game;
    const at = (this.now() - this.offset) / TICK_MS - this.interp;
    let b = this.snaps.findIndex((s) => s.tick >= at);
    if (b < 0) b = this.snaps.length - 1;
    const B = this.snaps[b];
    const A = this.snaps[Math.max(0, b - 1)];
    const k = B.tick === A.tick ? 1 : Math.max(0, Math.min(1, (at - A.tick) / (B.tick - A.tick)));
    const mix = (p, q) => (!p || Math.hypot(q.x - p.x, q.y - p.y) > 60 ? { x: q.x, y: q.y } : { x: lerp(p.x, q.x, k), y: lerp(p.y, q.y, k) });
    const players = [];
    for (const q of B.players) {
      const p = g.getPlayer(q.id);
      if (p) players.push({ ...mix(A.players.find((x) => x.id === q.id), q), id: q.id, team: q.team, charge: q.charge / CHARGE_TICKS, name: p.name, number: p.number });
    }
    return { ball: mix(A.discs[0], B.discs[0]), players, discs: B.discs.slice(1).map((q, i) => mix(A.discs[i + 1], q)) };
  }

  chat(texto) { this.link.sendCtl({ t: 'chat', texto }); }
  setTeam(equipo) { this.link.sendCtl({ t: 'equipo', equipo }); }
  close() {
    if (!this.closed) this.link.sendCtl({ t: 'me-voy' });
    this.closed = true;
    this.link.close();
  }
}
