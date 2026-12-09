/**
 * Verkleinerte Bildfassungen, beim Bauen erzeugt.
 *
 * Warum: Plakate und Fotos kamen in Originalgröße auf die Seite. Ein Plakat
 * als PNG wog bis 3,2 MB, dargestellt wird es 280 px breit. Die Startseite zog
 * so rund 58 MB Bilder nach, auf dem Telefon stand alles andere dahinter an
 * (auch das Skript und der Index der Suche).
 *
 * Was hier passiert: `kleinesBild(adresse)` lädt das Bild beim Bauen einmal,
 * legt WebP-Fassungen in festen Breiten ab und gibt `src`, `srcset` und eine
 * winzige Fassung (`winzig`, als data-Adresse) für unscharfe Hintergründe
 * zurück. Die Fassungen liegen im Zwischenspeicher `.bild-cache/` (in der
 * GitHub-Action gesichert wie `.wp-cache/`) und werden nach `dist/_bilder/`
 * kopiert.
 *
 * Quellen: Uploads aus WordPress (cms.vv-wildenstein.com) und eigene Bilder
 * unter `public/images/`.
 *
 * Geht irgendetwas schief (Server nicht erreichbar, kaputte Datei, sharp
 * fehlt), kommt die Originaladresse zurück und der Bau läuft weiter. In der
 * Entwicklung (`astro dev`) wird nichts verkleinert.
 */
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Feste Breiten. Jedes Bild bekommt alle, die kleiner sind als das Original. */
const BREITEN = [240, 480, 640, 960, 1600];
/** Größte Fassung, die überhaupt erzeugt wird. */
const GROESSTE = 1600;
const QUALITAET = 74;
/** Ändern sich Breiten oder Qualität, werden alle Fassungen neu erzeugt. */
const STAND = `${BREITEN.join('-')}q${QUALITAET}`;

const CACHE = path.resolve('.bild-cache');
const ZIEL = path.resolve('dist', '_bilder');
const ADRESSE = '/_bilder/';

/** Von diesen Servern dürfen Bilder geholt werden (nur der Upload-Ordner). */
const SERVER = new Set(['cms.vv-wildenstein.com', 'vv-wildenstein.com', 'www.vv-wildenstein.com']);

const TAG = 24 * 60 * 60 * 1000;
/** So lange gilt eine Prüfung gegen den Server, bevor wieder nachgefragt wird. */
const PRUEFEN_NACH = TAG;
/** Fassungen, die so lange niemand benutzt hat, werden entfernt. */
const AUFRAEUMEN_NACH = 45 * TAG;

const AKTIV = import.meta.env.PROD && process.env.GRH_BILDER !== '0';

export interface Bild {
  /** Adresse für `src`. Verkleinert, sonst das Original. */
  src: string;
  /** Alle Fassungen bis `max` für `srcset`. Fehlt, wenn nicht verkleinert. */
  srcset?: string;
  /** Winzige Fassung als data-Adresse, für unscharfe Hintergründe
   *  (in der Entwicklung das Original, sonst nur bei verkleinerten Bildern). */
  winzig?: string;
  /** Maße des Originals (für `width`/`height`, verhindert Springen beim Laden). */
  breite?: number;
  hoehe?: number;
  /** Wurde verkleinert? */
  klein: boolean;
}

export interface BildWunsch {
  /** Größte Breite im `srcset` (Standard 960). */
  max?: number;
  /** Breite für `src`, wenn der Browser kein `srcset` liest (Standard: die größte). */
  standard?: number;
}

interface Meta {
  stand: string;
  quelle: string;
  version: string;
  geprueft: number;
  benutzt: number;
  breite: number;
  hoehe: number;
  varianten: number[];
  winzig: string;
}

const zaehler = { klein: 0, neu: 0, original: 0 };
let gemeldet = false;
function meldeAmEnde(): void {
  if (gemeldet) return;
  gemeldet = true;
  process.on('exit', () => {
    console.log(`[bild] ${zaehler.klein} Bilder verkleinert ausgeliefert (${zaehler.neu} neu erzeugt), ${zaehler.original} im Original.`);
  });
}

const sha = (text: string | Buffer, laenge: number) =>
  crypto.createHash('sha1').update(text).digest('hex').slice(0, laenge);

/* --- Höchstens vier Bilder gleichzeitig holen und umrechnen --------------- */
let laufend = 0;
const wartend: Array<() => void> = [];
async function mitPlatz<T>(arbeit: () => Promise<T>): Promise<T> {
  if (laufend >= 4) await new Promise<void>((weiter) => wartend.push(weiter));
  laufend++;
  try {
    return await arbeit();
  } finally {
    laufend--;
    wartend.shift()?.();
  }
}

/* --- Netz: nach vier Fehlschlägen in Folge für diesen Bau aufgeben -------- */
let netzFehler = 0;
const netzAus = () => netzFehler >= 4;

async function hole(adresse: string, kopfNur: boolean): Promise<{ version: string; daten?: Buffer } | null> {
  if (netzAus()) return null;
  const abbruch = new AbortController();
  // Großzügig: Der Bau bei GitHub holt von cms.vv-wildenstein.com nur mit wenigen
  // hundert KB/s. Mit 30 s blieb am 09.12.2026 ein 3,2-MB-Plakat im Original.
  const wecker = setTimeout(() => abbruch.abort(), kopfNur ? 15000 : 120000);
  try {
    const res = await fetch(adresse, { method: kopfNur ? 'HEAD' : 'GET', signal: abbruch.signal });
    if (!res.ok) {
      // Der Server antwortet, nur dieses Bild fehlt: kein Netzfehler.
      netzFehler = 0;
      return null;
    }
    const version = sha(
      [res.headers.get('last-modified'), res.headers.get('content-length'), res.headers.get('etag')].join('|'),
      6,
    );
    const daten = kopfNur ? undefined : Buffer.from(await res.arrayBuffer());
    netzFehler = 0;
    return { version, daten };
  } catch {
    netzFehler++;
    if (netzAus()) console.warn('[bild] Server nicht erreichbar, weitere Bilder bleiben im Original oder kommen aus dem Zwischenspeicher.');
    return null;
  } finally {
    clearTimeout(wecker);
  }
}

/* --- Zwischenspeicher ------------------------------------------------------ */
const datei = (id: string, version: string, breite: number) => `${id}-${version}-${breite}.webp`;

async function leseMeta(id: string): Promise<Meta | null> {
  try {
    const meta = JSON.parse(await fs.readFile(path.join(CACHE, `${id}.json`), 'utf8')) as Meta;
    if (meta.stand !== STAND || !meta.version || !Array.isArray(meta.varianten) || meta.varianten.length === 0) return null;
    for (const b of meta.varianten) {
      if (!existsSync(path.join(CACHE, datei(id, meta.version, b)))) return null;
    }
    return meta;
  } catch {
    return null;
  }
}

async function schreibeMeta(id: string, meta: Meta): Promise<void> {
  await fs.writeFile(path.join(CACHE, `${id}.json`), JSON.stringify(meta));
}

let vorbereitet: Promise<void> | null = null;
/** Ordner anlegen und Fassungen entfernen, die lange niemand benutzt hat. */
function vorbereiten(): Promise<void> {
  if (!vorbereitet) {
    vorbereitet = (async () => {
      await fs.mkdir(CACHE, { recursive: true });
      await fs.mkdir(ZIEL, { recursive: true });
      const grenze = Date.now() - AUFRAEUMEN_NACH;
      const alle = await fs.readdir(CACHE);
      for (const name of alle.filter((n) => n.endsWith('.json'))) {
        try {
          const meta = JSON.parse(await fs.readFile(path.join(CACHE, name), 'utf8')) as Meta;
          if ((meta.benutzt ?? 0) >= grenze) continue;
        } catch {
          /* unlesbar: weg damit */
        }
        const id = name.replace(/\.json$/, '');
        for (const alt of alle.filter((n) => n.startsWith(`${id}-`) || n === name)) {
          await fs.rm(path.join(CACHE, alt), { force: true });
        }
      }
    })().catch((fehler) => {
      console.warn('[bild] Zwischenspeicher nicht nutzbar:', (fehler as Error).message);
    });
  }
  return vorbereitet;
}

/* --- Umrechnen -------------------------------------------------------------- */
async function erzeuge(id: string, quelle: string, version: string, daten: Buffer): Promise<Meta | null> {
  const sharp = (await import('sharp')).default;
  const bild = sharp(daten, { failOn: 'none', limitInputPixels: 120_000_000 }).rotate();
  const info = await bild.metadata();
  if (!info.width || !info.height || (info.pages ?? 1) > 1) return null;
  // Nach dem Drehen (Hochkant-Fotos vom Telefon) sind Breite und Höhe vertauscht.
  const gedreht = (info.orientation ?? 1) >= 5;
  const breite = gedreht ? info.height : info.width;
  const hoehe = gedreht ? info.width : info.height;

  const varianten = BREITEN.filter((b) => b < breite);
  if (breite <= GROESSTE) varianten.push(breite);

  for (const b of varianten) {
    await bild
      .clone()
      .resize({ width: b, withoutEnlargement: true })
      .webp({ quality: QUALITAET, effort: 4 })
      .toFile(path.join(CACHE, datei(id, version, b)));
  }
  const winzig = await bild.clone().resize({ width: 24 }).webp({ quality: 40 }).toBuffer();

  // Fassungen einer früheren Version dieses Bildes entfernen
  for (const alt of await fs.readdir(CACHE)) {
    if (alt.startsWith(`${id}-`) && !alt.startsWith(`${id}-${version}-`)) {
      await fs.rm(path.join(CACHE, alt), { force: true });
    }
  }

  const jetzt = Date.now();
  const meta: Meta = {
    stand: STAND,
    quelle,
    version,
    geprueft: jetzt,
    benutzt: jetzt,
    breite,
    hoehe,
    varianten,
    winzig: `data:image/webp;base64,${winzig.toString('base64')}`,
  };
  await schreibeMeta(id, meta);
  zaehler.neu++;
  return meta;
}

async function ausWordPress(id: string, adresse: string): Promise<Meta | null> {
  const alt = await leseMeta(id);
  const jetzt = Date.now();
  if (alt && jetzt - alt.geprueft < PRUEFEN_NACH) return alt;

  if (alt) {
    // Nur nachfragen, ob sich die Datei geändert hat.
    const kopf = await hole(adresse, true);
    if (!kopf) return alt; // Server schweigt: die vorhandene Fassung bleibt.
    if (kopf.version === alt.version) {
      alt.geprueft = jetzt;
      await schreibeMeta(id, alt);
      return alt;
    }
  }
  const antwort = await hole(adresse, false);
  if (!antwort?.daten) return alt;
  return (await erzeuge(id, adresse, antwort.version, antwort.daten)) ?? alt;
}

async function ausPublic(id: string, pfad: string): Promise<Meta | null> {
  const daten = await fs.readFile(path.resolve('public', pfad.replace(/^\/+/, '')));
  const version = sha(daten, 6);
  const alt = await leseMeta(id);
  if (alt && alt.version === version) return alt;
  return erzeuge(id, pfad, version, daten);
}

/* --- Öffentliche Funktion ---------------------------------------------------- */
const fertig = new Map<string, Promise<Meta | null>>();
const kopiert = new Set<string>();

function quelleErlaubt(quelle: string): 'wordpress' | 'public' | null {
  if (/\.(svg|gif)(\?|#|$)/i.test(quelle)) return null;
  if (quelle.startsWith('/images/')) return 'public';
  try {
    const u = new URL(quelle);
    if (u.protocol === 'https:' && SERVER.has(u.hostname) && u.pathname.includes('/wp-content/uploads/')) return 'wordpress';
  } catch {
    /* keine vollständige Adresse */
  }
  return null;
}

/**
 * Verkleinerte Fassungen eines Bildes. `null`, wenn keine Adresse übergeben wurde.
 *
 *   const b = await kleinesBild(termin.image);
 *   <img src={b.src} srcset={b.srcset} sizes="280px" width={b.breite} height={b.hoehe} loading="lazy" />
 */
export async function kleinesBild(quelle: string | null | undefined, wunsch: BildWunsch = {}): Promise<Bild | null> {
  if (!quelle) return null;
  // In der Entwicklung bleibt alles beim Original, auch der unscharfe Hintergrund,
  // damit die Seite dort aussieht wie später. Im fertigen Bau gibt es für ein
  // nicht verkleinertes Bild keinen Hintergrund: Der lüde sonst das Original sofort.
  const original: Bild = { src: quelle, klein: false, winzig: import.meta.env.DEV ? quelle : undefined };
  const art = AKTIV ? quelleErlaubt(quelle) : null;
  if (!art) return original;

  meldeAmEnde();
  const id = sha(quelle, 12);
  let meta: Meta | null = null;
  try {
    await vorbereiten();
    if (!fertig.has(quelle)) {
      fertig.set(quelle, mitPlatz(() => (art === 'public' ? ausPublic(id, quelle) : ausWordPress(id, quelle))));
    }
    meta = await fertig.get(quelle)!;
    if (meta) {
      for (const b of meta.varianten) {
        const name = datei(id, meta.version, b);
        if (kopiert.has(name)) continue;
        kopiert.add(name);
        const von = path.join(CACHE, name);
        const nach = path.join(ZIEL, name);
        await fs.copyFile(von, nach);
        // Änderungszeit mitnehmen: rsync lässt beim Hochladen aus, was gleich blieb.
        const stand = await fs.stat(von);
        await fs.utimes(nach, stand.atime, stand.mtime);
      }
      if (Date.now() - meta.benutzt > TAG) {
        meta.benutzt = Date.now();
        await schreibeMeta(id, meta);
      }
    }
  } catch (fehler) {
    console.warn(`[bild] ${quelle} bleibt im Original:`, (fehler as Error).message);
    meta = null;
  }
  if (!meta) {
    zaehler.original++;
    return original;
  }
  zaehler.klein++;

  const max = wunsch.max ?? 960;
  // Alle Fassungen bis `max`; gibt es keine so kleine, die kleinste überhaupt.
  let auswahl = meta.varianten.filter((b) => b <= max);
  if (auswahl.length === 0) auswahl = [Math.min(...meta.varianten)];
  const adresse = (b: number) => ADRESSE + datei(id, meta!.version, b);
  const standard = auswahl.includes(wunsch.standard ?? -1) ? wunsch.standard! : Math.max(...auswahl);

  return {
    src: adresse(standard),
    srcset: auswahl.map((b) => `${adresse(b)} ${b}w`).join(', '),
    winzig: meta.winzig,
    breite: meta.breite,
    hoehe: meta.hoehe,
    klein: true,
  };
}

/** Mehrere Bilder auf einmal, als Nachschlagetabelle nach Originaladresse. */
export async function kleineBilder(
  quellen: Array<string | null | undefined>,
  wunsch: BildWunsch = {},
): Promise<Map<string, Bild>> {
  const tabelle = new Map<string, Bild>();
  const eindeutig = [...new Set(quellen.filter((q): q is string => !!q))];
  await Promise.all(
    eindeutig.map(async (q) => {
      const b = await kleinesBild(q, wunsch);
      if (b) tabelle.set(q, b);
    }),
  );
  return tabelle;
}
