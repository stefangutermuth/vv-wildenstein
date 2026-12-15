/**
 * Erzeugt die Bilder für die Wanderkarte im Wolken-Look
 * (/tourismus/wandern/karte-wolken/):
 *
 *   public/images/wanderkarte/luftbild-innen-4096.webp   Gemeindegebiet, groß
 *   public/images/wanderkarte/luftbild-innen-2048.webp   dasselbe für Telefone
 *   public/images/wanderkarte/luftbild-aussen.webp       Umland, gröber
 *   public/images/wanderkarte/relief.webp                Schummerung als Überlagerung
 *   src/data/wanderrouten/luftbild.json                  Ecken der Bilder
 *
 * Quellen: Luftbild DOP20 des GeoSN (dl-de/by-2-0) über den WMS des
 * Freistaats, Höhen aus den Terrarium-Kacheln (Mapzen, AWS Open Data).
 * Die Bilder liegen danach auf dem eigenen Server, der Hero der Karte
 * lädt also nichts von fremden Diensten.
 *
 * Aufruf (aus apps/gruenhainichen):  node scripts/wanderkarte-luftbild.mjs
 */
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';

const ZIEL = path.resolve('public/images/wanderkarte');
const DATEN = path.resolve('src/data/wanderrouten/luftbild.json');
const WMS = 'https://geodienste.sachsen.de/wms_geosn_dop-rgb/guest';
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';

/* Ausschnitte als [West, Süd, Ost, Nord]. Innen deckt alle Routen mit Rand,
   außen das, was ein hochkant gehaltenes Telefon darüber und darunter zeigt. */
const INNEN = [13.060, 50.728, 13.235, 50.808];
/* Norden endet bei 50,860: Darüber beginnt ein Bildflug aus einem anderen Jahr,
   die Naht wäre als Kante zu sehen. */
const AUSSEN = [12.950, 50.630, 13.345, 50.860];
const INNEN_BREITE = 4096;
const AUSSEN_BREITE = 2048;
const RELIEF_BREITE = 768; // weich gezeichnet, mehr Pixel bringen nichts

const R = 6378137;
const mx = (lon) => (R * lon * Math.PI) / 180;
const my = (lat) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

async function hole(url, versuche = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const typ = r.headers.get('content-type') ?? '';
      const puffer = Buffer.from(await r.arrayBuffer());
      if (!typ.startsWith('image/')) throw new Error(`kein Bild (${typ}): ${puffer.subarray(0, 200).toString()}`);
      return puffer;
    } catch (e) {
      if (i >= versuche) throw e;
      await new Promise((ok) => setTimeout(ok, 1500 * i));
    }
  }
}

/** Luftbild für einen Ausschnitt, in Stücken von höchstens 2048 px geholt. */
async function luftbild([w, s, o, n], breite) {
  const x0 = mx(w), x1 = mx(o), y0 = my(s), y1 = my(n);
  const hoehe = Math.round((breite * (y1 - y0)) / (x1 - x0));
  const nx = Math.ceil(breite / 2048), ny = Math.ceil(hoehe / 2048);
  const teile = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const px0 = Math.round((i * breite) / nx), px1 = Math.round(((i + 1) * breite) / nx);
      const py0 = Math.round((j * hoehe) / ny), py1 = Math.round(((j + 1) * hoehe) / ny);
      const bx0 = x0 + ((x1 - x0) * px0) / breite, bx1 = x0 + ((x1 - x0) * px1) / breite;
      const by1 = y1 - ((y1 - y0) * py0) / hoehe, by0 = y1 - ((y1 - y0) * py1) / hoehe;
      const url = `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=sn_dop_020&STYLES=&CRS=EPSG:3857`
        + `&BBOX=${bx0},${by0},${bx1},${by1}&WIDTH=${px1 - px0}&HEIGHT=${py1 - py0}&FORMAT=image/jpeg`;
      teile.push(hole(url).then((input) => ({ input, left: px0, top: py0 })));
    }
  }
  const fertig = await Promise.all(teile);
  const bild = await sharp({ create: { width: breite, height: hoehe, channels: 3, background: '#1A3D27' } })
    .composite(fertig).png({ compressionLevel: 1 }).toBuffer();
  return { bild, breite, hoehe };
}

/** Schummerung aus den Höhenkacheln: dunkle Schatten und helle Lichter mit Alpha. */
async function relief([w, s, o, n], breite) {
  const z = 12, kachel = 256, welt = kachel * 2 ** z;
  const px = (lon) => ((lon + 180) / 360) * welt;
  const py = (lat) => (0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)) * welt;
  const tx0 = Math.floor(px(w) / kachel), tx1 = Math.floor(px(o) / kachel);
  const ty0 = Math.floor(py(n) / kachel), ty1 = Math.floor(py(s) / kachel);
  const W = (tx1 - tx0 + 1) * kachel, H = (ty1 - ty0 + 1) * kachel;
  const hoehen = new Float32Array(W * H);
  await Promise.all(Array.from({ length: (tx1 - tx0 + 1) * (ty1 - ty0 + 1) }, async (_, k) => {
    const tx = tx0 + (k % (tx1 - tx0 + 1)), ty = ty0 + Math.floor(k / (tx1 - tx0 + 1));
    const { data } = await sharp(await hole(`${DEM}/${z}/${tx}/${ty}.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let y = 0; y < kachel; y++) {
      for (let x = 0; x < kachel; x++) {
        const q = (y * kachel + x) * 3;
        hoehen[((ty - ty0) * kachel + y) * W + (tx - tx0) * kachel + x] = data[q] * 256 + data[q + 1] + data[q + 2] / 256 - 32768;
      }
    }
  }));
  /* Leicht glätten, damit ganzzahlige Höhen keine Treppen werfen. */
  const weich = (quelle) => {
    const k = [1, 4, 6, 4, 1], tmp = new Float32Array(W * H), aus = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let a = 0; for (let i = -2; i <= 2; i++) a += quelle[y * W + Math.min(W - 1, Math.max(0, x + i))] * k[i + 2];
      tmp[y * W + x] = a / 16;
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let a = 0; for (let i = -2; i <= 2; i++) a += tmp[Math.min(H - 1, Math.max(0, y + i)) * W + x] * k[i + 2];
      aus[y * W + x] = a / 16;
    }
    return aus;
  };
  /* Kräftig glätten: Die Höhendaten enthalten Baumkronen, ohne Glättung
     wirkt der Wald wie Kopfsteinpflaster. Übrig bleiben Täler und Rücken. */
  let h = hoehen;
  for (let i = 0; i < 9; i++) h = weich(h);
  const meter = (40075016.686 * Math.cos(((s + n) / 2) * Math.PI / 180)) / welt;
  const ueberhoehung = 2.4;
  const licht = (azimut, hoehe) => {
    const a = ((360 - azimut + 90) * Math.PI) / 180, e = (hoehe * Math.PI) / 180;
    return [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
  };
  const lichter = [[licht(315, 42), 0.75], [licht(250, 55), 0.25]];
  const eben = lichter.reduce((sum, [l, g]) => sum + l[2] * g, 0);
  const rgba = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const xm = Math.max(0, x - 1), xp = Math.min(W - 1, x + 1), ym = Math.max(0, y - 1), yp = Math.min(H - 1, y + 1);
    const dzdx = ((h[y * W + xp] - h[y * W + xm]) / ((xp - xm) * meter)) * ueberhoehung;
    const dzdy = ((h[ym * W + x] - h[yp * W + x]) / ((yp - ym) * meter)) * ueberhoehung; // Norden ist oben
    const len = Math.hypot(dzdx, dzdy, 1);
    const nrm = [-dzdx / len, -dzdy / len, 1 / len];
    const hell = lichter.reduce((sum, [l, g]) => sum + Math.max(0, nrm[0] * l[0] + nrm[1] * l[1] + nrm[2] * l[2]) * g, 0);
    const d = hell - eben, q = (y * W + x) * 4;
    if (d < 0) {
      rgba[q] = 9; rgba[q + 1] = 24; rgba[q + 2] = 20;
      rgba[q + 3] = Math.round(Math.min(1, -d / eben) ** 0.85 * 0.62 * 255);
    } else {
      rgba[q] = 255; rgba[q + 1] = 238; rgba[q + 2] = 200;
      rgba[q + 3] = Math.round(Math.min(1, d / (1 - eben)) * 0.24 * 255);
    }
  }
  const links = Math.round(px(w) - tx0 * kachel), oben = Math.round(py(n) - ty0 * kachel);
  const bw = Math.round(px(o) - px(w)), bh = Math.round(py(s) - py(n));
  const hoehe = Math.round((breite * bh) / bw);
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } })
    .extract({ left: links, top: oben, width: bw, height: bh })
    .resize(breite, hoehe, { kernel: 'cubic' })
    .webp({ quality: 62, alphaQuality: 75, effort: 6 })
    .toBuffer();
}

const ecken = ([w, s, o, n]) => [[w, n], [o, n], [o, s], [w, s]];
const kb = (n) => `${Math.round(n / 1024)} KB`;

await fs.mkdir(ZIEL, { recursive: true });
console.log('Luftbild innen …');
const innen = await luftbild(INNEN, INNEN_BREITE);
const innenGross = await sharp(innen.bild).webp({ quality: 74, effort: 6 }).toBuffer();
const innenKlein = await sharp(innen.bild).resize(2048).webp({ quality: 72, effort: 6 }).toBuffer();
console.log('Luftbild außen …');
const aussen = await luftbild(AUSSEN, AUSSEN_BREITE);
const aussenBild = await sharp(aussen.bild).webp({ quality: 66, effort: 6 }).toBuffer();
console.log('Relief …');
const reliefBild = await relief(AUSSEN, RELIEF_BREITE);

await fs.writeFile(path.join(ZIEL, 'luftbild-innen-4096.webp'), innenGross);
await fs.writeFile(path.join(ZIEL, 'luftbild-innen-2048.webp'), innenKlein);
await fs.writeFile(path.join(ZIEL, 'luftbild-aussen.webp'), aussenBild);
await fs.writeFile(path.join(ZIEL, 'relief.webp'), reliefBild);
await fs.writeFile(DATEN, JSON.stringify({
  hinweis: 'Erzeugt von scripts/wanderkarte-luftbild.mjs, nicht von Hand ändern.',
  innen: { grenzen: INNEN, ecken: ecken(INNEN), breite: innen.breite, hoehe: innen.hoehe },
  aussen: { grenzen: AUSSEN, ecken: ecken(AUSSEN), breite: aussen.breite, hoehe: aussen.hoehe },
}, null, 2) + '\n');
console.log(`innen ${innen.breite}×${innen.hoehe}: ${kb(innenGross.length)} / klein ${kb(innenKlein.length)}`);
console.log(`außen ${aussen.breite}×${aussen.hoehe}: ${kb(aussenBild.length)} · Relief ${kb(reliefBild.length)}`);
