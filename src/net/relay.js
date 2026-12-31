// Conexión a través del servidor de salas, para que ningún jugador vea la IP de internet de otro.
// Entre equipos de la misma red, los datos del partido toman además un atajo local (local.js).
//
import { LocalPath } from './local.js';

// Texto (JSON): sala y control. Binario: entradas y estado del partido.
// El anfitrión antepone 4 bytes con el número de invitado; el invitado no antepone nada.
const MAX_BUFFER = 16384; // con la salida atascada conviene saltear un estado, no llegar tarde con todos
const WAKE_MS = 75000; // un servidor gratuito dormido tarda cerca de un minuto en despertar
const RETRY_MS = 60000;

export const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export class Conn {
  constructor(url) { this.url = url; this.handlers = {}; this.closed = false; }
  on(t, fn) { this.handlers[t] = fn; return this; }

  connect() {
    return new Promise((ok, bad) => {
      const ws = (this.ws = new WebSocket(this.url));
      ws.binaryType = 'arraybuffer';
      const to = setTimeout(() => { bad(new Error('El servidor de salas no responde.')); ws.close(); }, WAKE_MS);
      ws.onerror = () => { clearTimeout(to); bad(new Error('No se pudo conectar con el servidor de salas.')); };
      ws.onclose = () => { clearTimeout(to); if (ws === this.ws) this.handlers.cierre?.(); };
      ws.onopen = () => { clearTimeout(to); ok(this); };
      ws.onmessage = ({ data }) => {
        if (typeof data !== 'string') return this.handlers.binario?.(data);
        const m = JSON.parse(data);
        this.handlers[m.t]?.(m);
      };
    });
  }

  get open() { return this.ws?.readyState === 1; }
  send(m) { if (this.open) this.ws.send(JSON.stringify(m)); }
  sendBin(b) { if (this.open && this.ws.bufferedAmount < MAX_BUFFER) this.ws.send(b); }

  /** Envía un pedido y espera su respuesta o un error del servidor. */
  ask(m, reply) {
    return new Promise((ok, bad) => {
      const to = setTimeout(() => bad(new Error('El servidor de salas no responde.')), 10000);
      this.on(reply, (r) => { clearTimeout(to); ok(r); });
      this.on('error', (r) => { clearTimeout(to); bad(new Error(r.motivo)); });
      this.send(m);
    });
  }

  close() { this.closed = true; this.handlers = {}; this.ws?.close(); }
}

/** Enlace con la otra parte: `slow` manda por el servidor y el atajo local lo reemplaza si está activo. */
function newLink({ slow, ...o }) {
  const link = { onFast() {}, onCtl() {}, onClose() {}, ...o };
  const local = (link.local = new LocalPath((m) => link.sendCtl(m), (b) => link.onFast(b)));
  link.sendFast = (buf) => { if (!local.sendFast(buf)) slow(buf); };
  link.takeCtl = (dato, isHost) => (dato?.t === 'atajo' ? local.receive(dato, isHost) : link.onCtl(dato));
  return link;
}

/** Lado anfitrión: publica la sala, la mantiene viva y entrega un enlace por invitado. */
export async function hostRoom(conn, describe, { onLink, onState }) {
  const clave = randomKey(); // demuestra que la sala es nuestra al reconectar
  const links = new Map();
  const drop = (id) => { const l = links.get(id); links.delete(id); l?.local.close(); l?.onClose(); };
  let code;
  const announce = async () => {
    const r = await conn.ask({ t: 'crear', sala: code, clave, ...describe() }, 'creada');
    code = r.sala;
    // Tras un corte, quien ya no figura en el servidor queda como desconectado.
    for (const id of [...links.keys()]) if (!r.invitados.includes(id)) drop(id);
  };
  conn.on('entra', ({ id }) => {
    const link = newLink({
      slow(buf) {
        const out = new Uint8Array(4 + buf.byteLength);
        new DataView(out.buffer).setUint32(0, id);
        out.set(new Uint8Array(buf), 4);
        conn.sendBin(out);
      },
      sendCtl: (dato) => conn.send({ t: 'ctl', para: id, dato }),
      close: () => { link.local.close(); links.delete(id); conn.send({ t: 'echar', id }); },
    });
    links.set(id, link);
    onLink(link);
  });
  conn.on('sale', ({ id }) => drop(id));
  conn.on('ctl', ({ de, dato }) => links.get(de)?.takeCtl(dato, true));
  conn.on('binario', (b) => { if (b.byteLength > 4) links.get(new DataView(b).getUint32(0))?.onFast(b.slice(4)); });
  await announce();

  // Late para que el alojamiento gratuito no se duerma mientras se espera gente.
  const beat = setInterval(() => (conn.closed ? clearInterval(beat) : conn.send({ t: 'latido' })), 240000);
  let wait = 1000;
  let lost = false;
  conn.on('cierre', () => {
    if (!lost) onState(false);
    lost = true;
    setTimeout(async () => {
      if (conn.closed) return;
      try {
        await conn.connect();
        await announce();
        wait = 1000;
        lost = false;
        onState(true);
      } catch { if (conn.open) conn.ws.close(); } // el cierre dispara otro intento
    }, wait);
    wait = Math.min(10000, wait * 2);
  });
  return code;
}

/** Lado invitado: entra a la sala y, si se corta, vuelve a intentar durante un minuto. */
export async function joinRoom(conn, code) {
  const link = newLink({
    onBack() {},
    slow: (b) => conn.sendBin(b),
    sendCtl: (dato) => conn.send({ t: 'ctl', dato }),
    close: () => { link.local.close(); conn.close(); },
  });
  const end = () => { const f = link.onClose; link.local.close(); conn.close(); f(); };
  conn.on('binario', (b) => link.onFast(b));
  conn.on('ctl', ({ dato }) => link.takeCtl(dato, false));
  conn.on('cerrada', end);
  await conn.ask({ t: 'entrar', sala: code }, 'dentro');
  link.local.start();
  let since = 0;
  conn.on('cierre', () => {
    since ||= Date.now();
    if (Date.now() - since > RETRY_MS) return end();
    setTimeout(async () => {
      if (conn.closed) return;
      try {
        await conn.connect();
        await conn.ask({ t: 'entrar', sala: code }, 'dentro');
        since = 0;
        link.onBack();
        link.local.start();
      } catch { if (conn.open) conn.ws.close(); }
    }, 1500);
  });
  return link;
}
