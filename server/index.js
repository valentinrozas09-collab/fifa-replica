// Servidor de Tejo FC: archivos estáticos + señalización WebSocket.
// Nunca ve el partido: solo lista salas y pasa mensajes SDP/ICE.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHmac, randomInt } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = [/^\/index\.html$/, /^\/style\.css$/, /^\/src\/[\w/-]+\.js$/, /^\/fonts\/[\w.-]+\.woff2$/];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
const DEFAULT_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LIMIT = { rooms: 500, guests: 30, perSecond: 60, perIp: 40, sockets: 2000 };
const HEADERS = {
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer', // el código de la sala viaja en la dirección
  'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:; worker-src blob:; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const text = (v, n) => String(v ?? '').replace(/[\p{C}]/gu, '').trim().slice(0, n);

/** Credencial TURN temporal (esquema `use-auth-secret` de coturn): vence en un día. */
export function turnServer(urls, secret, now = Date.now()) {
  const username = `${Math.floor(now / 1000) + 86400}:tejo`;
  return { urls, username, credential: createHmac('sha1', secret).update(username).digest('base64') };
}

/** `ice`: lista fija o función que la arma. `trustProxy`: activar solo detrás de un proxy propio. */
export function createServer({ ice = DEFAULT_ICE, trustProxy = false } = {}) {
  const header = (req, name) => String(req.headers[name] ?? '').split(',')[0].trim();
  const ipOf = (req) => (trustProxy && header(req, 'x-forwarded-for')) || req.socket.remoteAddress;
  // Solo páginas servidas por este mismo sitio pueden usar la señalización.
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

  const wss = new WebSocketServer({ server, maxPayload: 32 * 1024, verifyClient: sameSite });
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
    latido() {}, // tráfico entrante para que el alojamiento gratuito no se duerma
    listar: (ws) => send(ws, { t: 'salas', salas: list() }),
    crear(ws, m) {
      if (ws.room) return;
      if (rooms.size >= LIMIT.rooms) return send(ws, { t: 'error', motivo: 'Hay demasiadas salas abiertas.' });
      const clave = text(m.clave, 64);
      let id = text(m.sala, 6).toUpperCase();
      if (/^[A-HJKMNP-Z2-9]{6}$/.test(id) && clave.length >= 16) {
        // Un anfitrión que vuelve tras un corte o un reinicio recupera su código.
        const old = rooms.get(id);
        if (old) {
          if (old.clave !== clave) return send(ws, { t: 'error', motivo: 'Ese código ya está en uso.' });
          leave(old.host);
        }
      } else do id = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''); while (rooms.has(id));
      const room = { id, clave, host: ws, guests: new Map() };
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
      if (binary || ++ws.count > LIMIT.perSecond) return;
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m && typeof m === 'object' && Object.hasOwn(actions, m.t)) actions[m.t](ws, m);
    });
    send(ws, { t: 'config', ice: typeof ice === 'function' ? ice() : ice });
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
  const { ICE_SERVERS, TURN_URLS, TURN_SECRET, TRUST_PROXY, PORT } = process.env;
  let fixed = DEFAULT_ICE;
  try { if (ICE_SERVERS) fixed = JSON.parse(ICE_SERVERS); } catch {
    console.error('ICE_SERVERS no es JSON válido; se usa el STUN por defecto.');
  }
  const turn = (TURN_URLS ?? '').split(',').map((u) => u.trim()).filter(Boolean);
  const ice = turn.length && TURN_SECRET ? () => [...fixed, turnServer(turn, TURN_SECRET)] : fixed;
  const port = Number(PORT) || 3000;
  const server = createServer({ ice, trustProxy: TRUST_PROXY === '1' });
  server.listen(port, () => console.log(`Tejo FC en http://localhost:${port}`));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.stop(); setTimeout(() => process.exit(0), 500).unref(); });
}
