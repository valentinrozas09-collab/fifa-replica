// Una "sesión" es lo que se está jugando. Todas exponen lo mismo a la interfaz:
// tick(entradas), view(alfa), takeEvents(), game, meId.
import { Game } from '../core/game.js';
import { loadStadium } from '../core/stadium.js';
import { PHASE, RED, BLUE, CHARGE_TICKS, rival } from '../core/constants.js';
import { BotSquad } from '../ai/bots.js';

/** Interpola entre el tick anterior y el actual para pantallas de más de 60 Hz. */
export function gameView(game, alpha) {
  const k = game.paused || game.phase === PHASE.WAITING_PLAYERS || game.phase === PHASE.KICKOFF_RESET ? 1 : alpha;
  const at = (d) => ({ x: d.px + (d.x - d.px) * k, y: d.py + (d.y - d.py) * k });
  return {
    ball: at(game.ball),
    discs: game.moving.map(at),
    players: game.players.filter((p) => p.disc).map((p) => ({ ...at(p.disc), id: p.id, team: p.team, charge: p.charge / CHARGE_TICKS, name: p.name, number: p.number })),
  };
}

export class LocalSession {
  constructor({ stadium, perSide, level, scoreLimit, timeLimit, team = RED, humans = 1, attract = false }) {
    this.kind = 'local';
    this.attract = attract;
    this.game = new Game(loadStadium(stadium), { scoreLimit, timeLimit });
    this.squad = new BotSquad(this.game, (Math.random() * 2 ** 32) >>> 0);
    let id = 1;
    const count = { [RED]: 0, [BLUE]: 0 };
    const add = (t, name, bot) => {
      count[t]++;
      const p = this.game.addPlayer({ id: id++, name, team: t, bot, number: count[t] });
      if (bot) p.level = level;
      return p.id;
    };
    if (humans > 0) this.meId = add(humans === 2 ? RED : team, humans === 2 ? 'Jugador 1' : 'Vos', false);
    if (humans === 2) this.meId2 = add(BLUE, 'Jugador 2', false);
    const names = ['Pocho', 'Tita', 'Rulo', 'Nené', 'Chelo', 'Beba', 'Tano', 'Lala', 'Cacho', 'Pipa'];
    for (const t of [team, rival(team)]) while (count[t] < perSide) add(t, names[(id * 3) % names.length], true);
    this.game.start();
  }
  tick([a, b]) {
    const g = this.game;
    if (this.meId) g.getPlayer(this.meId).input = a;
    if (this.meId2) g.getPlayer(this.meId2).input = b;
    this.squad.update();
    g.step();
    if (this.attract && !g.running) g.start();
  }
  view(alpha) { return gameView(this.game, alpha); }
  takeEvents() { return this.game.events.splice(0); }
  close() {}
}

export class HostSession {
  constructor(room, sig) { this.kind = 'host'; this.room = room; this.sig = sig; this.meId = room.me.id; }
  get game() { return this.room.game; }
  tick([a]) { this.room.tick(a); }
  view(alpha) { return gameView(this.game, alpha); }
  takeEvents() { return this.game.events.splice(0); }
  close() { this.room.close(); setTimeout(() => this.sig.close(), 300); }
}

export class ClientSession {
  constructor(room, sig) { this.kind = 'client'; this.room = room; this.sig = sig; }
  get game() { return this.room.game; }
  get meId() { return this.room.id; }
  tick([a]) { this.room.tick(a); }
  view(alpha) { return this.room.view(alpha); }
  takeEvents() { return this.room.events.splice(0); }
  close() { this.room.close(); this.sig.close(); }
}
