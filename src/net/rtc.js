// Señalización por WebSocket y conexión directa por WebRTC (sección 6).
// El servidor solo presenta a las partes: los datos del partido no pasan por él.

/** Envuelve dos DataChannel: "rapido" (sin orden ni reenvío) y "control" (confiable). */
class Link {
  constructor(pc) {
    this.pc = pc;
    this.onFast = this.onCtl = this.onClose = () => {};
    this.done = false;
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.end();
    });
  }
  attach(ch) {
    ch.binaryType = 'arraybuffer';
    if (ch.label === 'rapido') {
      this.fast = ch;
      ch.onmessage = (e) => this.onFast(e.data);
    } else {
      this.ctl = ch;
      ch.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        this.onCtl(m);
      };
      ch.onclose = () => this.end();
    }
  }
  sendFast(buf) {
    // Con el buffer cargado es mejor perder un snapshot que llegar tarde con todos.
    if (this.fast?.readyState === 'open' && this.fast.bufferedAmount < 16384) this.fast.send(buf);
  }
  sendCtl(m) { if (this.ctl?.readyState === 'open') this.ctl.send(JSON.stringify(m)); }
  end() {
    if (this.done) return;
    this.done = true;
    this.pc.close();
    this.onClose();
  }
  close() { this.done = true; this.pc.close(); }
}

export class Signaling {
  constructor(url) {
    this.url = url;
    this.handlers = {};
    this.ice = [];
  }
  on(t, fn) { this.handlers[t] = fn; return this; }
  connect() {
    return new Promise((ok, bad) => {
      const ws = (this.ws = new WebSocket(this.url));
      const to = setTimeout(() => { bad(new Error('El servidor de salas no responde.')); ws.close(); }, 75000); // un servidor gratuito dormido tarda cerca de un minuto en despertar
      ws.onerror = () => { clearTimeout(to); bad(new Error('No se pudo conectar con el servidor de salas.')); };
      ws.onclose = () => { clearTimeout(to); this.handlers.cierre?.(); };
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'config') { clearTimeout(to); this.ice = m.ice; ok(this); }
        this.handlers[m.t]?.(m);
      };
    });
  }
  send(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }
  close() { this.closed = true; this.handlers = {}; this.ws?.close(); }
}

/** Mantiene anunciada la sala: late para que el servidor no se duerma y, si se corta, la vuelve a publicar. */
export function keepRoom(sig, announce, onState = () => {}) {
  let wait = 1000;
  let lost = false;
  const beat = setInterval(() => (sig.closed ? clearInterval(beat) : sig.send({ t: 'latido' })), 240000);
  sig.on('creada', () => {
    wait = 1000;
    if (lost) onState(true);
    lost = false;
  });
  sig.on('error', () => sig.ws.close()); // código todavía ocupado: se reintenta
  sig.on('cierre', () => {
    if (!lost) onState(false);
    lost = true;
    setTimeout(() => { if (!sig.closed) sig.connect().then(() => sig.send(announce()), () => {}); }, wait);
    wait = Math.min(15000, wait * 2);
  });
}

/** Guarda candidatos ICE que llegan antes que la descripción remota. */
function iceInbox(pc) {
  let queue = [];
  return {
    async remote(desc) {
      await pc.setRemoteDescription(desc);
      for (const c of queue) await pc.addIceCandidate(c).catch(() => {});
      queue = null;
    },
    async add(c) { if (queue) queue.push(c); else await pc.addIceCandidate(c).catch(() => {}); },
  };
}

/** Lado anfitrión: acepta a cada visitante que manda el servidor. */
export function acceptPeers(sig, onLink) {
  const peers = new Map();
  sig.on('entra', async ({ id }) => {
    const pc = new RTCPeerConnection({ iceServers: sig.ice });
    const link = new Link(pc);
    peers.set(id, iceInbox(pc));
    link.attach(pc.createDataChannel('control'));
    link.attach(pc.createDataChannel('rapido', { ordered: false, maxRetransmits: 0 }));
    pc.onicecandidate = (e) => e.candidate && sig.send({ t: 'senal', para: id, dato: { ice: e.candidate.toJSON() } });
    onLink(link);
    await pc.setLocalDescription(await pc.createOffer());
    sig.send({ t: 'senal', para: id, dato: { sdp: { type: 'offer', sdp: pc.localDescription.sdp } } });
  });
  sig.on('senal', async ({ de, dato }) => {
    const box = peers.get(de);
    if (!box) return;
    if (dato.sdp) await box.remote(dato.sdp).catch(() => {});
    else if (dato.ice) await box.add(dato.ice);
  });
}

/** Lado visitante: entra a una sala y espera los dos canales abiertos. */
export function joinRoom(sig, room) {
  return new Promise((ok, bad) => {
    const pc = new RTCPeerConnection({ iceServers: sig.ice });
    const link = new Link(pc);
    const box = iceInbox(pc);
    const fail = (msg) => { clearTimeout(to); link.close(); bad(new Error(msg)); };
    const to = setTimeout(() => fail('No se logró la conexión directa. Puede hacer falta un servidor TURN.'), 20000);
    pc.onicecandidate = (e) => e.candidate && sig.send({ t: 'senal', dato: { ice: e.candidate.toJSON() } });
    pc.ondatachannel = ({ channel }) => {
      link.attach(channel);
      const check = () => {
        if (link.fast?.readyState === 'open' && link.ctl?.readyState === 'open') { clearTimeout(to); ok(link); }
      };
      channel.onopen = check;
      check();
    };
    sig.on('senal', async ({ dato }) => {
      if (dato.sdp) {
        await box.remote(dato.sdp);
        await pc.setLocalDescription(await pc.createAnswer());
        sig.send({ t: 'senal', dato: { sdp: { type: 'answer', sdp: pc.localDescription.sdp } } });
      } else if (dato.ice) await box.add(dato.ice);
    });
    sig.on('error', (m) => fail(m.motivo));
    sig.send({ t: 'entrar', sala: room });
  });
}
