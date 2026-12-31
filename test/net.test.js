import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { HostRoom } from '../src/net/host.js';
import { ClientRoom } from '../src/net/client.js';
import { encodeInputs, decodeInputs, encodeState, decodeState } from '../src/net/protocol.js';
import { stadiumById } from '../src/core/stadiums.js';
import { makeRng } from '../src/ai/bots.js';
import { IN, PHASE, TICK_MS } from '../src/core/constants.js';
import { createServer, turnServer } from '../server/index.js';
import { playing } from './helpers.js';

/** Par de enlaces en memoria con reloj virtual, latencia, variación y pérdida. */
function world({ lat = 0, jitter = 0, loss = 0 }) {
  const rng = makeRng(4);
  const w = { t: 0, q: [], bytes: 0 };
  const side = () => ({ onFast() {}, onCtl() {}, onClose() {}, close() {} });
  w.pair = () => {
    const a = side(), b = side();
    const wire = (from, to) => {
      from.sendFast = (buf) => {
        w.bytes += buf.byteLength;
        if (rng() >= loss) w.q.push({ at: w.t + lat + rng() * jitter, f: () => to.onFast(buf) });
      };
      from.sendCtl = (m) => w.q.push({ at: w.t + lat, f: () => to.onCtl(JSON.parse(JSON.stringify(m))) });
    };
    wire(a, b); wire(b, a);
    return [a, b];
  };
  w.advance = () => {
    w.t += TICK_MS;
    const due = w.q.filter((m) => m.at <= w.t).sort((x, y) => x.at - y.at);
    w.q = w.q.filter((m) => m.at > w.t);
    due.forEach((m) => m.f());
  };
  return w;
}

function online(net) {
  const w = world(net);
  const host = new HostRoom({ stadium: stadiumById('club').data, hostName: 'Ana' });
  const [a, b] = w.pair();
  host.addLink(a);
  const client = new ClientRoom({ link: b, name: 'Beto', now: () => w.t });
  const step = (n, hi = 0, ci = 0) => {
    for (let i = 0; i < n; i++) {
      w.advance();
      client.tick(typeof ci === 'function' ? ci(i) : ci);
      host.tick(hi);
      host.game.events.length = 0;
    }
  };
  step(40);
  client.setTeam(2);
  step(40);
  host.start();
  return { w, host, client, step };
}

test('codificación de entradas: un byte por tick, ida y vuelta', () => {
  const buf = encodeInputs(7, [1, 2, 63]);
  assert.equal(buf.byteLength, 9);
  assert.deepEqual(decodeInputs(buf), [{ seq: 5, input: 1 }, { seq: 6, input: 2 }, { seq: 7, input: 63 }]);
  assert.equal(decodeInputs(new ArrayBuffer(3)), null);
  const liar = encodeInputs(7, [1, 2]); new DataView(liar).setUint8(5, 9);
  assert.equal(decodeInputs(liar), null);
});

test('codificación del estado: ida y vuelta, y mucho más chico que JSON', () => {
  const g = playing();
  g.ball.vx = 1.25; g.score = [0, 2, 1]; g.overtime = true; g.players[0].charge = 42; g.players[0].shot = 3;
  const buf = encodeState(g, [{ type: 1, who: 2, x: -30.4, y: 12 }]);
  const s = decodeState(buf);
  assert.equal(s.discs[0].vx, 1.25);
  assert.deepEqual(s.score, [0, 2, 1]);
  assert.ok(s.overtime && s.players[0].charge === 42 && s.players[0].shot === 3 && s.phase === PHASE.PLAYING);
  assert.deepEqual(s.events, [{ type: 1, who: 2, x: -30, y: 12 }]);
  assert.ok(buf.byteLength < JSON.stringify(s).length / 4);
});

test('predicción: la tecla propia responde en el mismo tick aun con 120 ms de ping', () => {
  const { host, client, step } = online({ lat: 60 });
  step(80);
  assert.equal(client.game.phase, PHASE.KICKOFF_ACTIVE);
  const x0 = client.me.disc.x;
  step(1, 0, IN.RIGHT);
  assert.ok(client.me.disc.x > x0, 'el cliente ya se movió');
  assert.equal(host.game.getPlayer(client.id).disc.vx, 0, 'al anfitrión todavía no le llegó');
});

test('reconciliación: sin pérdida no hay correcciones y ambos terminan iguales', () => {
  const { host, client, step } = online({ lat: 50 });
  step(80);
  client.corrections = 0;
  const keys = [IN.RIGHT | IN.SPRINT, IN.DOWN, IN.LEFT | IN.UP, IN.UP | IN.KICK, 0];
  step(300, 0, (i) => keys[Math.floor(i / 23) % 5]);
  assert.equal(client.corrections, 0);
  step(400); // hasta que el disco quede quieto: el cliente va unos ticks adelantado
  const h = host.game.getPlayer(client.id).disc, c = client.me.disc;
  assert.ok(Math.hypot(h.x - c.x, h.y - c.y) < 0.01);
});

test('red mala (120 ms, ±40 ms, 10 % de pérdida): el estado converge', () => {
  const { host, client, step, w } = online({ lat: 60, jitter: 40, loss: 0.1 });
  step(80);
  w.bytes = 0;
  const keys = [IN.LEFT, IN.DOWN, IN.LEFT | IN.UP, IN.KICK, IN.RIGHT];
  step(600, IN.RIGHT, (i) => keys[Math.floor(i / 17) % 5]);
  assert.ok(w.bytes / 10 < 12000, `${w.bytes / 10} bytes/s`);
  step(240);
  const h = host.game.getPlayer(client.id).disc, c = client.me.disc;
  assert.ok(Math.hypot(h.x - c.x, h.y - c.y) < 1);
  assert.deepEqual(client.game.score, host.game.score);
  const v = client.view();
  assert.ok(Math.hypot(v.ball.x - host.game.ball.x, v.ball.y - host.game.ball.y) < 5);
});

test('un cliente tramposo no puede acelerar mandando entradas de más', () => {
  const { host, client, step } = online({});
  step(80);
  const d = host.game.getPlayer(client.id).disc;
  let max = 0;
  for (let i = 0; i < 200; i++) {
    const x = d.x;
    for (let k = 0; k < 5; k++) client.tick(IN.RIGHT);
    step(1, 0, IN.RIGHT);
    max = Math.max(max, Math.abs(d.x - x));
  }
  assert.ok(max <= 2.41, `avanzó ${max}`);
});

test('salir de la sala limpia el plantel', () => {
  const { host, client } = online({});
  const [peer] = host.peers.values();
  peer.link.onClose();
  assert.equal(host.game.getPlayer(client.id), undefined);
  assert.equal(host.peers.size, 0);
});

test('servidor: sala, listado, señalización y archivos permitidos', async (t) => {
  const srv = createServer({ ice: [] });
  await new Promise((r) => srv.listen(0, r));
  t.after(() => srv.stop());
  const base = `localhost:${srv.address().port}`;
  const open = async () => {
    const ws = new WebSocket(`ws://${base}`);
    const box = [], wait = [];
    ws.on('message', (d) => { const m = JSON.parse(d); const i = wait.findIndex((x) => x.t === m.t); i < 0 ? box.push(m) : wait.splice(i, 1)[0].ok(m); });
    ws.next = (type) => { const i = box.findIndex((m) => m.t === type); return i >= 0 ? Promise.resolve(box.splice(i, 1)[0]) : new Promise((ok) => wait.push({ t: type, ok })); };
    ws.tx = (m) => ws.send(JSON.stringify(m));
    await ws.next('config');
    return ws;
  };
  const h = await open(), g = await open();
  h.tx({ t: 'crear', nombre: 'Potrero', cancha: 'Club', jugadores: 1, max: 4 });
  const { sala } = await h.next('creada');
  assert.match(sala, /^[A-Z2-9]{6}$/);
  g.tx({ t: 'listar' });
  assert.equal((await g.next('salas')).salas[0].nombre, 'Potrero');
  g.tx({ t: 'entrar', sala });
  const { id } = await h.next('entra');
  h.tx({ t: 'senal', para: id, dato: { x: 1 } });
  assert.deepEqual((await g.next('senal')).dato, { x: 1 });
  g.tx({ t: 'senal', dato: { y: 2 } });
  assert.deepEqual(await h.next('senal'), { t: 'senal', de: id, dato: { y: 2 } });
  g.tx({ t: 'constructor' }); g.send('basura');
  const bad = await open();
  bad.tx({ t: 'entrar', sala: 'NOPE99' });
  assert.match((await bad.next('error')).motivo, /no existe/);
  h.close();
  await new Promise((r) => setTimeout(r, 50));
  g.tx({ t: 'listar' });
  assert.deepEqual((await g.next('salas')).salas, []);

  assert.equal((await fetch(`http://${base}/src/core/game.js`)).status, 200);
  for (const p of ['/package.json', '/server/index.js', '/src/..%2f..%2fpackage.json', '/.git/config']) {
    assert.equal((await fetch(`http://${base}${p}`)).status, 404, p);
  }
});

/** Cliente mínimo de señalización para probar el servidor. */
async function signal(srv, opts) {
  const ws = new WebSocket(`ws://localhost:${srv.address().port}`, opts);
  const box = [];
  let wake = () => {};
  ws.on('message', (d) => { box.push(JSON.parse(d)); wake(); });
  ws.next = async (t) => {
    for (;;) {
      const i = box.findIndex((m) => m.t === t);
      if (i >= 0) return box.splice(i, 1)[0];
      await new Promise((r) => { wake = r; });
    }
  };
  ws.tx = (m) => ws.send(JSON.stringify(m));
  await new Promise((ok, bad) => { ws.on('open', ok); ws.on('error', bad); });
  return ws;
}
const serve = async (t, opts) => {
  const srv = createServer({ ice: [], ...opts });
  await new Promise((r) => srv.listen(0, r));
  t.after(() => srv.stop());
  return srv;
};

test('servidor: el anfitrión recupera su código con la clave; otro no puede quedárselo', async (t) => {
  const srv = await serve(t);
  const clave = 'c'.repeat(32);
  const a = await signal(srv);
  a.tx({ t: 'crear', nombre: 'Uno', clave });
  const { sala } = await a.next('creada');
  const thief = await signal(srv);
  thief.tx({ t: 'crear', nombre: 'Falsa', sala, clave: 'x'.repeat(32) });
  assert.match((await thief.next('error')).motivo, /en uso/);
  const b = await signal(srv); // la conexión vieja sigue colgada
  b.tx({ t: 'crear', nombre: 'Uno', sala, clave });
  assert.equal((await b.next('creada')).sala, sala);
  a.close();
  await new Promise((r) => setTimeout(r, 50));
  const g = await signal(srv);
  g.tx({ t: 'entrar', sala });
  await b.next('entra'); // cerrar la vieja no borró la nueva
  const again = await serve(t); // reinicio: memoria vacía, mismo código
  const c = await signal(again);
  c.tx({ t: 'crear', nombre: 'Uno', sala, clave });
  assert.equal((await c.next('creada')).sala, sala);
});

test('servidor: rechaza otros sitios y cuenta conexiones por IP real detrás de un proxy', async (t) => {
  const srv = await serve(t, { trustProxy: true });
  await assert.rejects(signal(srv, { origin: 'https://otro.example' }));
  await signal(srv, { origin: `http://localhost:${srv.address().port}` });
  const from = (ip) => signal(srv, { headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } });
  await Promise.all(Array.from({ length: 40 }, () => from('203.0.113.1')));
  const extra = await from('203.0.113.1');
  assert.equal(await new Promise((r) => extra.on('close', r)), 1013);
  await (await from('203.0.113.2')).next('config'); // otra persona entra sin problema
});

test('credencial TURN: vence en un día y se firma con el secreto', () => {
  const c = turnServer(['turn:x'], 'secreto', 1_000_000_000);
  assert.equal(c.username, '1086400:tejo');
  assert.match(c.credential, /^[A-Za-z0-9+/]{27}=$/);
  assert.notEqual(c.credential, turnServer(['turn:x'], 'otro', 1_000_000_000).credential);
});
