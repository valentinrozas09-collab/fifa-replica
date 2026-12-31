// Servidor de Tejo FC: archivos estáticos + salas por WebSocket.
// Retransmite el partido entre el anfitrión y sus invitados sin interpretarlo ni guardarlo.
// Privacidad: la IP de cada conexión se usa solo en memoria, para limitar abusos;
// no se registra ni se envía a nadie.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = [/^\/index\.html$/, /^\/style\.css$/, /^\/src\/[\w/-]+\.js$/, /^\/fonts\/[\w.-]+\.woff2$/];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LIMIT = {
  rooms: 500, guests: 30, perIp: 40, sockets: 2000,
  guestPerSecond: 200, hostPerSecond: 4000,
  guestBytes: 2048, hostBytes: 300 * 1024, // el anfitrión manda la cancha completa
  buffer: 4096, // con la salida atascada, un estado viejo solo suma demora
  graceMs: 30000,
};
const HEADERS = {
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer', // no avisar a otros sitios de dónde se viene
  'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:; worker-src blob:; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const text = (v, n) => String(v ?? '').replace(/[\p{C}]/gu, '').trim().slice(0, n);

/** `trustProxy`: activar solo detrás de un proxy propio. */
export function createServer({ trustProxy = false, graceMs = LIMIT.graceMs } = {}) {
  const header = (req, name) => String(req.headers[name] ?? '').split(',')[0].trim();
  const ipOf = (req) => (trustProxy && header(req, 'x-forwarded-for')) || req.socket.remoteAddress;
  // Solo páginas servidas por este mismo sitio pueden usar las salas.
  const sameSite = ({ req }) => {
    if (!req.headers.origin) return true; // clientes que no son navegadores
    const host = (trustProxy && header(req, 'x-forwarded-host')) || req.headers.host;
    try { return new URL(req.headers.origin).host === host; } catch { return false; }
  };
  const rooms = new Map();
  const ips = new Map();
  let nextId = 1;

  const server = http.createServer(async (req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { p = ''; }
    if (p === '/') p = '/index.html';
    if (p === '/salud') return res.end('ok');
    if (!['GET', 'HEAD'].includes(req.method) || !PUBLIC.some((r) => r.test(p))) {
      res.writeHead(404);
      return res.end('No encontrado');
    }
    try {
      const data = await readFile(path.join(ROOT, p));
      res.writeHead(200, { ...HEADERS, 'content-type': TYPES[path.extname(p)] });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('No encontrado');
    }
  });

  const wss = new WebSocketServer({ server, maxPayload: LIMIT.hostBytes, verifyClient: sameSite });
  const send = (ws, m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  const list = () => [...rooms.values()].filter((r) => r.publica && r.host).slice(0, 100)
    .map(({ id, nombre, cancha, jugadores, max }) => ({ id, nombre, cancha, jugadores, max }));

  const closeRoom = (room) => {
    rooms.delete(room.id);
    if (room.host) room.host.room = null;
    for (const g of room.guests.values()) { g.room = null; send(g, { t: 'cerrada' }); }
  };
  const leave = (ws) => {
    const room = rooms.get(ws.room);
    ws.room = null;
    if (!room) return;
    if (room.host === ws) {
      room.host = null; // se le guarda la sala un momento por si vuelve
      room.lostAt = Date.now();
    } else {
      room.guests.delete(ws.id);
      if (room.host) send(room.host, { t: 'sale', id: ws.id });
    }
  };
  const roomOfHost = (ws) => { const r = rooms.get(ws.room); return r?.host === ws ? r : null; };

  const describe = (room, m) => {
    room.nombre = text(m.nombre, 40) || 'Sala sin nombre';
    room.cancha = text(m.cancha, 40);
    room.jugadores = Math.max(0, Math.min(99, m.jugadores | 0));
    room.max = Math.max(1, Math.min(99, m.max | 0));
    room.publica = m.publica !== false;
  };

  const actions = {
    latido() {}, // tráfico entrante para que el alojamiento gratuito no se duerma
    listar: (ws) => send(ws, { t: 'salas', salas: list() }),
    crear(ws, m) {
      if (ws.room) return;
      if (rooms.size >= LIMIT.rooms) return send(ws, { t: 'error', motivo: 'Hay demasiadas salas abiertas.' });
      const clave = text(m.clave, 64);
      if (clave.length < 16) return;
      let id = text(m.sala, 6).toUpperCase();
      let room;
      if (/^[A-HJKMNP-Z2-9]{6}$/.test(id)) {
        // Un anfitrión que vuelve tras un corte o un reinicio recupera su código.
        room = rooms.get(id);
        if (room && room.clave !== clave) return send(ws, { t: 'error', motivo: 'Ese código ya está en uso.' });
        if (room?.host) { const old = room.host; old.room = null; old.terminate(); }
      } else do id = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''); while (rooms.has(id));
      room ??= { id, clave, guests: new Map() };
      room.host = ws;
      describe(room, m);
      rooms.set(id, room);
      ws.room = id;
      send(ws, { t: 'creada', sala: id, invitados: [...room.guests.keys()] });
    },
    cerrar(ws) { const room = roomOfHost(ws); if (room) closeRoom(room); },
    actualizar(ws, m) {
      const room = roomOfHost(ws);
      if (room) describe(room, m);
    },
    entrar(ws, m) {
      const room = rooms.get(text(m.sala, 6).toUpperCase());
      if (!room || ws.room) return send(ws, { t: 'error', motivo: 'Esa sala no existe o ya cerró.' });
      if (!room.host) return send(ws, { t: 'error', motivo: 'El anfitrión se está reconectando. Probá en unos segundos.' });
      if (room.guests.size >= LIMIT.guests || room.jugadores >= room.max) return send(ws, { t: 'error', motivo: 'La sala está llena.' });
      ws.room = room.id;
      room.guests.set(ws.id, ws);
      send(room.host, { t: 'entra', id: ws.id });
      send(ws, { t: 'dentro' });
    },
    ctl(ws, m) {
      const room = rooms.get(ws.room);
      if (!room || !m.dato || typeof m.dato !== 'object') return;
      if (room.host === ws) {
        const g = room.guests.get(m.para);
        if (g) send(g, { t: 'ctl', dato: m.dato });
      } else if (room.host) send(room.host, { t: 'ctl', de: ws.id, dato: m.dato });
    },
    echar(ws, m) {
      const g = roomOfHost(ws)?.guests.get(m.id);
      if (!g) return;
      leave(g);
      send(g, { t: 'cerrada' });
    },
  };

  /** Datos del partido: se reenvían tal cual. Si el destino está atascado, se saltean. */
  const relay = (ws, raw) => {
    const room = rooms.get(ws.room);
    if (!room || raw.length > 8192) return;
    const to = (dest, data) => { if (dest?.readyState === 1 && dest.bufferedAmount < LIMIT.buffer) dest.send(data, { binary: true }); };
    if (room.host === ws) {
      if (raw.length > 4) to(room.guests.get(raw.readUInt32BE(0)), raw.subarray(4));
    } else {
      const head = Buffer.alloc(4);
      head.writeUInt32BE(ws.id);
      to(room.host, Buffer.concat([head, raw]));
    }
  };

  wss.on('connection', (ws, req) => {
    const ip = ipOf(req);
    const n = (ips.get(ip) ?? 0) + 1;
    ips.set(ip, n);
    ws.on('close', () => {
      leave(ws);
      const left = ips.get(ip) - 1;
      left > 0 ? ips.set(ip, left) : ips.delete(ip);
    });
    ws.on('error', () => {});
    if (n > LIMIT.perIp || wss.clients.size > LIMIT.sockets) return ws.close(1013);
    Object.assign(ws, { id: nextId++, room: null, alive: true, count: 0 });
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw, binary) => {
      const host = !!roomOfHost(ws);
      if (++ws.count > (host ? LIMIT.hostPerSecond : LIMIT.guestPerSecond)) return;
      if (!host && raw.length > LIMIT.guestBytes) return;
      if (binary) return relay(ws, raw);
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m && typeof m === 'object' && Object.hasOwn(actions, m.t)) actions[m.t](ws, m);
    });
  });

  let beat = 0;
  const timer = setInterval(() => {
    beat++;
    for (const r of [...rooms.values()]) if (!r.host && Date.now() - r.lostAt > graceMs) closeRoom(r);
    for (const ws of wss.clients) {
      ws.count = 0;
      if (beat % 25) continue;
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 1000);
  server.on('close', () => clearInterval(timer));
  server.stop = () => { for (const c of wss.clients) c.terminate(); server.close(); };
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  const server = createServer({ trustProxy: process.env.TRUST_PROXY === '1' });
  server.listen(port, () => console.log(`Tejo FC en http://localhost:${port}`));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.stop(); setTimeout(() => process.exit(0), 500).unref(); });
}
