// Anfitrión autoritativo: corre la física real y difunde el estado.
import { Game } from '../core/game.js';
import { loadStadium } from '../core/stadium.js';
import { TEAM_NAME, SPEC, RED, BLUE } from '../core/constants.js';
import { BotSquad, LEVELS } from '../ai/bots.js';
import { MSG, ACK_OFFSET, encodeState, decodeInputs, encodePing } from './protocol.js';

const SNAPSHOT_EVERY = 2; // ticks -> 30 por segundo
const MAX_QUEUE = 8;
const AWAY_TICKS = 1500; // 25 s para volver tras un corte sin perder el lugar
export const MAX_PLAYERS = 24;
const clean = (s, n) => String(s ?? '').replace(/[\p{C}]/gu, '').trim().slice(0, n);

export class HostRoom {
  constructor({ stadium, hostName, onChange = () => {}, onChat = () => {}, seed = 1 }) {
    this.stadiumRaw = stadium;
    this.game = new Game(loadStadium(stadium), {});
    this.squad = new BotSquad(this.game, seed);
    this.peers = new Map(); // idJugador -> {link, queue, ack, tokens}
    this.away = new Map(); // idJugador -> {pase, ticks} de quien perdió la conexión
    this.onChange = onChange;
    this.onChat = onChat;
    this.pendingEvents = [];
    this.me = this.game.addPlayer({ id: 1, name: clean(hostName, 16) || 'Anfitrión', team: RED });
  }

  freeId() {
    for (let i = 1; i < 255; i++) if (!this.game.getPlayer(i)) return i;
    return 0;
  }

  // ---------- conexiones ----------
  addLink(link) {
    const peer = { link, id: 0, queue: [], ack: 0, seen: 0, tokens: 8, low: Infinity };
    link.onCtl = (m) => this.onCtl(peer, m);
    link.onFast = (b) => this.onFast(peer, b);
    link.onClose = () => this.drop(peer);
  }

  drop(peer) {
    if (!peer.id || !this.peers.has(peer.id)) return;
    const p = this.game.getPlayer(peer.id);
    this.peers.delete(peer.id);
    if (p && peer.pase && !peer.bye) {
      p.input = 0;
      this.away.set(p.id, { pase: peer.pase, ticks: AWAY_TICKS });
      return this.say(`${p.name} perdió la conexión. Se le guarda el lugar unos segundos.`);
    }
    this.remove(peer.id);
  }

  remove(id) {
    const p = this.game.getPlayer(id);
    this.away.delete(id);
    if (!p) return;
    this.game.removePlayer(id);
    this.say(`${p.name} salió de la sala.`);
    this.sync();
  }

  /** Quien vuelve presenta su pase secreto y recupera su lugar. */
  returning(pase) {
    if (!pase) return 0;
    for (const [id, a] of this.away) if (a.pase === pase) { this.away.delete(id); return id; }
    for (const [id, old] of this.peers) if (old.pase === pase) { this.peers.delete(id); old.id = 0; return id; }
    return 0;
  }

  onCtl(peer, m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hola' && !peer.id) {
      const pase = clean(m.pase, 64);
      peer.pase = pase.length >= 16 ? pase : '';
      const back = this.returning(peer.pase);
      if (back) {
        peer.id = back;
        this.peers.set(back, peer);
        peer.link.sendCtl({ t: 'bienvenida', id: back, estadio: this.stadiumRaw });
        this.say(`${this.game.getPlayer(back).name} volvió.`);
        return this.sync();
      }
      const id = this.freeId();
      if (this.game.players.length >= MAX_PLAYERS || !id) {
        peer.link.sendCtl({ t: 'chau', motivo: 'La sala está llena.' });
        return peer.link.close();
      }
      peer.id = id;
      this.peers.set(id, peer);
      this.game.addPlayer({ id, name: clean(m.nombre, 16) || `Jugador ${id}` });
      peer.link.sendCtl({ t: 'bienvenida', id, estadio: this.stadiumRaw });
      this.say(`${this.game.getPlayer(id).name} entró a la sala.`);
      return this.sync();
    }
    if (!peer.id) return;
    if (m.t === 'me-voy') { peer.bye = true; return this.drop(peer); }
    if (peer.tokens < 1) return; // límite de mensajes por segundo
    peer.tokens--;
    if (m.t === 'equipo' && [SPEC, RED, BLUE].includes(m.equipo)) this.setTeam(peer.id, m.equipo);
    else if (m.t === 'chat') this.chat(peer.id, m.texto);
  }

  onFast(peer, buf) {
    if (!peer.id || !(buf instanceof ArrayBuffer) || buf.byteLength < 1 || buf.byteLength > 64) return;
    const type = new DataView(buf).getUint8(0);
    if (type === MSG.PING && buf.byteLength === 9) {
      peer.link.sendFast(encodePing(MSG.PONG, new DataView(buf).getFloat64(1)));
    } else if (type === MSG.INPUT) {
      const list = decodeInputs(buf) ?? [];
      // Al entrar, la redundancia trae historia vieja que solo sumaría retardo.
      for (const i of peer.seen ? list : list.slice(-1)) {
        // Solo lo nuevo, y sin aceptar saltos absurdos de secuencia.
        if (i.seq <= peer.seen || (peer.seen && i.seq > peer.seen + 600)) continue;
        peer.seen = i.seq;
        peer.queue.push(i);
      }
    }
  }

  // ---------- acciones de sala ----------
  say(texto) { this.broadcast({ t: 'aviso', texto }); this.onChat({ texto }); }

  chat(id, texto) {
    const t = clean(texto, 140);
    const p = this.game.getPlayer(id);
    if (!t || !p) return;
    const m = { t: 'chat', de: p.name, equipo: p.team, texto: t };
    this.broadcast(m);
    this.onChat(m);
  }

  setTeam(id, team) { this.game.setTeam(id, team); this.sync(); }

  addBot(team, level) {
    const id = this.freeId();
    if (!id || this.game.players.length >= MAX_PLAYERS) return;
    const p = this.game.addPlayer({ id, name: `${LEVELS[level].label} ${id}`, team, bot: true });
    p.level = level;
    this.sync();
  }

  kick(id) {
    if (id === this.me.id) return;
    const peer = this.peers.get(id);
    if (peer) {
      peer.bye = true;
      peer.link.sendCtl({ t: 'chau', motivo: 'El anfitrión te sacó de la sala.' });
      this.drop(peer);
      setTimeout(() => peer.link.close(), 200);
    } else {
      this.away.delete(id);
      this.game.removePlayer(id);
      this.sync();
    }
  }

  setStadium(raw) {
    const st = loadStadium(raw); // lanza si es inválido
    if (this.game.running) this.game.stop();
    this.stadiumRaw = raw;
    this.game.setStadium(st);
    this.broadcast({ t: 'estadio', estadio: raw });
    this.say(`Cancha: ${st.name}.`);
    this.sync();
  }

  setLimits(score, time) {
    this.game.scoreLimit = Math.max(0, Math.min(14, score | 0));
    this.game.timeLimit = Math.max(0, Math.min(14, time | 0));
    this.onChange();
  }

  start() {
    const { players } = this.game;
    if (!players.some((p) => p.team)) return this.say(`Falta gente en ${TEAM_NAME[RED]} y ${TEAM_NAME[BLUE]}.`);
    this.game.start();
    this.onChange();
  }
  stop() { this.game.stop(); this.onChange(); }
  pause() { if (this.game.running) { this.game.paused = !this.game.paused; this.onChange(); } }

  roster() {
    return this.game.players.map((p) => ({ id: p.id, name: p.name, team: p.team, bot: p.bot, number: p.number }));
  }
  sync() { this.broadcast({ t: 'plantel', plantel: this.roster() }); this.onChange(); }
  broadcast(m) { for (const p of this.peers.values()) p.link.sendCtl(m); }

  // ---------- un tick ----------
  tick(localInput) {
    const g = this.game;
    this.me.input = localInput;
    for (const [id, a] of this.away) if (--a.ticks <= 0) this.remove(id);
    for (const [id, peer] of this.peers) {
      peer.tokens = Math.min(8, peer.tokens + 4 / 60);
      const p = g.getPlayer(id);
      // Cola larga por un pico de red: se descarta lo viejo, sin perder una patada.
      if (peer.queue.length > MAX_QUEUE) {
        const cut = peer.queue.splice(0, peer.queue.length - 3);
        peer.queue[0] = { ...peer.queue[0], input: peer.queue[0].input | (cut.some((i) => i.input & 16) ? 16 : 0) };
      }
      // Si la cola nunca se vacía durante un segundo, es retardo puro: recuperar de a un tick.
      peer.low = Math.min(peer.low, peer.queue.length);
      if (g.tick % 60 === 0) {
        if (peer.low > 2 && !(peer.queue[0].input & 16)) peer.queue.shift();
        peer.low = Infinity;
      }
      const next = peer.queue.shift();
      if (next) {
        p.input = next.input;
        peer.ack = next.seq;
      }
    }
    this.squad.update();
    const before = g.phase;
    g.step();
    this.pendingEvents.push(...g.events);
    if (g.phase !== before) this.onChange();
    if (g.tick % (g.running ? SNAPSHOT_EVERY : 12) === 0) {
      const buf = encodeState(g, this.pendingEvents);
      this.pendingEvents = [];
      for (const peer of this.peers.values()) {
        const copy = buf.slice(0);
        new DataView(copy).setUint32(ACK_OFFSET, peer.ack);
        peer.link.sendFast(copy);
      }
    }
  }

  close() {
    this.broadcast({ t: 'chau', motivo: 'El anfitrión cerró la sala.' });
    const links = [...this.peers.values()].map((p) => p.link);
    setTimeout(() => links.forEach((l) => l.close()), 200);
    this.peers.clear();
  }
}
