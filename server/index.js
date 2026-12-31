// Servidor de Tejo FC: archivos estáticos + señalización WebSocket.
// Nunca ve el partido: solo lista salas y pasa mensajes SDP/ICE.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = [/^\/index\.html$/, /^\/style\.css$/, /^\/src\/[\w/-]+\.js$/, /^\/fonts\/[\w.-]+\.woff2$/];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LIMIT = { rooms: 500, guests: 30, perSecond: 60, perIp: 40 };

const text = (v, n) => String(v ?? '').replace(/[\p{C}]/gu, '').trim().slice(0, n);

export function createServer({ ice = DEFAULT_ICE } = {}) {
  const rooms = new Map();
  const ips = new Map();
  let nextId = 1;

  const server = http.createServer(async (req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { p = ''; }
    if (p === '/') p = '/index.html';
    if (p === '/salud') return res.end('ok');
    if (req.method !== 'GET' || !PUBLIC.some((r) => r.test(p))) {
      res.writeHead(404);
      return res.end('No encontrado');
    }
    try {
      const data = await readFile(path.join(ROOT, p));
      res.writeHead(200, { 'content-type': TYPES[path.extname(p)], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('No encontrado');
    }
  });

  const wss = new WebSocketServer({ server, maxPayload: 32 * 1024 });
  const send = (ws, m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  const list = () => [...rooms.values()].filter((r) => r.publica).slice(0, 100)
    .map(({ id, nombre, cancha, jugadores, max }) => ({ id, nombre, cancha, jugadores, max }));

  const leave = (ws) => {
    const room = rooms.get(ws.room);
    ws.room = null;
    if (!room) return;
    if (room.host === ws) {
      // Los partidos ya conectados siguen: son P2P. Solo se retira el anuncio.
      rooms.delete(room.id);
      for (const g of room.guests.values()) g.room = null;
    } else room.guests.delete(ws.id);
  };

  const describe = (room, m) => {
    room.nombre = text(m.nombre, 40) || 'Sala sin nombre';
    room.cancha = text(m.cancha, 40);
    room.jugadores = Math.max(0, Math.min(99, m.jugadores | 0));
    room.max = Math.max(1, Math.min(99, m.max | 0));
    room.publica = m.publica !== false;
  };

  const actions = {
    listar: (ws) => send(ws, { t: 'salas', salas: list() }),
    crear(ws, m) {
      if (ws.room) return;
      if (rooms.size >= LIMIT.rooms) return send(ws, { t: 'error', motivo: 'Hay demasiadas salas abiertas.' });
      let id;
      do id = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''); while (rooms.has(id));
      const room = { id, host: ws, guests: new Map() };
      describe(room, m);
      rooms.set(id, room);
      ws.room = id;
      send(ws, { t: 'creada', sala: id });
    },
    actualizar(ws, m) {
      const room = rooms.get(ws.room);
      if (room?.host === ws) describe(room, m);
    },
    entrar(ws, m) {
      const room = rooms.get(text(m.sala, 6).toUpperCase());
      if (!room || ws.room) return send(ws, { t: 'error', motivo: 'Esa sala no existe o ya cerró.' });
      if (room.guests.size >= LIMIT.guests || room.jugadores >= room.max) return send(ws, { t: 'error', motivo: 'La sala está llena.' });
      ws.room = room.id;
      room.guests.set(ws.id, ws);
      send(room.host, { t: 'entra', id: ws.id });
    },
    senal(ws, m) {
      const room = rooms.get(ws.room);
      if (!room || !m.dato || typeof m.dato !== 'object') return;
      if (room.host === ws) {
        const g = room.guests.get(m.para);
        if (g) send(g, { t: 'senal', dato: m.dato });
      } else send(room.host, { t: 'senal', de: ws.id, dato: m.dato });
    },
  };

  wss.on('connection', (ws, req) => {
    const ip = req.socket.remoteAddress;
    const n = (ips.get(ip) ?? 0) + 1;
    ips.set(ip, n);
    ws.on('close', () => {
      leave(ws);
      const left = ips.get(ip) - 1;
      left > 0 ? ips.set(ip, left) : ips.delete(ip);
    });
    ws.on('error', () => {});
    if (n > LIMIT.perIp) return ws.close(1013);
    Object.assign(ws, { id: nextId++, room: null, alive: true, count: 0 });
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw, binary) => {
      if (binary || ++ws.count > LIMIT.perSecond) return;
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m && typeof m === 'object' && Object.hasOwn(actions, m.t)) actions[m.t](ws, m);
    });
    send(ws, { t: 'config', ice });
  });

  let beat = 0;
  const timer = setInterval(() => {
    beat++;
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
  let ice;
  try { if (process.env.ICE_SERVERS) ice = JSON.parse(process.env.ICE_SERVERS); } catch {
    console.error('ICE_SERVERS no es JSON válido; se usa el STUN por defecto.');
  }
  const port = Number(process.env.PORT) || 3000;
  createServer({ ice }).listen(port, () => console.log(`Tejo FC en http://localhost:${port}`));
}
