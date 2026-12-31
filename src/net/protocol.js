import { IN_MASK } from '../core/constants.js';

// Mensajes binarios del canal rápido (sección 6.1, "Compresión binaria").
export const MSG = { INPUT: 1, STATE: 2, PING: 3, PONG: 4 };
export const MAX_REDUNDANT = 12;

/** Entrada: [tipo][seq u32 del último][cantidad][1 byte por tick, del más viejo al más nuevo]. */
export function encodeInputs(lastSeq, inputs) {
  const n = Math.min(inputs.length, MAX_REDUNDANT);
  const v = new DataView(new ArrayBuffer(6 + n));
  v.setUint8(0, MSG.INPUT);
  v.setUint32(1, lastSeq);
  v.setUint8(5, n);
  for (let i = 0; i < n; i++) v.setUint8(6 + i, inputs[inputs.length - n + i] & IN_MASK);
  return v.buffer;
}

export function decodeInputs(buf) {
  const v = new DataView(buf);
  if (v.byteLength < 6) return null;
  const last = v.getUint32(1);
  const n = v.getUint8(5);
  if (n > MAX_REDUNDANT || n > last || v.byteLength !== 6 + n) return null;
  return Array.from({ length: n }, (_, i) => ({ seq: last - n + 1 + i, input: v.getUint8(6 + i) & IN_MASK }));
}

export function encodePing(type, t) {
  const v = new DataView(new ArrayBuffer(9));
  v.setUint8(0, type);
  v.setFloat64(1, t);
  return v.buffer;
}

const HEADER = 29;
export const ACK_OFFSET = 5;
const clampI16 = (n) => Math.max(-32768, Math.min(32767, Math.round(n)));

/** Estado completo. 16 bytes por disco móvil, 21 por jugador y 6 por evento. */
export function encodeState(game, events = []) {
  const players = game.players.filter((p) => p.disc);
  const discs = [game.ball, ...game.moving];
  const evs = events.slice(-20);
  const v = new DataView(new ArrayBuffer(HEADER + discs.length * 16 + players.length * 21 + evs.length * 6));
  v.setUint8(0, MSG.STATE);
  v.setUint32(1, game.tick);
  v.setUint32(ACK_OFFSET, 0);
  v.setUint8(9, game.phase);
  v.setUint8(10, (game.paused ? 1 : 0) | (game.overtime ? 2 : 0) | (game.kickTeam << 2) | (game.winner << 4));
  v.setUint16(11, game.phaseTicks);
  v.setUint32(13, game.clock);
  v.setUint8(17, Math.min(255, game.score[1]));
  v.setUint8(18, Math.min(255, game.score[2]));
  v.setUint8(19, game.scoreLimit);
  v.setUint8(20, game.timeLimit);
  v.setUint8(21, game.lastGoal ? (game.lastGoal.own ? 128 : 0) | game.lastGoal.team : 0);
  v.setUint8(22, game.lastGoal?.by ?? 0);
  v.setUint8(23, discs.length);
  v.setUint8(24, players.length);
  v.setUint8(25, evs.length);
  let o = HEADER;
  const vec = (d) => {
    v.setFloat32(o, d.x); v.setFloat32(o + 4, d.y); v.setFloat32(o + 8, d.vx); v.setFloat32(o + 12, d.vy);
    o += 16;
  };
  discs.forEach(vec);
  for (const p of players) {
    v.setUint8(o, p.id);
    v.setUint8(o + 1, p.input);
    v.setUint8(o + 2, p.team | (p.prevKick ? 4 : 0));
    v.setUint8(o + 3, p.charge);
    v.setUint8(o + 4, p.shot);
    o += 5;
    vec(p.disc);
  }
  for (const e of evs) {
    v.setUint8(o, e.type); v.setUint8(o + 1, e.who);
    v.setInt16(o + 2, clampI16(e.x)); v.setInt16(o + 4, clampI16(e.y));
    o += 6;
  }
  return v.buffer;
}

export function decodeState(buf) {
  const v = new DataView(buf);
  const flags = v.getUint8(10);
  const lg = v.getUint8(21);
  const s = {
    tick: v.getUint32(1), ack: v.getUint32(ACK_OFFSET), phase: v.getUint8(9),
    paused: !!(flags & 1), overtime: !!(flags & 2), kickTeam: (flags >> 2) & 3, winner: (flags >> 4) & 3,
    phaseTicks: v.getUint16(11), clock: v.getUint32(13), score: [0, v.getUint8(17), v.getUint8(18)],
    scoreLimit: v.getUint8(19), timeLimit: v.getUint8(20),
    goal: lg ? { team: lg & 3, own: !!(lg & 128), by: v.getUint8(22) } : null,
    discs: [], players: [], events: [],
  };
  let o = HEADER;
  const vec = () => {
    const d = { x: v.getFloat32(o), y: v.getFloat32(o + 4), vx: v.getFloat32(o + 8), vy: v.getFloat32(o + 12) };
    o += 16;
    return d;
  };
  for (let i = v.getUint8(23); i > 0; i--) s.discs.push(vec());
  for (let i = v.getUint8(24); i > 0; i--) {
    const id = v.getUint8(o), input = v.getUint8(o + 1), f = v.getUint8(o + 2);
    const charge = v.getUint8(o + 3), shot = v.getUint8(o + 4);
    o += 5;
    s.players.push({ id, input, team: f & 3, prevKick: !!(f & 4), charge, shot, ...vec() });
  }
  for (let i = v.getUint8(25); i > 0; i--) {
    s.events.push({ type: v.getUint8(o), who: v.getUint8(o + 1), x: v.getInt16(o + 2), y: v.getInt16(o + 4) });
    o += 6;
  }
  return s;
}
