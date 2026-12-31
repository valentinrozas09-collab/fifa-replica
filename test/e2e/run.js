// Prueba de punta a punta en Chromium: partido local, sala en línea real y archivo único.
// Requiere Playwright instalado en la máquina. Uso: npm run test:e2e [carpeta-de-capturas]
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { createServer } from '../../server/index.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const shots = process.argv[2];
const srv = createServer();
await new Promise((r) => srv.listen(0, r));
const url = `http://localhost:${srv.address().port}/`;
const browser = await chromium.launch();
const errors = [];
const open = async (target, opts = {}, offlineOk = false) => {
  const { lag, ...ctxOpts } = opts;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 }, ...ctxOpts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !(offlineOk && /WebSocket/.test(m.text())) && errors.push(m.text()));
  // Privacidad: sin servidores que revelen la IP pública, y ninguna IP entra ni sale por los mensajes.
  await page.addInitScript((lag) => {
    const Real = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Real {
      constructor(c) { super(c); if (c?.iceServers?.length !== 0) console.error('conexión con servidores de terceros'); }
    };
    if (lag) { // imita la distancia al servidor, sin alterar el orden
      const { send } = WebSocket.prototype;
      WebSocket.prototype.send = function (d) { setTimeout(() => this.readyState === 1 && send.call(this, d), lag); };
    }
  }, lag ?? 0);
  page.on('request', (r) => { if (!r.url().startsWith(new URL(target).origin) && !/^(data|blob|file):/.test(r.url())) errors.push('pedido a otro sitio: ' + r.url()); });
  page.on('websocket', (ws) => ['framereceived', 'framesent'].forEach((ev) => ws.on(ev, ({ payload }) => {
    if (typeof payload === 'string' && /(\d{1,3}\.){3}\d{1,3}/.test(payload)) errors.push(`IP en ${ev}: ${payload}`);
  })));
  await page.goto(target);
  await page.waitForFunction(() => globalThis.tejo?.session);
  return page;
};
const snap = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
const me = (page) => page.evaluate(() => { const s = tejo.session; const d = s.game.getPlayer(s.meId).disc; return { x: d.x, y: d.y }; });
const phase = (page, p) => page.waitForFunction((v) => tejo.session.game?.phase === v, p);

const checks = {
  async 'partido local: teclado, pausa y regreso al menú'() {
    const p = await open(url);
    await p.waitForTimeout(1500);
    await snap(p, 'menu');
    await p.selectOption('#c-lado', '3');
    await p.click('#b-jugar');
    await phase(p, 2);
    const a = await me(p);
    await p.keyboard.down('ArrowUp');
    await p.waitForTimeout(400);
    await p.keyboard.up('ArrowUp');
    const b = await me(p);
    assert.ok(b.y < a.y - 10, `no se movió: ${a.y} -> ${b.y}`);
    // Espacio y Enter aceleran; la patada mantenida carga.
    for (const key of ['Space', 'Enter']) {
      await p.keyboard.down('ArrowLeft');
      await p.keyboard.down(key);
      await p.waitForFunction(() => tejo.session.game.getPlayer(tejo.session.meId).input === (4 | 32));
      await p.keyboard.up(key);
      await p.keyboard.up('ArrowLeft');
    }
    await p.keyboard.down('KeyX');
    await p.waitForFunction(() => tejo.session.game.getPlayer(tejo.session.meId).charge > 40);
    await snap(p, 'juego');
    await p.keyboard.up('KeyX');
    await p.keyboard.press('Escape');
    assert.ok(await p.isVisible('#pausa'));
    const t = await p.evaluate(() => tejo.session.game.clock);
    await p.waitForTimeout(300);
    assert.equal(await p.evaluate(() => tejo.session.game.clock), t);
    await p.click('#b-salir');
    assert.ok(await p.isVisible('#menu'));
  },

  async 'gol, resultado y revancha'() {
    const p = await open(url);
    await p.click('label:has(#cancha-faroles)');
    await p.selectOption('#c-tam', '2');
    await p.selectOption('#c-goles', '1');
    await p.click('#b-jugar');
    await phase(p, 2);
    await p.evaluate(() => { const g = tejo.session.game; g.setPhase(3); Object.assign(g.ball, { x: 1110, y: 0, vx: 15, vy: 0 }); });
    await phase(p, 4);
    assert.equal(await p.evaluate(() => tejo.session.game.stadium.field.w), 1120);
    await p.waitForTimeout(350);
    await snap(p, 'gol');
    await p.waitForSelector('#pausa:not([hidden])', { timeout: 15000 });
    assert.match(await p.textContent('#p-titulo'), /Ganó Red 1 a 0/);
    await snap(p, 'resultado');
    await p.click('#b-otra');
    assert.deepEqual(await p.evaluate(() => tejo.session.game.score), [0, 0, 0]);
  },

  async 'en línea: sala, invitación, chat, partido y salida del anfitrión'() {
    const h = await open(url);
    await h.click('#t-red');
    await h.fill('#c-nombre', 'Ana');
    await h.fill('#c-sala', 'Los viernes');
    await h.click('#f-crear .principal');
    await h.waitForSelector('#sala:not([hidden])');
    const code = (await h.textContent('#s-info')).match(/Código (\w{6})/)[1];
    const c = await open(`${url}#sala=${code}`);
    await c.waitForSelector('#salas button');
    assert.match(await c.textContent('#salas'), /Los viernes/);
    await c.fill('#c-nombre', '<b>Beto</b>');
    await c.click('#f-codigo button');
    await c.waitForSelector('#s-equipos footer button', { timeout: 25000 });
    await c.click('#s-equipos > div:nth-child(3) footer button');
    await h.waitForFunction(() => tejo.session.game.players.length === 2 && tejo.session.game.players[1].team === 2);
    assert.match(await h.textContent('#s-equipos > div:nth-child(3)'), /<b>Beto<\/b>/, 'el nombre se muestra como texto');
    await h.click('#s-equipos > div:nth-child(1) footer button:nth-child(2)');
    await h.waitForTimeout(200);
    await h.selectOption('#s-tam', '1.5');
    await c.waitForFunction(() => tejo.session.game.stadium.field.w === 720);
    await snap(h, 'sala');
    await h.click('#b-empezar');
    await phase(c, 2);
    await c.waitForSelector('#hud:not([hidden])');
    const a = await me(c);
    await c.keyboard.down('ArrowDown');
    await c.waitForTimeout(600);
    await c.keyboard.up('ArrowDown');
    // Comparar recién cuando el disco frenó en los dos lados: el visitante va unos ticks adelantado.
    const still = (page) => page.waitForFunction(() => { const d = tejo.session.game.players.find((p) => p.team === 2).disc; return Math.hypot(d.vx, d.vy) < 1e-3; });
    await Promise.all([still(h), still(c)]);
    await c.waitForTimeout(300);
    const mine = await me(c);
    const real = await h.evaluate(() => { const d = tejo.session.game.players.find((p) => p.team === 2).disc; return { x: d.x, y: d.y }; });
    assert.ok(mine.y > a.y + 20, 'el visitante se movió');
    assert.ok(Math.hypot(mine.x - real.x, mine.y - real.y) < 0.05, `desincronizado: ${JSON.stringify([mine, real])}`);
    await c.keyboard.press('KeyT');
    await c.keyboard.type('hola wasd');
    await c.keyboard.press('Enter');
    await h.waitForFunction(() => document.getElementById('c-log').textContent.includes('hola wasd'));
    await snap(c, 'visitante');
    await h.keyboard.press('Escape');
    await h.click('#b-irse');
    await c.waitForSelector('#menu:not([hidden])');
    assert.match(await c.textContent('#e-red'), /cerró la sala/);
  },

  async 'misma red: con el servidor a 340 ms el partido va directo, y si el atajo cae sigue por el servidor'() {
    const h = await open(url, { lag: 170 });
    await h.click('#t-red');
    await h.uncheck('#c-publica');
    await h.click('#f-crear .principal');
    await h.waitForSelector('#sala:not([hidden])');
    const code = (await h.textContent('#s-info')).match(/Código (\w{6})/)[1];
    const c = await open(`${url}#sala=${code}`, { lag: 170 });
    await c.click('#f-codigo button');
    await c.waitForSelector('#s-equipos footer button', { timeout: 25000 });
    await c.click('#s-equipos > div:nth-child(3) footer button');
    await h.waitForFunction(() => tejo.session.game.players[1]?.team === 2);
    await h.click('#b-empezar');
    await phase(c, 2);
    await c.waitForFunction(() => tejo.session.room.link.local.up && tejo.session.room.ping < 60, null, { timeout: 20000 });
    const direct = await c.evaluate(() => Math.round(tejo.session.room.ping));
    assert.match(await c.textContent('#ping'), /misma red/);
    await snap(c, 'misma-red');
    await c.evaluate(() => tejo.session.room.link.local.close());
    await c.waitForFunction(() => tejo.session.room.ping > 250, null, { timeout: 20000 });
    const id = await c.evaluate(() => tejo.session.meId);
    const y = (await me(c)).y;
    await c.keyboard.down('ArrowDown');
    await h.waitForFunction(([n, v]) => tejo.session.game.getPlayer(n).disc.y > v + 15, [id, y]);
    await c.keyboard.up('ArrowDown');
    console.log(`       directo ${direct} ms, por el servidor ${await c.evaluate(() => Math.round(tejo.session.room.ping))} ms`);
    await h.close();
  },

  async 'reinicio del servidor: la sala y el invitado vuelven solos a su lugar'() {
    let own = createServer();
    await new Promise((r) => own.listen(0, r));
    const { port } = own.address();
    const at = `http://localhost:${port}/`;
    const h = await open(at, {}, true);
    await h.click('#t-red');
    await h.click('#f-crear .principal');
    await h.waitForSelector('#sala:not([hidden])');
    const code = (await h.textContent('#s-info')).match(/Código (\w{6})/)[1];
    const enter = async () => {
      const c = await open(`${at}#sala=${code}`, {}, true);
      await c.click('#f-codigo button');
      await c.waitForSelector('#s-equipos footer button', { timeout: 25000 });
      return c;
    };
    const c = await enter();
    await c.click('#s-equipos > div:nth-child(3) footer button');
    await h.waitForFunction(() => tejo.session.game.players[1]?.team === 2);
    const id = await c.evaluate(() => tejo.session.meId);
    await h.click('#b-empezar');
    await phase(c, 2);
    await c.evaluate(() => tejo.session.room.link.local.close()); // sin atajo, todo depende del servidor
    own.stop();
    await c.waitForFunction(() => tejo.session.room.stale);
    await snap(c, 'reconectando');
    own = createServer();
    await new Promise((r) => own.listen(port, r));
    await h.waitForFunction(() => /volvió/.test(document.getElementById('c-log').textContent), null, { timeout: 25000 });
    await c.waitForFunction(() => !tejo.session.room.stale && tejo.session.room.snaps.length > 5);
    assert.equal(await c.evaluate(() => tejo.session.meId), id, 'conserva su lugar');
    const y = (await me(c)).y;
    await c.keyboard.down('ArrowDown');
    await h.waitForFunction(([n, v]) => tejo.session.game.getPlayer(n).disc.y > v + 15, [id, y]);
    await c.keyboard.up('ArrowDown');
    await h.close();
    own.stop();
  },

  async 'celular: controles táctiles y sin desborde horizontal'() {
    const p = await open(url, { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
    assert.ok(await p.evaluate(() => document.getElementById('menu').scrollWidth <= document.getElementById('menu').clientWidth));
    await snap(p, 'celular-menu');
    await p.click('#b-jugar');
    await phase(p, 2);
    const a = await me(p);
    const box = await p.locator('#palanca').boundingBox();
    const [run, kick] = await Promise.all(['#b-correr', '#b-patear'].map((s) => p.locator(s).boundingBox()));
    assert.ok(run.x > box.x + box.width && kick.x > box.x + box.width && run.y > kick.y + kick.height, 'los botones no se pisan');
    await p.mouse.move(box.x + 69, box.y + 69);
    await p.mouse.down();
    await p.mouse.move(box.x + 10, box.y + 69);
    await p.waitForTimeout(400);
    await snap(p, 'celular-juego');
    await p.mouse.up();
    assert.ok((await me(p)).x < a.x - 10);
  },

  async 'archivo único: juega sin servidor e importa canchas'() {
    const p = await open(pathToFileURL(path.resolve('dist/tejo-fc.html')).href);
    await p.setInputFiles('#archivo', { name: 'mala.json', mimeType: 'application/json', buffer: Buffer.from('{"width":1}') });
    await p.waitForFunction(() => /No se pudo cargar/.test(document.getElementById('e-cancha').textContent));
    await p.setInputFiles('#archivo', 'stadiums/ejemplo.json');
    await p.waitForSelector('#cancha-propia:checked');
    await p.click('#t-red');
    assert.match(await p.textContent('#red-aviso'), /npm start/);
    await p.click('#t-duo');
    await p.click('#b-jugar');
    await phase(p, 2);
    assert.equal(await p.evaluate(() => tejo.session.game.stadium.name), 'Cancha de ejemplo');
    await p.waitForTimeout(300);
    await snap(p, 'ejemplo');
  },
};

const results = await Promise.allSettled(Object.values(checks).map((f) => f()));
Object.keys(checks).forEach((n, i) => console.log(results[i].status === 'fulfilled' ? 'ok    ' : 'FALLA ', n, results[i].reason?.message ?? ''));
if (errors.length) console.log('Errores en consola:', errors);
await browser.close();
srv.stop();
process.exit(errors.length || results.some((r) => r.status === 'rejected') ? 1 : 0);
