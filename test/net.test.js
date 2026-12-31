import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { HostRoom } from '../src/net/host.js';
import { ClientRoom } from '../src/net/client.js';
import { encodeInputs, decodeInputs, encodeState, decodeState } from '../src/net/protocol.js';
import { pack, unpack } from '../src/net/local.js';
import { stadiumById } from '../src/core/stadiums.js';
import { makeRng } from '../src/ai/bots.js';
import { IN, PHASE, TICK_MS, EV } from '../src/core/constants.js';
import { createServer } from '../server/index.js';
import { playing, place } from './helpers.js';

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
  const client = new ClientRoom({ link: b, name: 'Beto', pase: 'p'.repeat(32), now: () => w.t });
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

test('demora de 350 ms: la patada del visitante avanza sin volver atrás y suena una sola vez', () => {
  const { host, client, step } = online({ lat: 175 });
  step(100);
  host.game.setPhase(PHASE.PLAYING);
  place(host.game.getPlayer(1).disc, -300, 150);
  place(host.game.getPlayer(client.id).disc, 0, 0);
  place(host.game.ball, 28, 0);
  step(60);
  client.events.length = 0;
  let last = client.view().ball.x;
  const kicks = [];
  for (let i = 0; i < 90; i++) {
    step(1, 0, i < 3 ? IN.KICK : 0);
    const { x } = client.view().ball;
    assert.ok(x >= last - 0.01, `tick ${i}: la pelota retrocedió de ${last} a ${x}`);
    last = x;
    kicks.push(...client.events.splice(0).filter((e) => e.type === EV.KICK).map(() => i));
  }
  assert.ok(last > 150);
  assert.equal(kicks.length, 1);
  assert.ok(kicks[0] < 6, 'suena al patear, no cuando lo confirma el anfitrión');
});

test('sin noticias del anfitrión, la réplica se detiene en vez de inventar', () => {
  const { client, step, w } = online({ lat: 20 });
  step(100);
  client.game.ball.vx = 3;
  for (let i = 0; i < 60; i++) { w.t += TICK_MS; client.tick(IN.RIGHT); }
  const a = client.view().ball.x;
  for (let i = 0; i < 60; i++) { w.t += TICK_MS; client.tick(IN.RIGHT); }
  assert.ok(Math.abs(client.view().ball.x - a) < 0.5);
});

test('atajo local: solo salen y entran direcciones ocultas', () => {
  const id = '985a979e-a4a0-4791-95c3-e8c4000272aa.local';
  const cand = (host, typ = 'host', rest = '') => `a=candidate:1 1 udp 2113937151 ${host} 5000 typ ${typ}${rest}`;
  const huella = Array(32).fill('AB').join(':');
  const sdp = ['v=0', 'c=IN IP4 203.0.113.7', 'a=ice-ufrag:abcd', `a=ice-pwd:${'p'.repeat(24)}`, `a=fingerprint:sha-256 ${huella}`,
    cand('192.168.0.5'), cand('203.0.113.7', 'srflx', ' raddr 192.168.0.5 rport 5000'), cand('2001:db8::1'), cand(id, 'srflx'), cand(id)].join('\r\n');
  const m = pack(sdp);
  assert.deepEqual(m.dirs, [[id, 5000]]);
  assert.doesNotMatch(JSON.stringify(m), /\d+\.\d+\.\d+\.\d+|2001/);
  const back = unpack(m, 'passive');
  assert.deepEqual(back.match(/a=candidate.*/g), [`a=candidate:1 1 udp 2113937151 ${id} 5000 typ host`]);
  for (const bad of [
    null, {}, { ...m, dirs: [] }, { ...m, dirs: [['203.0.113.7', 5000]] }, { ...m, dirs: [['espia.example', 5000]] },
    { ...m, dirs: [[id, 0]] }, { ...m, dirs: [[`${id}\r\n${cand('203.0.113.7')}`, 5000]] }, { ...m, ufrag: 'abcd\r\n' + cand('203.0.113.7') }, { ...m, huella: 'x' },
  ]) assert.equal(unpack(bad, 'passive'), null);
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

test('corte: el lugar se guarda, vuelve quien tiene el pase y se libera si no vuelve', () => {
  const { host, client, w, step } = online({});
  step(80);
  const id = client.id;
  const x = client.me.disc.x;
  const cut = () => [...host.peers.values()][0].link.onClose();
  cut();
  step(100);
  assert.ok(host.game.getPlayer(id), 'el lugar sigue reservado');
  assert.ok(!host.game.getPlayer(id).pase, 'el pase no queda a la vista');

  const [a, b] = w.pair();
  host.addLink(a);
  const other = new ClientRoom({ link: b, name: 'Beto', pase: 'z'.repeat(32), now: () => w.t });
  step(5);
  assert.notEqual(other.id, id, 'otra persona no puede ocuparlo');

  const [c, d] = w.pair();
  host.addLink(c);
  const back = new ClientRoom({ link: d, name: 'Beto', pase: 'p'.repeat(32), now: () => w.t });
  for (let i = 0; i < 20; i++) { back.tick(IN.RIGHT); step(1); }
  assert.equal(back.id, id);
  assert.ok(host.game.getPlayer(id).disc.x > x, 'vuelve a jugar');

  host.peers.get(id).link.onClose();
  step(1600);
  assert.equal(host.game.getPlayer(id), undefined);
});

test('salir a propósito libera el lugar enseguida', () => {
  const { host, client, step } = online({});
  client.close();
  step(3);
  assert.equal(host.game.getPlayer(client.id), undefined);
});

/** Cliente mínimo para probar el servidor. Guarda todo lo que recibe. */
async function signal(srv, opts) {
  const ws = new WebSocket(`ws://localhost:${srv.address().port}`, opts);
  const box = [];
  let wake = () => {};
  ws.seen = [];
  ws.on('message', (d, bin) => { ws.seen.push(d.toString('latin1')); box.push(bin ? { t: 'bin', d } : JSON.parse(d)); wake(); });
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
  const srv = createServer(opts);
  await new Promise((r) => srv.listen(0, r));
  t.after(() => srv.stop());
  return srv;
};
const clave = 'c'.repeat(32);
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

test('servidor: retransmite control y datos sin revelar ninguna IP', async (t) => {
  const srv = await serve(t, { trustProxy: true });
  const as = (ip) => signal(srv, { headers: { 'x-forwarded-for': ip } });
  const h = await as('203.0.113.7'), g = await as('198.51.100.9'), o = await as('192.0.2.5');
  h.tx({ t: 'crear', nombre: 'Potrero', cancha: 'Club', jugadores: 1, max: 4, clave });
  const { sala, invitados } = await h.next('creada');
  assert.match(sala, /^[A-Z2-9]{6}$/);
  assert.deepEqual(invitados, []);
  g.tx({ t: 'listar' });
  const [r] = (await g.next('salas')).salas;
  assert.deepEqual(Object.keys(r).sort(), ['cancha', 'id', 'jugadores', 'max', 'nombre'], 'la lista no lleva claves ni conexiones');
  g.tx({ t: 'entrar', sala });
  const { id } = await h.next('entra');
  await g.next('dentro');
  g.tx({ t: 'ctl', dato: { t: 'hola' } });
  assert.deepEqual(await h.next('ctl'), { t: 'ctl', de: id, dato: { t: 'hola' } });
  h.tx({ t: 'ctl', para: id, dato: { x: 1 } });
  assert.deepEqual((await g.next('ctl')).dato, { x: 1 });
  g.send(Buffer.from([1, 2, 3]));
  const up = (await h.next('bin')).d;
  assert.deepEqual([up.readUInt32BE(0), ...up.subarray(4)], [id, 1, 2, 3]);
  h.send(Buffer.concat([up.subarray(0, 4), Buffer.from([9, 8])]));
  assert.deepEqual([...(await g.next('bin')).d], [9, 8]);

  // Un tercero no puede hablar en una sala ajena, ni un invitado hacer de anfitrión.
  o.tx({ t: 'ctl', para: id, dato: { x: 2 } }); o.send(up); g.tx({ t: 'echar', id }); g.tx({ t: 'cerrar' });
  g.tx({ t: 'constructor' }); g.send('basura'); g.tx({ t: 'ctl', dato: { x: 'a'.repeat(5000) } });
  await pausa(60);
  g.tx({ t: 'ctl', dato: { sigo: 1 } });
  assert.deepEqual((await h.next('ctl')).dato, { sigo: 1 });

  g.close();
  assert.equal((await h.next('sale')).id, id);
  const all = [...h.seen, ...g.seen, ...o.seen].join('\n');
  assert.doesNotMatch(all, /203\.0\.113|198\.51\.100|192\.0\.2|127\.0\.0\.1|::1/);
});

test('servidor: archivos permitidos y nada más', async (t) => {
  const srv = await serve(t);
  const base = `http://localhost:${srv.address().port}`;
  assert.equal((await fetch(`${base}/src/core/game.js`)).status, 200);
  for (const p of ['/package.json', '/server/index.js', '/src/..%2f..%2fpackage.json', '/.git/config']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});

test('servidor: la sala espera al anfitrión, que la recupera solo con su clave', async (t) => {
  const srv = await serve(t);
  const a = await signal(srv), g = await signal(srv);
  a.tx({ t: 'crear', nombre: 'Uno', clave });
  const { sala } = await a.next('creada');
  g.tx({ t: 'entrar', sala });
  const { id } = await a.next('entra');
  const thief = await signal(srv);
  thief.tx({ t: 'crear', nombre: 'Falsa', sala, clave: 'x'.repeat(32) });
  assert.match((await thief.next('error')).motivo, /en uso/);
  a.close();
  await pausa(50);
  thief.tx({ t: 'entrar', sala });
  assert.match((await thief.next('error')).motivo, /reconectando/);
  const b = await signal(srv);
  b.tx({ t: 'crear', nombre: 'Uno', sala, clave });
  assert.deepEqual(await b.next('creada'), { t: 'creada', sala, invitados: [id] });
  g.tx({ t: 'ctl', dato: { x: 1 } });
  assert.equal((await b.next('ctl')).de, id);
  b.tx({ t: 'cerrar' });
  await g.next('cerrada');
  const again = await serve(t); // reinicio: memoria vacía, mismo código
  const c = await signal(again);
  c.tx({ t: 'crear', nombre: 'Uno', sala, clave });
  assert.equal((await c.next('creada')).sala, sala);
});

test('servidor: si el anfitrión no vuelve, la sala se cierra', async (t) => {
  const srv = await serve(t, { graceMs: 100 });
  const a = await signal(srv), g = await signal(srv);
  a.tx({ t: 'crear', nombre: 'Uno', clave });
  g.tx({ t: 'entrar', sala: (await a.next('creada')).sala });
  await g.next('dentro');
  a.close();
  await g.next('cerrada');
});

test('servidor: rechaza otros sitios y cuenta conexiones por IP real detrás de un proxy', async (t) => {
  const srv = await serve(t, { trustProxy: true });
  await assert.rejects(signal(srv, { origin: 'https://otro.example' }));
  await signal(srv, { origin: `http://localhost:${srv.address().port}` });
  const from = (ip) => signal(srv, { headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } });
  await Promise.all(Array.from({ length: 40 }, () => from('203.0.113.1')));
  const extra = await from('203.0.113.1');
  assert.equal(await new Promise((r) => extra.on('close', r)), 1013);
  const other = await from('203.0.113.2'); // otra persona entra sin problema
  other.tx({ t: 'listar' });
  await other.next('salas');
});
