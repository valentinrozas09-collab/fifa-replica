import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDisc, collideDiscs, collideSegment, integrate } from '../src/core/physics.js';
import { makeSegment } from '../src/core/stadium.js';
import { IN, GROUP } from '../src/core/constants.js';
import { playing, run, place } from './helpers.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} ≉ ${b}`);
const disc = (o) => makeDisc({ radius: 10, bCoef: 0.5, invMass: 1, damping: 0.99, cGroup: GROUP.ball, cMask: GROUP.all, ...o });

test('velocidad terminal: 2,4 px/tick corriendo y 1,68 con la patada apretada', () => {
  const g = playing('faroles');
  const d = g.getPlayer(1).disc;
  const p = g.getPlayer(1);
  place(g.ball, 0, 200);
  place(d, -500, 0);
  p.input = IN.RIGHT;
  run(g, 200);
  near(d.vx, 2.4, 1e-3);
  place(d, -500, 0);
  p.input = IN.RIGHT | IN.KICK;
  run(g, 200);
  near(d.vx, 1.68, 1e-3);
});

test('correr: 3,6 px/tick, un 50 % más', () => {
  const g = playing('faroles');
  const p = g.getPlayer(1);
  place(g.ball, 0, 200);
  place(p.disc, -560, 0);
  p.input = IN.RIGHT | IN.SPRINT;
  run(g, 200);
  near(p.disc.vx, 3.6, 1e-2);
});

test('la diagonal no es más rápida que la recta', () => {
  const a = disc({}), b = disc({});
  for (let i = 0; i < 100; i++) { integrate(a, 1, 0, 0.1, 0.96); integrate(b, 1, 1, 0.1, 0.96); }
  near(Math.hypot(b.vx, b.vy), a.vx, 1e-9);
});

test('choque de discos: conserva impulso, separa y aplica restitución 0,25', () => {
  const a = disc({ x: 0, vx: 4, radius: 15, invMass: 0.5 });
  const b = disc({ x: 20 });
  const before = a.vx / a.invMass;
  assert.ok(collideDiscs(a, b));
  near(a.vx / a.invMass + b.vx / b.invMass, before);
  near(b.vx - a.vx, 0.25 * 4);
  near(b.x - a.x, 25);
  near(-(a.x - 0) / (b.x - 20), 0.5); // el de mayor masa se corre la mitad
});

test('las máscaras de colisión se exigen en los dos sentidos', () => {
  const a = disc({ cMask: GROUP.wall }), b = disc({ x: 5 });
  assert.equal(collideDiscs(a, b), false);
});

/** Mantiene la patada `ticks`, suelta y devuelve la velocidad con que sale la pelota. */
function shot(ticks, gap = 28.5) {
  const g = playing();
  const p = g.getPlayer(1);
  place(p.disc, 0, 0);
  place(g.ball, gap, 0); // 28,5: dentro del margen de 4 px, sin contacto
  p.input = IN.KICK;
  run(g, ticks);
  assert.equal(g.ball.vx, 0, 'mientras se mantiene no sale');
  p.input = 0;
  g.step();
  return { v: g.ball.vx / 0.99, g, p };
}

test('patada: un toque da 5, crece con el tiempo y llega a 11 al segundo', () => {
  near(shot(1).v, 5);
  const mid = shot(30).v;
  assert.ok(mid > 7 && mid < 9, `media carga: ${mid}`);
  near(shot(60).v, 11);
  near(shot(300).v, 11); // tope
  assert.equal(shot(60, 29.5).v, 0, 'fuera del margen no patea');
});

test('patada: un disparo por pulsación, con margen breve si la pelota está llegando', () => {
  const { g, p } = shot(10);
  assert.equal(p.charge, 0);
  place(g.ball, 28.5, 0);
  run(g, 5);
  assert.equal(g.ball.vx, 0);
  const late = shot(60, 40);
  run(late.g, 3);
  place(late.g.ball, 28.5, 0);
  late.g.step();
  near(late.g.ball.vx / 0.99, 11);
  const gone = shot(60, 40);
  run(gone.g, 10);
  place(gone.g.ball, 28.5, 0);
  gone.g.step();
  assert.equal(gone.g.ball.vx, 0, 'pasado el margen se pierde');
});

test('arco: rebota por dentro, por fuera, y no existe fuera de su sector', () => {
  const s = makeSegment({ x: 0, y: -100 }, { x: 0, y: 100 }, { curve: 180 });
  near(s.R, 100); near(s.ox, 0, 1e-9);
  const dentro = disc({ x: 95, vx: 2 });
  assert.ok(collideSegment(dentro, s));
  near(dentro.x, 90); assert.ok(dentro.vx < 0);
  const fuera = disc({ x: 105, vx: -2 });
  assert.ok(collideSegment(fuera, s));
  near(fuera.x, 110);
  assert.equal(collideSegment(disc({ x: -95 }), s), false);
});

test('sin túnel: ni a 200 px/tick se atraviesa una pared recta o curva', () => {
  const recta = makeSegment({ x: 100, y: -500 }, { x: 100, y: 500 }, {});
  const curva = makeSegment({ x: 0, y: -100 }, { x: 0, y: 100 }, { curve: 180 });
  for (const [s, max] of [[recta, 90], [curva, 90]]) {
    const d = disc({ vx: 200 });
    integrate(d, 0, 0, 0, 1);
    collideSegment(d, s);
    near(d.x, max);
  }
});
