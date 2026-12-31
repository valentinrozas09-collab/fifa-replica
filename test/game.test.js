import test from 'node:test';
import assert from 'node:assert/strict';
import { PHASE, IN, RED, BLUE, EV, GOAL_TICKS, OVER_TICKS, RESET_TICKS, KICKOFF_TIMEOUT } from '../src/core/constants.js';
import { STADIUMS } from '../src/core/stadiums.js';
import { loadStadium, scaleStadium, StadiumError } from '../src/core/stadium.js';
import { BotSquad, predictBall } from '../src/ai/bots.js';
import { segmentsCross } from '../src/core/physics.js';
import { newGame, playing, run, place, ballWalls } from './helpers.js';

const shoot = (g, dir = 1) => {
  for (const p of g.players) place(p.disc, 0, 150);
  place(g.ball, dir * (g.stadium.field.w - 3), 0, dir * 12, 0);
};

test('recorrido completo de estados: saque, juego, gol, saque, fin, espera', () => {
  const g = newGame('club', { scoreLimit: 2, timeLimit: 0 });
  g.addPlayer({ id: 1, name: 'A', team: RED });
  g.addPlayer({ id: 2, name: 'B', team: BLUE });
  assert.equal(g.phase, PHASE.WAITING_PLAYERS);
  g.start();
  assert.equal(g.phase, PHASE.KICKOFF_RESET);
  run(g, RESET_TICKS);
  assert.equal(g.phase, PHASE.KICKOFF_ACTIVE);
  run(g, 60);
  assert.equal(g.clock, 0, 'el reloj no corre antes de tocar la pelota');
  place(g.getPlayer(1).disc, -24, 0); // contacto
  g.step();
  assert.equal(g.phase, PHASE.PLAYING);
  shoot(g); g.step();
  assert.deepEqual([g.phase, g.score[RED], g.kickTeam], [PHASE.GOAL_SCORED, 1, BLUE]);
  const c = g.clock;
  run(g, GOAL_TICKS);
  assert.equal(g.clock, c);
  assert.equal(g.phase, PHASE.KICKOFF_RESET);
  g.setPhase(PHASE.PLAYING);
  shoot(g); g.step();
  run(g, GOAL_TICKS);
  assert.deepEqual([g.phase, g.winner], [PHASE.GAME_OVER, RED]);
  run(g, OVER_TICKS);
  assert.equal(g.phase, PHASE.WAITING_PLAYERS);
});

test('el gol se cuenta aunque la pelota cruce a 80 px por tick', () => {
  const g = playing();
  place(g.ball, g.stadium.field.w - 40, 0, 80, 0);
  g.step();
  assert.equal(g.score[RED], 1);
});

test('barreras de saque: el rival no pasa; quien saca entra al círculo pero no invade', () => {
  const g = newGame();
  g.addPlayer({ id: 1, name: 'A', team: RED });
  g.addPlayer({ id: 2, name: 'B', team: BLUE });
  g.start();
  run(g, RESET_TICKS);
  g.getPlayer(2).input = IN.LEFT;
  run(g, 200);
  assert.ok(g.getPlayer(2).disc.x >= 72 + 15 - 1, 'el rival queda fuera del círculo');
  g.getPlayer(2).input = 0;
  const a = g.getPlayer(1);
  place(a.disc, -150, 120);
  a.input = IN.RIGHT;
  run(g, 120);
  assert.ok(a.disc.x <= -14, 'por fuera del círculo no cruza la mitad');
  place(a.disc, -60, 40);
  run(g, 60);
  assert.ok(a.disc.x > -30, 'dentro del círculo sí avanza');
  assert.equal(g.phase, PHASE.KICKOFF_ACTIVE);
  run(g, KICKOFF_TIMEOUT);
  assert.equal(g.phase, PHASE.PLAYING, 'la barrera se levanta sola');
});

test('empate al terminar el tiempo: gol de oro', () => {
  const g = playing('club', { timeLimit: 1, scoreLimit: 0 });
  place(g.ball, 0, 0);
  run(g, 3600);
  assert.equal(g.overtime, true);
  assert.equal(g.phase, PHASE.PLAYING);
  shoot(g, -1); g.step();
  run(g, GOAL_TICKS);
  assert.deepEqual([g.phase, g.winner], [PHASE.GAME_OVER, BLUE]);
});

test('gol en contra y desvío del defensor se atribuyen distinto', () => {
  const g = playing();
  g.lastTouch = 2; shoot(g); g.step();
  assert.deepEqual([g.lastGoal.own, g.lastGoal.by], [true, 2]);
  const h = playing();
  h.lastTouch = 2; h.lastKick = { id: 1, clock: 0 }; shoot(h); h.step();
  assert.deepEqual([h.lastGoal.own, h.lastGoal.by], [false, 1]);
});

test('determinismo: mismas entradas, mismo estado bit a bit', () => {
  const play = () => {
    const g = newGame('faroles', { scoreLimit: 0, timeLimit: 0 });
    for (let i = 1; i <= 6; i++) g.addPlayer({ id: i, name: 'x', team: (i % 2) + 1, bot: true }).level = 'dificil';
    const s = new BotSquad(g, 99);
    g.start();
    for (let i = 0; i < 6000; i++) { s.update(); g.step(); g.events.length = 0; }
    return JSON.stringify([g.ball, g.score, g.players.map((p) => p.disc)]);
  };
  assert.equal(play(), play());
});

test('predicción de la pelota = simulación paso a paso', () => {
  const g = playing('faroles');
  for (const p of g.players) place(p.disc, -500, 200);
  place(g.ball, -100, 0, 4, 1);
  const p = predictBall(g.ball, 30, 0.99, g.stadium.field);
  run(g, 30);
  assert.ok(Math.hypot(p.x - g.ball.x, p.y - g.ball.y) < 1e-6);
});

test('agrandar la cancha multiplica las distancias y conserva los tejos', () => {
  for (const s of STADIUMS) {
    const a = loadStadium(s.data), b = loadStadium(scaleStadium(s.data, 2));
    assert.equal(b.width, a.width * 2);
    assert.equal(b.field.w, a.field.w * 2);
    assert.ok(Math.abs(b.field.h - a.field.h * 2) < 0.1);
    assert.equal(b.field.goal[1].half, a.field.goal[1].half * 2);
    assert.equal(b.playerPhysics.radius, a.playerPhysics.radius);
    assert.equal(b.discs[0].radius, a.discs[0].radius);
  }
});

test('en todas las canchas y tamaños la pelota nunca atraviesa una pared y hay juego', () => {
  for (const [s, k] of STADIUMS.flatMap((q) => [[q, 1], [q, 2]])) {
    const g = newGame(s.id, { scoreLimit: 0, timeLimit: 0 });
    g.setStadium(loadStadium(scaleStadium(s.data, k)));
    for (let i = 1; i <= 6; i++) g.addPlayer({ id: i, name: 'x', team: (i % 2) + 1, bot: true }).level = 'leyenda';
    const b = new BotSquad(g, 5);
    const walls = ballWalls(g);
    g.start();
    let kicks = 0;
    for (let i = 0; i < 7200; i++) {
      const { x, y } = g.ball;
      b.update(); g.step();
      kicks += g.events.filter((e) => e.type === EV.KICK).length;
      g.events.length = 0;
      if (g.phase === PHASE.KICKOFF_RESET) continue; // vuelve al centro
      const w = walls.find((q) => segmentsCross(x, y, g.ball.x, g.ball.y, ...q));
      assert.ok(!w, `${s.id} x${k}: tick ${i}, de ${x},${y} a ${g.ball.x},${g.ball.y} cruza ${w}`);
    }
    assert.ok(kicks > 15, `${s.id} x${k}: solo ${kicks} patadas`);
  }
});

test('cargador: rechaza archivos inválidos con un mensaje claro', () => {
  const ok = STADIUMS[0].data;
  assert.ok(loadStadium(JSON.stringify(ok)).segments.length > 10);
  const bad = [
    ['{', /JSON válido/], ['[]', /objeto/], [{ ...ok, width: 'x' }, /width/], [{ ...ok, goals: [] }, /arco/],
    [{ ...ok, segments: [{ v0: 0, v1: 999 }] }, /vértice inexistente/],
    [{ ...ok, planes: [{ normal: [0, 0], dist: 1 }] }, /nula/],
    [{ ...ok, discs: [{ pos: [0, 0], cMask: ['toString'] }] }, /desconocido/],
    [{ ...ok, ballPhysics: { damping: 2 } }, /amortiguación/],
  ];
  for (const [src, re] of bad) assert.throws(() => loadStadium(src), (e) => e instanceof StadiumError && re.test(e.message));
});
