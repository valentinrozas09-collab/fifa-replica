// Canchas propias de Tejo FC, armadas con el mismo formato JSON que se puede importar.

function build(o) {
  const { w, h, goal, depth = 34, margin = 62, circle = 72, corner = 0, cut = false, bow = 0 } = o;
  const W = w + margin;
  const H = h + margin + (o.extraTop ?? 0);
  const v = [];
  const segments = [];
  const at = (x, y) => v.push({ x, y }) - 1;
  const seg = (a, b, trait, curve) => segments.push({ v0: a, v1: b, trait, ...(curve ? { curve } : {}) });

  // Contorno que solo frena a la pelota. Se arma medio lado y se espeja.
  for (const kx of [-1, 1]) {
    for (const ky of [-1, 1]) {
      const post = at(kx * w, ky * goal);
      const side = at(kx * w, ky * (h - corner));
      seg(post, side, 'linea');
      if (corner) {
        const top = at(kx * (w - corner), ky * h);
        seg(side, top, 'linea', cut ? 0 : 90 * kx * ky);
      }
    }
  }
  for (const ky of [-1, 1]) {
    const a = at(-(w - corner), ky * h);
    const b = at(w - corner, ky * h);
    seg(a, b, 'linea', bow * -ky);
  }
  // Redes
  for (const kx of [-1, 1]) {
    const p0 = at(kx * w, -goal);
    const n0 = at(kx * (w + depth), -goal + 14);
    const n1 = at(kx * (w + depth), goal - 14);
    const p1 = at(kx * w, goal);
    seg(p0, n0, 'red', 45 * kx);
    seg(n0, n1, 'red');
    seg(n1, p1, 'red', 45 * kx);
  }
  // Barreras de saque: mitad de cancha y círculo central.
  const t = at(0, -H), ct = at(0, -circle), cb = at(0, circle), b = at(0, H);
  seg(t, ct, 'barrera');
  seg(cb, b, 'barrera');
  segments.push({ v0: ct, v1: cb, curve: -180, vis: false, cGroup: ['redKO'], cMask: ['red', 'blue'], bCoef: 0.1 });
  segments.push({ v0: ct, v1: cb, curve: 180, vis: false, cGroup: ['blueKO'], cMask: ['red', 'blue'], bCoef: 0.1 });

  const posts = [];
  for (const kx of [-1, 1]) for (const ky of [-1, 1]) posts.push({ pos: [kx * w, ky * goal], trait: 'poste' });

  return {
    name: o.name,
    width: W,
    height: H,
    spawnDistance: Math.round(w * 0.46),
    bg: { type: o.floor, circle },
    traits: {
      linea: { bCoef: 1, cMask: ['ball'] },
      red: { bCoef: 0.1, cMask: ['ball', 'red', 'blue'] },
      barrera: { bCoef: 0.1, vis: false, cGroup: ['redKO', 'blueKO'], cMask: ['red', 'blue'] },
      poste: { radius: 8, invMass: 0, bCoef: 0.5, kind: 'poste' },
      farol: { radius: 20, invMass: 0, bCoef: 2.2, kind: 'farol' },
    },
    vertexes: v,
    segments,
    goals: [
      { p0: [-w, -goal], p1: [-w, goal], team: 'red' },
      { p0: [w, -goal], p1: [w, goal], team: 'blue' },
    ],
    planes: [
      { normal: [0, 1], dist: -H, bCoef: 0.1 },
      { normal: [0, -1], dist: -H, bCoef: 0.1 },
      { normal: [1, 0], dist: -W, bCoef: 0.1 },
      { normal: [-1, 0], dist: -W, bCoef: 0.1 },
    ],
    discs: [...posts, ...(o.discs ?? [])],
  };
}

export const STADIUMS = [
  { id: 'patio', hint: 'Chica, para 1 o 2 por lado', data: build({ name: 'El Patio', w: 330, h: 165, goal: 56, corner: 44, circle: 60, floor: 'patio' }) },
  { id: 'club', hint: 'La clásica del club, 3 por lado', data: build({ name: 'Club Social', w: 440, h: 210, goal: 66, floor: 'parquet' }) },
  { id: 'ochava', hint: 'Esquinas en diagonal: el rebote sale al medio', data: build({ name: 'La Ochava', w: 480, h: 235, goal: 72, corner: 105, cut: true, circle: 80, floor: 'baldosa' }) },
  { id: 'anfiteatro', hint: 'Laterales curvos, sin rincones', data: build({ name: 'El Anfiteatro', w: 460, h: 185, goal: 68, bow: 34, extraTop: 72, circle: 76, floor: 'piedra' }) },
  {
    id: 'faroles', hint: 'Grande, con cuatro faroles que devuelven fuerte',
    data: build({
      name: 'Plaza Faroles', w: 560, h: 270, goal: 80, corner: 60, circle: 84, floor: 'plaza',
      discs: [[-230, -130], [230, -130], [-230, 130], [230, 130]].map((pos) => ({ pos, trait: 'farol' })),
    }),
  },
];

export const stadiumById = (id) => STADIUMS.find((s) => s.id === id) ?? STADIUMS[0];
