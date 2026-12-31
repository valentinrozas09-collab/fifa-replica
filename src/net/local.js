// Atajo para jugadores en la misma red: un canal directo que no sale a internet.
//
// Privacidad. Una conexión directa común le muestra a cada parte la IP de internet de la otra.
// Acá no, por tres razones:
//  1. No se usa ningún servidor STUN/TURN, así que el navegador no averigua su IP pública.
//  2. Solo se mandan y se aceptan direcciones ocultas ("<uuid>.local", mDNS), que únicamente
//     se pueden resolver dentro de la misma red.
//  3. No se intercambia el SDP del navegador: viajan cinco campos validados y cada lado rearma
//     el resto. Aceptar una dirección ajena haría que el navegador le escribiera y se delatara.
// Si no se puede (redes distintas, wifi que aísla equipos), el partido sigue por el servidor.
const FIELD = {
  ufrag: /^[A-Za-z0-9+/]{4,256}$/,
  pwd: /^[A-Za-z0-9+/]{22,256}$/,
  huella: /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/,
};
const HOST = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.local$/i;
const QUIET_MS = 1000; // sin recibir nada por el atajo, se vuelve al servidor
const GATHER_MS = 2000;
const GIVE_UP_MS = 15000;

/** Extrae de un SDP lo mínimo para conectarse. Todo lo que no sea ".local" queda afuera. */
export function pack(sdp) {
  const one = (re) => sdp.match(re)?.[1];
  const dirs = [];
  for (const [, comp, proto, host, port, typ] of sdp.matchAll(/^a=candidate:\S+ (\d+) (\S+) \d+ (\S+) (\d+) typ (\w+)/gm)) {
    if (comp === '1' && proto.toLowerCase() === 'udp' && typ === 'host' && HOST.test(host)) dirs.push([host, +port]);
  }
  return { ufrag: one(/^a=ice-ufrag:(\S+)/m), pwd: one(/^a=ice-pwd:(\S+)/m), huella: one(/^a=fingerprint:sha-256 (\S+)/mi)?.toUpperCase(), dirs: dirs.slice(0, 6) };
}

/** Rearma un SDP a partir de datos ajenos. Devuelve null si algo no cumple el formato. */
export function unpack(m, setup) {
  if (!m || typeof m !== 'object') return null;
  for (const [k, re] of Object.entries(FIELD)) if (typeof m[k] !== 'string' || !re.test(m[k])) return null;
  if (!Array.isArray(m.dirs) || !m.dirs.length || m.dirs.length > 6) return null;
  for (const d of m.dirs) {
    if (!Array.isArray(d) || typeof d[0] !== 'string' || !HOST.test(d[0]) || !Number.isInteger(d[1]) || d[1] < 1 || d[1] > 65535) return null;
  }
  return [
    'v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:0',
    `a=ice-ufrag:${m.ufrag}`, `a=ice-pwd:${m.pwd}`, `a=fingerprint:sha-256 ${m.huella}`, `a=setup:${setup}`,
    'a=sctp-port:5000', 'a=max-message-size:65536',
    ...m.dirs.map(([h, p], i) => `a=candidate:${i + 1} 1 udp ${2113937151 - i} ${h} ${p} typ host`),
    'a=end-of-candidates', '',
  ].join('\r\n');
}

const gathered = (pc) => new Promise((ok) => {
  const done = () => pc.iceGatheringState === 'complete' && ok();
  pc.addEventListener('icegatheringstatechange', done);
  setTimeout(ok, GATHER_MS);
  done();
});

/** Un extremo del atajo. `send` manda la presentación por el servidor; `onData` recibe el partido. */
export class LocalPath {
  constructor(send, onData) { Object.assign(this, { send, onData, heard: -Infinity }); }

  /** ¿Está abierto y del otro lado siguen llegando datos? */
  get up() { return this.dc?.readyState === 'open' && performance.now() - this.heard < QUIET_MS; }

  open() {
    this.close();
    if (!globalThis.RTCPeerConnection) return false;
    const pc = (this.pc = new RTCPeerConnection({ iceServers: [] }));
    // Canal acordado de antemano: sin orden ni reenvíos, un dato viejo no sirve.
    const dc = (this.dc = pc.createDataChannel('partido', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 }));
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => { if (dc === this.dc) this.heard = performance.now(); };
    dc.onmessage = ({ data }) => {
      if (dc !== this.dc || !(data instanceof ArrayBuffer)) return;
      this.heard = performance.now();
      this.onData(data);
    };
    setTimeout(() => { if (pc === this.pc && dc.readyState !== 'open') this.close(); }, GIVE_UP_MS);
    return true;
  }

  /** El invitado propone. */
  async start() {
    try {
      if (!this.open()) return;
      const { pc } = this;
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (pc !== this.pc) return;
      const m = pack(pc.localDescription.sdp);
      m.dirs.length ? this.send({ t: 'atajo', ...m }) : this.close(); // el navegador no oculta la dirección: no se usa
    } catch { this.close(); }
  }

  /** Llega la propuesta (anfitrión) o la respuesta (invitado). */
  async receive(m, isHost) {
    try {
      const sdp = unpack(m, isHost ? 'actpass' : 'passive');
      if (!sdp) return;
      if (!isHost) return void (this.pc?.signalingState === 'have-local-offer' && await this.pc.setRemoteDescription({ type: 'answer', sdp }));
      if (!this.open()) return;
      const { pc } = this;
      await pc.setRemoteDescription({ type: 'offer', sdp });
      // Quien contesta espera (passive): el rol tiene que coincidir con lo que rearma el invitado.
      const answer = await pc.createAnswer();
      await pc.setLocalDescription({ type: 'answer', sdp: answer.sdp.replace(/a=setup:\w+/, 'a=setup:passive') });
      await gathered(pc);
      if (pc !== this.pc) return;
      const mine = pack(pc.localDescription.sdp);
      mine.dirs.length ? this.send({ t: 'atajo', ...mine }) : this.close();
    } catch { this.close(); }
  }

  /** Devuelve false si hay que usar el servidor. */
  sendFast(buf) {
    if (!this.up) {
      // Un dato de prueba mantiene la posibilidad de retomar el atajo si vuelve a andar.
      if (this.dc?.readyState === 'open' && this.dc.bufferedAmount < 4096) try { this.dc.send(buf); } catch { /* se usa el servidor */ }
      return false;
    }
    try { if (this.dc.bufferedAmount < 16384) this.dc.send(buf); return true; } catch { return false; }
  }

  close() { this.pc?.close(); this.pc = this.dc = null; this.heard = -Infinity; }
}
