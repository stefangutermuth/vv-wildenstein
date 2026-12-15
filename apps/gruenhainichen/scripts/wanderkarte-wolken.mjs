/**
 * Schneidet die Wolken für die Wanderkarte im Wolken-Look frei.
 *
 * Die Vorlagen sind zwei KI-Bilder (ChatGPT, Dezember 2026): Wolken auf
 * reinem Schwarz, abgelegt in scripts/vorlagen/. Aus der Helligkeit wird die
 * Deckkraft errechnet, die Farbe wird entsprechend aufgehellt, damit die
 * Wolke über jedem Untergrund stimmt.
 *
 * Aufruf (aus apps/gruenhainichen):
 *   node scripts/wanderkarte-wolken.mjs
 *   node scripts/wanderkarte-wolken.mjs <haufenwolken.png> <schleierwolken.png>
 *
 * Ergebnis: public/images/wanderkarte/wolke-1.webp … wolke-6.webp und
 * src/data/wanderrouten/wolken.json mit den Maßen.
 */
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';

const [haufen = 'scripts/vorlagen/wolken-haufen.webp', schleier = 'scripts/vorlagen/wolken-schleier.webp'] = process.argv.slice(2);
const ZIEL = path.resolve('public/images/wanderkarte');
const DATEN = path.resolve('src/data/wanderrouten/wolken.json');
const RAND = 20;

/** Zusammenhängende Bereiche einer Achse, in denen etwas heller als Schwarz ist. */
function bereiche(belegt, mindestLuecke = 14) {
  const aus = [];
  let start = -1, leer = 0;
  for (let i = 0; i <= belegt.length; i++) {
    const voll = i < belegt.length && belegt[i] > 1;
    if (voll) { if (start < 0) start = i; leer = 0; }
    else if (start >= 0 && (++leer > mindestLuecke || i === belegt.length)) { aus.push([start, i - leer]); start = -1; leer = 0; }
  }
  return aus;
}

async function schneide(datei, art) {
  const { data, info } = await sharp(datei).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const hell = (x, y) => { const q = (y * W + x) * 3; return Math.max(data[q], data[q + 1], data[q + 2]); };
  const spalten = new Array(W).fill(0), zeilen = new Array(H).fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (hell(x, y) > 12) { spalten[x]++; zeilen[y]++; }
  const teile = [];
  for (const [y0, y1] of bereiche(zeilen)) {
    /* Je Zeilenband die Spalten neu bestimmen, die Wolken stehen nicht exakt im Raster. */
    const sp = new Array(W).fill(0);
    for (let y = y0; y <= y1; y++) for (let x = 0; x < W; x++) if (hell(x, y) > 12) sp[x]++;
    for (const [x0, x1] of bereiche(sp)) {
      if (x1 - x0 < 120 || y1 - y0 < 120) continue;
      const l = Math.max(0, x0 - RAND), o = Math.max(0, y0 - RAND);
      const r = Math.min(W - 1, x1 + RAND), u = Math.min(H - 1, y1 + RAND);
      const w = r - l + 1, h = u - o + 1, rgba = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const q = ((o + y) * W + l + x) * 3, z = (y * w + x) * 4;
        const v = Math.max(data[q], data[q + 1], data[q + 2]) / 255;
        /* Deckkraft aus der Helligkeit: helle Wolkenkörper fast deckend,
           Schatten und Fasern durchscheinend. Zum Rand des Ausschnitts hin
           läuft sie auf null, damit nie eine Kante stehen bleibt. */
        let a = Math.max(0, (v - 0.025) / 0.975) ** (art === 'schleier' ? 0.8 : 0.6);
        const kante = Math.min(x, y, w - 1 - x, h - 1 - y) / RAND;
        a *= Math.min(1, kante);
        const f = a > 0.001 ? 1 / Math.max(a, v) : 0;
        rgba[z] = Math.min(255, data[q] * f * 1.02);
        rgba[z + 1] = Math.min(255, data[q + 1] * f * 1.02);
        rgba[z + 2] = Math.min(255, data[q + 2] * f * 1.03);
        rgba[z + 3] = Math.round(a * 255);
      }
      teile.push({ rgba, w, h, art });
    }
  }
  return teile;
}

await fs.mkdir(ZIEL, { recursive: true });
const alle = [...await schneide(haufen, 'haufen'), ...await schneide(schleier, 'schleier')];
const liste = [];
for (const [i, t] of alle.entries()) {
  const name = `wolke-${i + 1}.webp`;
  /* Schleierwolken sind weich und werden zusätzlich weichgezeichnet: kleiner reicht. */
  const breite = t.art === 'schleier' ? Math.min(t.w, 640) : t.w;
  const hoehe = Math.round((t.h * breite) / t.w);
  const bild = await sharp(t.rgba, { raw: { width: t.w, height: t.h, channels: 4 } })
    .resize(breite, hoehe)
    .webp(t.art === 'schleier' ? { quality: 66, alphaQuality: 70, effort: 6 } : { quality: 80, alphaQuality: 82, effort: 6 }).toBuffer();
  await fs.writeFile(path.join(ZIEL, name), bild);
  liste.push({ datei: `/images/wanderkarte/${name}`, breite, hoehe, art: t.art });
  console.log(name, `${breite}×${hoehe}`, t.art, `${Math.round(bild.length / 1024)} KB`);
}
await fs.writeFile(DATEN, JSON.stringify(liste, null, 2) + '\n');
