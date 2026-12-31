import { Game } from '../src/core/game.js';
import { loadStadium } from '../src/core/stadium.js';
import { stadiumById } from '../src/core/stadiums.js';
import { PHASE, GROUP } from '../src/core/constants.js';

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

/** Paredes que frenan a la pelota, con los arcos partidos en tramos de ~2 grados. */
export function ballWalls(g) {
  return g.segments.filter((s) => s.cMask & GROUP.ball && s.baseGroup & GROUP.wall).flatMap((s) => {
    if (!s.R) return [[s.x0, s.y0, s.x1, s.y1]];
    const n = Math.ceil(Math.abs(s.curve) / 2);
    const a0 = Math.atan2(s.a0y, s.a0x);
    const at = (i) => { const a = a0 + (s.curve * Math.PI * i) / 180 / n; return [s.ox + s.R * Math.cos(a), s.oy + s.R * Math.sin(a)]; };
    return Array.from({ length: n }, (_, i) => [...at(i), ...at(i + 1)]);
  });
}
