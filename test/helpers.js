import { Game } from '../src/core/game.js';
import { loadStadium } from '../src/core/stadium.js';
import { stadiumById } from '../src/core/stadiums.js';
import { PHASE } from '../src/core/constants.js';

export const newGame = (id = 'club', opts) => new Game(loadStadium(stadiumById(id).data), opts);

/** Partido con un jugador por lado ya en juego y la pelota donde se pida. */
export function playing(id = 'club', opts) {
  const g = newGame(id, opts);
  g.addPlayer({ id: 1, name: 'A', team: 1 });
  g.addPlayer({ id: 2, name: 'B', team: 2 });
  g.start();
  g.setPhase(PHASE.PLAYING);
  return g;
}
export const run = (g, n) => { for (let i = 0; i < n; i++) g.step(); };
export const place = (d, x, y, vx = 0, vy = 0) => Object.assign(d, { x, y, px: x, py: y, vx, vy });
