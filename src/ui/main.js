import { PHASE, TICK_MS, TPS, TEAM_NAME, SPEC, RED, BLUE } from '../core/constants.js';
import { loadStadium, scaleStadium, StadiumError } from '../core/stadium.js';
import { STADIUMS } from '../core/stadiums.js';
import { Renderer, goalText } from '../render/renderer.js';
import { paintFloor } from '../render/floors.js';
import { Sound } from '../render/audio.js';
import { Conn, hostRoom, joinRoom, randomKey } from '../net/relay.js';
import { HostRoom, MAX_PLAYERS } from '../net/host.js';
import { ClientRoom } from '../net/client.js';
import { Input } from './input.js';
import { LocalSession, HostSession, ClientSession } from './sessions.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const OFFLINE = !!globalThis.TEJO_SIN_RED || !/^https?:$/.test(location.protocol);

// ---------- preferencias ----------
const FIELDS = ['c-tam', 'c-lado', 'c-nivel', 'c-goles', 'c-min', 'c-equipo', 'c-nombre', 'c-sala'];
const prefs = (() => { try { return JSON.parse(localStorage.getItem('tejo')) ?? {}; } catch { return {}; } })();
const save = () => { try { localStorage.setItem('tejo', JSON.stringify(prefs)); } catch { /* sin almacenamiento: se sigue igual */ } };
for (const id of FIELDS) {
  const f = $(id);
  if (typeof prefs[id] === 'string') { const old = f.value; f.value = prefs[id]; if (!f.value && f.tagName === 'SELECT') f.value = old; }
  f.addEventListener('change', () => { prefs[id] = f.value; save(); });
}

const render = new Renderer($('campo'));
const sound = new Sound();
const input = new Input();
sound.on = prefs.sonido !== false;
let session = null;
let mode = 'solo';
let stadiumId = STADIUMS.some((s) => s.id === prefs.cancha) ? prefs.cancha : 'ochava';
let custom = null; // cancha importada
const stadiumData = (id) => (id === 'propia' && custom ? custom : STADIUMS.find((s) => s.id === id)?.data ?? STADIUMS[0].data);

const sized = (id, field) => scaleStadium(stadiumData(id), Number($(field).value));

// ---------- menú ----------
function drawStadiums() {
  const all = [...STADIUMS, ...(custom ? [{ id: 'propia', data: custom, hint: 'Cargada desde tu archivo' }] : [])];
  $('lista-canchas').replaceChildren(...all.map((s) => {
    const st = loadStadium(s.data);
    const r = el('input', { type: 'radio', name: 'cancha', value: s.id, checked: s.id === stadiumId, id: 'cancha-' + s.id });
    r.addEventListener('change', () => { stadiumId = s.id; prefs.cancha = s.id; save(); $('pista').textContent = s.hint + '.'; attract(); });
    if (r.checked) $('pista').textContent = s.hint + '.';
    return el('label', {}, r, paintFloor(st, 220 / (2 * st.width)).canvas, st.name);
  }));
  $('s-cancha').replaceChildren(...all.map((s) => el('option', { value: s.id, textContent: s.data.name ?? 'Propia' })));
}

async function importStadium(file) {
  $('e-cancha').textContent = '';
  try {
    if (file.size > 1_000_000) throw new StadiumError('El archivo supera 1 MB.');
    const text = await file.text();
    loadStadium(text);
    custom = JSON.parse(text);
    stadiumId = 'propia';
    drawStadiums();
    attract();
  } catch (e) {
    $('e-cancha').textContent = e instanceof StadiumError ? `No se pudo cargar la cancha: ${e.message}` : 'No se pudo leer el archivo.';
  }
}
$('archivo').addEventListener('change', (e) => { const [f] = e.target.files; e.target.value = ''; if (f) importStadium(f); });

$('c-tam').addEventListener('change', () => attract());

const touchDevice = matchMedia('(pointer: coarse)').matches;
function setMode(m) {
  mode = m;
  for (const b of document.querySelectorAll('.solapas button')) b.setAttribute('aria-selected', String(b.dataset.modo === m));
  $('f-partido').hidden = m === 'red';
  $('p-red').hidden = m !== 'red';
  $('l-equipo').hidden = m === 'duo';
  $('teclas').textContent = m === 'duo'
    ? 'Red: WASD, Espacio corre, F o Shift patea. Blue: flechas, Enter corre, L o Shift derecho patea. Mantené la patada para cargarla y soltá.'
    : touchDevice ? 'Palanca para moverte y Correr para ir más rápido. Mantené Patear para cargar el disparo y soltá.'
      : 'Flechas o WASD para moverte. Espacio o Enter para correr. Mantené X, K o Shift para cargar el disparo y soltá para patear. Esc pausa.';
  if (m === 'red') openOnline();
}
for (const b of document.querySelectorAll('.solapas button')) b.addEventListener('click', () => setMode(b.dataset.modo));

function show(...ids) {
  for (const id of ['menu', 'pausa', 'sala', 'hud', 'chat', 'tactil']) $(id).hidden = !ids.includes(id);
  document.body.classList.toggle('con-tactil', ids.includes('tactil'));
  input.active = !!session && !session.attract && !ids.includes('menu') && !ids.includes('pausa') && !ids.includes('sala');
  if (!input.active) input.clear();
  if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur(); // que Espacio no apriete un botón
}
const inGame = () => show('hud', ...(touchDevice ? ['tactil'] : []), ...(session.kind === 'local' ? [] : ['chat']));

function use(s) {
  session?.close();
  session = s;
  acc = 0;
  ended = false;
  render.fx = [];
}

/** Partido de bots de fondo mientras se está en el menú. */
function attract() {
  use(new LocalSession({ stadium: sized(stadiumId, 'c-tam'), perSide: 3, level: 'dificil', scoreLimit: 3, timeLimit: 3, humans: 0, attract: true }));
}
function toMenu(error) {
  attract();
  show('menu');
  if (error) { setMode('red'); $('e-red').textContent = error; }
}

let lastConfig = null;
function play(config) {
  lastConfig = config;
  use(new LocalSession(config));
  input.mode(config.humans === 2 ? 'dos' : 'uno');
  inGame();
}
$('f-partido').addEventListener('submit', (e) => {
  e.preventDefault();
  play({
    stadium: sized(stadiumId, 'c-tam'), perSide: +$('c-lado').value, level: $('c-nivel').value,
    scoreLimit: +$('c-goles').value, timeLimit: +$('c-min').value, team: mode === 'duo' ? RED : +$('c-equipo').value, humans: mode === 'duo' ? 2 : 1,
  });
});

// ---------- pausa y resultado ----------
let ended = false;
function pause(on = $('pausa').hidden) {
  if (!session || session.attract) return;
  if (session.kind !== 'local') return $('sala').hidden ? showLobby() : inGame();
  if (ended) return;
  session.game.paused = on;
  if (!on) return inGame();
  $('p-titulo').textContent = 'Pausa';
  $('p-detalle').replaceChildren();
  $('b-seguir').hidden = false;
  show('hud', 'pausa');
}
function showResult() {
  const g = session.game;
  ended = true;
  $('p-titulo').textContent = `Ganó ${TEAM_NAME[g.winner]} ${Math.max(...g.score)} a ${Math.min(g.score[RED], g.score[BLUE])}`;
  const plural = (n) => (n === 1 ? '1 gol' : `${n} goles`);
  $('p-detalle').replaceChildren(...g.players.filter((p) => p.goals || p.ownGoals).map((p) => el('li', {
    textContent: `${p.name} (${TEAM_NAME[p.team]}): ${[p.goals && plural(p.goals), p.ownGoals && `${p.ownGoals} en contra`].filter(Boolean).join(', ')}`,
  })));
  $('b-seguir').hidden = true;
  show('hud', 'pausa');
}
$('b-seguir').addEventListener('click', () => pause(false));
$('b-otra').addEventListener('click', () => play(lastConfig));
$('b-salir').addEventListener('click', () => toMenu());
$('b-menu').addEventListener('click', () => pause());
$('b-son').addEventListener('click', () => { sound.on = !sound.on; prefs.sonido = sound.on; save(); syncSound(); });
const syncSound = () => $('b-son').setAttribute('aria-pressed', String(sound.on));
const zoom = (k) => { render.zoom = Math.max(0.4, Math.min(1.8, render.zoom * k)); };
$('b-mas').addEventListener('click', () => zoom(1.15));
$('b-menos').addEventListener('click', () => zoom(1 / 1.15));
addEventListener('keydown', (e) => {
  sound.unlock();
  if (e.key === 'Escape') {
    if (document.activeElement === $('c-msg')) $('c-msg').blur();
    else pause();
  } else if (e.code === 'KeyT' && input.active && session.kind !== 'local' && document.activeElement !== $('c-msg')) {
    e.preventDefault();
    $('c-msg').focus();
  }
});
addEventListener('pointerdown', () => sound.unlock());
document.addEventListener('visibilitychange', () => { if (document.hidden && session?.kind === 'local' && !session.attract && $('pausa').hidden) pause(true); });
input.bindTouch($('palanca'), $('b-patear'), $('b-correr'));

// ---------- en línea ----------
const wsUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
const nick = () => $('c-nombre').value.trim() || 'Jugador';
let browser = null; // conexión usada para ver la lista
let roomInfo = null; // {code, name}

async function openOnline() {
  $('red-ok').hidden = OFFLINE;
  $('red-aviso').textContent = OFFLINE
    ? 'Esta copia corre sin servidor, así que no puede conectar con otras computadoras. Para jugar en línea hay que levantar el servidor incluido en el repositorio: npm install y npm start.'
    : '';
  if (!OFFLINE) refreshRooms();
}
async function refreshRooms() {
  try {
    if (browser?.ws?.readyState !== 1) {
      browser = new Conn(wsUrl());
      browser.on('salas', ({ salas }) => {
        $('salas').replaceChildren(...(salas.length ? salas.map((s) => {
          const b = el('button', { type: 'button' }, el('span', { textContent: s.nombre }), el('small', { textContent: `${s.cancha} · ${s.jugadores}/${s.max}` }));
          b.addEventListener('click', () => join(s.id));
          return el('li', {}, b);
        }) : [el('li', { className: 'nota', textContent: 'No hay salas abiertas. Creá la primera.' })]));
      });
      await browser.connect();
    }
    browser.send({ t: 'listar' });
  } catch (e) { $('e-red').textContent = e.message; }
}
$('b-lista').addEventListener('click', () => { $('e-red').textContent = ''; refreshRooms(); });

/** La cancha viaja por el servidor a cada invitado: se limita su tamaño. */
function forOnline(raw) {
  if (JSON.stringify(raw).length > 200_000) throw new Error('Esa cancha pesa demasiado para jugar en línea (máximo 200 KB).');
  return raw;
}

let busy = false;
async function guard(fn) {
  if (busy) return;
  busy = true;
  $('e-red').textContent = 'Conectando…';
  const slow = setTimeout(() => { $('e-red').textContent = 'Conectando… Si el servidor estaba dormido puede tardar cerca de un minuto.'; }, 5000);
  try { await fn(); $('e-red').textContent = ''; } catch (e) { $('e-red').textContent = e.message; } finally { clearTimeout(slow); busy = false; }
}

$('f-crear').addEventListener('submit', (e) => {
  e.preventDefault();
  guard(async () => {
    // El nombre de la sala es público: por defecto no incluye el del jugador.
    const name = $('c-sala').value.trim() || 'Sala abierta';
    const publica = $('c-publica').checked;
    const room = new HostRoom({ stadium: forOnline(sized(stadiumId, 'c-tam')), hostName: nick(), seed: (Math.random() * 2 ** 32) >>> 0, onChat: addChat });
    room.setLimits(+$('c-goles').value, +$('c-min').value);
    const sig = await new Conn(wsUrl()).connect();
    const describe = () => ({ nombre: name, cancha: room.game.stadium.name, jugadores: room.game.players.length, max: MAX_PLAYERS, publica });
    let code;
    try {
      code = await hostRoom(sig, describe, {
        onLink: (link) => room.addLink(link),
        onState: (ok) => addChat({ texto: ok ? 'Conexión recuperada.' : 'Se cortó la conexión con el servidor. Reconectando…' }),
      });
    } catch (e) { sig.close(); throw e; }
    let sent = '';
    room.onChange = () => {
      const ad = { t: 'actualizar', ...describe() };
      if (JSON.stringify(ad) !== sent) { sent = JSON.stringify(ad); sig.send(ad); }
      onRoomChange();
    };
    enterRoom(new HostSession(room, sig), code, name);
    $('s-cancha').value = stadiumId;
    $('s-tam').value = $('c-tam').value;
    $('s-goles').value = String(room.game.scoreLimit);
    $('s-min').value = String(room.game.timeLimit);
  });
});

function join(code) {
  guard(async () => {
    const sig = await new Conn(wsUrl()).connect();
    let link;
    try { link = await joinRoom(sig, code); } catch (e) { sig.close(); throw e; }
    const room = new ClientRoom({
      link, name: nick(), pase: randomKey(), onChat: addChat, onChange: () => onRoomChange(),
      onBye: (why) => { if (session?.room === room) toMenu(why); },
    });
    enterRoom(new ClientSession(room, sig), code, 'Sala ' + code);
  });
}
$('f-codigo').addEventListener('submit', (e) => { e.preventDefault(); const c = $('c-codigo').value.trim().toUpperCase(); if (c) join(c); });

function enterRoom(s, code, name) {
  use(s);
  roomInfo = { code, name };
  browser?.close();
  browser = null;
  input.mode('uno');
  $('c-log').replaceChildren();
  lastPhase = -1;
  showLobby();
}
function showLobby() { drawLobby(); show('sala', 'chat'); }

let lastPhase = -1;
function onRoomChange() {
  const g = session?.game;
  if (!g || session.kind === 'local') return;
  if (!$('sala').hidden) drawLobby();
}
/** Al empezar el partido se cierra la sala; al terminar, se vuelve a abrir. */
function watchPhase() {
  const g = session.game;
  if (!g || g.phase === lastPhase) return;
  const was = lastPhase;
  lastPhase = g.phase;
  if (g.phase === PHASE.WAITING_PLAYERS) showLobby();
  else if (was <= PHASE.WAITING_PLAYERS) inGame();
  if (!$('sala').hidden) drawLobby();
}

function drawLobby() {
  const g = session.game;
  const host = session.kind === 'host';
  $('s-nombre').textContent = roomInfo.name;
  $('s-info').textContent = `Código ${roomInfo.code}` + (g ? ` · ${g.stadium.name}` : ' · Conectando…') + (host ? '' : ' · El anfitrión maneja el partido');
  $('s-host').hidden = !host;
  $('b-empezar').hidden = !host;
  $('b-pausar').hidden = !host || !g?.running;
  $('b-volver').hidden = !g?.running;
  if (!g) return $('s-equipos').replaceChildren();
  $('b-empezar').textContent = g.running ? 'Terminar partido' : 'Empezar partido';
  $('b-pausar').textContent = g.paused ? 'Reanudar' : 'Pausar';
  const order = [RED, SPEC, BLUE];
  $('s-equipos').replaceChildren(...order.map((t, i) => {
    const rows = g.players.filter((p) => p.team === t).map((p) => {
      const li = el('li', {}, el('span', { textContent: p.name, className: p.id === session.meId ? 'yo' : '' }));
      if (host) {
        for (const [d, sign] of [[-1, '‹'], [1, '›']]) {
          const to = order[i + d];
          if (to === undefined) continue;
          const b = el('button', { type: 'button', textContent: sign, ariaLabel: `Pasar a ${p.name} a ${TEAM_NAME[to]}` });
          b.addEventListener('click', () => session.room.setTeam(p.id, to));
          li.append(b);
        }
        if (p.id !== session.meId) {
          const b = el('button', { type: 'button', textContent: '×', ariaLabel: `Sacar a ${p.name}` });
          b.addEventListener('click', () => session.room.kick(p.id));
          li.append(b);
        }
      }
      return li;
    });
    const foot = el('footer');
    const go = el('button', { type: 'button', textContent: t ? 'Jugar acá' : 'Mirar', disabled: g.getPlayer(session.meId)?.team === t });
    go.addEventListener('click', () => (host ? session.room.setTeam(session.meId, t) : session.room.setTeam(t)));
    foot.append(go);
    if (host && t) {
      const b = el('button', { type: 'button', textContent: 'Sumar bot' });
      b.addEventListener('click', () => session.room.addBot(t, $('s-nivel').value));
      foot.append(b);
    }
    return el('div', {}, el('h3', { textContent: TEAM_NAME[t], className: ['', 'rojo', 'azul'][t] }), el('ul', {}, ...rows), foot);
  }));
}
$('b-empezar').addEventListener('click', () => (session.game.running ? session.room.stop() : session.room.start()));
$('b-pausar').addEventListener('click', () => { session.room.pause(); drawLobby(); });
$('b-volver').addEventListener('click', () => inGame());
$('b-irse').addEventListener('click', () => toMenu());
for (const id of ['s-cancha', 's-tam']) $(id).addEventListener('change', () => {
  try { session.room.setStadium(forOnline(sized($('s-cancha').value, 's-tam'))); } catch (e) { addChat({ texto: e.message }); }
});
for (const id of ['s-goles', 's-min']) $(id).addEventListener('change', () => session.room.setLimits(+$('s-goles').value, +$('s-min').value));
$('b-invitar').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#sala=${roomInfo.code}`;
  try { await navigator.clipboard.writeText(url); $('b-invitar').textContent = 'Copiada'; } catch { $('s-info').textContent = url; }
  setTimeout(() => { $('b-invitar').textContent = 'Copiar invitación'; }, 1800);
});

function addChat(m) {
  const li = m.t === 'chat'
    ? el('li', {}, el('b', { textContent: String(m.de).slice(0, 20), style: `color:${['#fff', '#ff9a94', '#9cc2ff'][m.equipo] ?? '#fff'}` }), String(m.texto).slice(0, 140))
    : el('li', { textContent: String(m.texto).slice(0, 200) });
  $('c-log').append(li);
  while ($('c-log').children.length > 7) $('c-log').firstChild.remove();
  setTimeout(() => li.remove(), 14000);
}
$('f-chat').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('c-msg').value.trim();
  if (t) session.kind === 'host' ? session.room.chat(session.meId, t) : session.room.chat(t);
  $('c-msg').value = '';
  $('c-msg').blur();
});

// ---------- bucle ----------
let acc = 0;
let last = performance.now();
function pump() {
  const now = performance.now();
  acc += Math.min(250, now - last); // tras una suspensión no se intenta recuperar todo
  last = now;
  while (acc >= TICK_MS) {
    acc -= TICK_MS;
    session.tick(input.read());
    for (const e of session.takeEvents()) {
      if (session.game.stadium === render.st) render.event(e);
      if (!session.attract) sound.play(e);
    }
    if (session.kind !== 'local') watchPhase();
    else if (!session.attract && session.game.phase === PHASE.GAME_OVER && session.game.phaseTicks > 110 && !ended) showResult();
  }
}
/** Un worker marca el ritmo: así el anfitrión no se frena con la pestaña en segundo plano. */
function startClock() {
  const plain = () => setInterval(pump, 8);
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),8)'], { type: 'text/javascript' })));
    w.onmessage = pump;
    w.onerror = () => { w.onmessage = null; plain(); };
  } catch { plain(); }
}

const two = (n) => String(n).padStart(2, '0');
function clockText(g) {
  const limit = g.timeLimit * 60;
  const s = Math.floor(g.clock / TPS);
  if (g.overtime) return `+${Math.floor((s - limit) / 60)}:${two((s - limit) % 60)}`;
  const v = limit ? Math.max(0, limit - s) : s; // cuenta regresiva si hay límite
  return `${Math.floor(v / 60)}:${two(v % 60)}`;
}
function banner(g) {
  if (session.kind === 'client' && session.room.stale) return { title: 'Reconectando…' };
  if (g.paused) return session.kind === 'local' ? null : { title: 'Pausa' };
  if (g.phase === PHASE.GOAL_SCORED && g.lastGoal) return goalText(g.lastGoal);
  if (g.phase === PHASE.GAME_OVER) return { title: `¡Ganó ${TEAM_NAME[g.winner]}!`, team: g.winner };
  if (g.phase === PHASE.KICKOFF_RESET) return { title: `Saca ${TEAM_NAME[g.kickTeam]}`, team: g.kickTeam };
  if (g.overtime && g.clock - g.timeLimit * 60 * TPS < 120) return { title: 'Gol de oro', sub: 'El próximo gol gana' };
  return null;
}
const set = (id, v) => { if ($(id).textContent !== v) $(id).textContent = v; };

let frame = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  pump();
  const dt = Math.min(5, (now - frame) / TICK_MS);
  frame = now;
  const g = session.game;
  if (!g) return;
  render.setStadium(g.stadium);
  render.draw(session.view(acc / TICK_MS), {
    meId: session.meId, meId2: session.meId2, attract: session.attract, dt: Math.max(0, dt),
    banner: session.attract || !$('pausa').hidden || !$('sala').hidden ? null : banner(g),
  });
  if (session.attract) return;
  set('gl', String(g.score[RED]));
  set('gc', String(g.score[BLUE]));
  set('reloj', clockText(g));
  $('reloj').className = g.overtime ? 'oro' : '';
  set('ping', session.kind === 'client' ? `${Math.round(session.room.ping)} ms${session.room.link.local?.up ? ' · misma red' : ''}` : '');
}

new ResizeObserver(() => render.resize()).observe($('campo'));
drawStadiums();
syncSound();
setMode('solo');
attract();
show('menu');
startClock();
requestAnimationFrame(loop);
document.fonts?.load('800 20px Archivo');

// Va después del # para que el código no quede en los registros del servidor.
const invited = new URLSearchParams(location.hash.slice(1)).get('sala');
if (invited && !OFFLINE) {
  setMode('red');
  $('c-codigo').value = invited.slice(0, 6);
  history.replaceState(null, '', location.pathname);
}
// Para las pruebas de punta a punta.
globalThis.tejo = { get session() { return session; } };
