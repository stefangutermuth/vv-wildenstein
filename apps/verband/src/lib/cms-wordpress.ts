/**
 * WordPress-REST-Adapter für den Verwaltungsverband Wildenstein.
 *
 * Strategie (Verbandssicht = Klammer über alle Mitgliedsgemeinden):
 *   - Lädt die neuesten Posts der zentralen Installation
 *   - Filtert NICHT auf einen Ortsteil (im Gegensatz zum Grünhainichen-Frontend)
 *   - Mappt WP-Term-Slugs auf das interne Verbands-Schema (Bekanntmachung,
 *     Veranstaltung, Sperrung, Ausschreibung)
 *   - Ergänzt Featured-Image aus der embedded `wp:featuredmedia`
 *
 * REST-Base wird über PUBLIC_WP_API_BASE überschrieben (wichtig, sobald das
 * zentrale WordPress auf eine eigene Subdomain umzieht). Default = Live.
 */

import type { NewsItem, NewsCategory, EventItem } from './cms';
import { zerlegeOeffnungszeiten, type Zeitspanne } from './oeffnungszeiten';

const WP_BASE =
  (import.meta.env.PUBLIC_WP_API_BASE as string | undefined) ??
  (typeof process !== 'undefined' ? process.env.PUBLIC_WP_API_BASE : undefined) ??
  'https://cms.vv-wildenstein.com/wp-json/wp/v2';

const WP_AUTH_USER =
  (typeof process !== 'undefined' ? process.env.WP_AUTH_USER : undefined) ??
  (import.meta.env.WP_AUTH_USER as string | undefined) ??
  '';
const WP_AUTH_PASS =
  (typeof process !== 'undefined' ? process.env.WP_AUTH_PASS : undefined) ??
  (import.meta.env.WP_AUTH_PASS as string | undefined) ??
  '';

function buildAuthHeader(): Record<string, string> {
  if (!WP_AUTH_USER || !WP_AUTH_PASS) return {};
  const token = Buffer.from(`${WP_AUTH_USER}:${WP_AUTH_PASS}`).toString('base64');
  return { Authorization: `Basic ${token}` };
}

/** Mapping WP-Term-Slug → Verbands-NewsCategory. Erste Übereinstimmung gewinnt. */
const CATEGORY_RULES: Array<{ match: RegExp; cat: NewsCategory }> = [
  { match: /^sperrung/i,                          cat: 'sperrung'      },
  { match: /ausschreibung/i,                      cat: 'ausschreibung' },
  { match: /^(kultur|tourismus|veranstaltung)/i,  cat: 'veranstaltung' },
];

interface WPPost {
  id: number;
  date: string;
  slug: string;
  link: string;
  title:   { rendered: string };
  excerpt: { rendered: string };
  content: { rendered: string };
  categories: number[];
  featured_media: number;
  sticky?: boolean;
  _embedded?: {
    'wp:featuredmedia'?: Array<{
      source_url?: string;
      mime_type?: string;
      media_details?: {
        width?: number;
        height?: number;
        sizes?: Record<string, { source_url: string; width: number }>;
      };
      alt_text?: string;
    }>;
    'wp:term'?: Array<Array<{ id: number; slug: string; name: string; taxonomy: string }>>;
  };
}

/**
 * Prozent-kodierte Slugs (z. B. „%c2%a7" = §) brechen Astros statisches
 * [slug]-Routing. Früher wurden solche Beiträge übersprungen — dabei fielen
 * amtliche Bekanntmachungen zum Flächennutzungsplan unter den Tisch.
 * Jetzt wird der Slug entschärft: dekodieren, Sonderzeichen entfernen,
 * Bindestriche normalisieren. Der Beitrag bleibt damit erhalten.
 */
export function entschaerfeSlug(slug: string): string {
  if (!slug.includes('%')) return slug;
  let klar = slug;
  try {
    klar = decodeURIComponent(slug);
  } catch {
    klar = slug.replace(/%[0-9a-f]{2}/gi, '');
  }
  const sauber = klar
    .toLowerCase()
    .replace(/[äÄ]/g, 'ae').replace(/[öÖ]/g, 'oe').replace(/[üÜ]/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return sauber || slug.replace(/%/g, '');
}

export interface Sprungmarke {
  id: string;
  titel: string;
  ebene: number;
}

/**
 * Versieht die Zwischenüberschriften eines Inhalts mit Sprungmarken und gibt
 * sie als Liste zurück. Grundlage für das Themen-Menü auf langen Amtsseiten
 * (Einwohnermeldeamt: 48.000 Zeichen, 31 Überschriften) — ohne das muss man
 * durch die ganze Seite scrollen, um „Personalausweis" zu finden.
 *
 * Nur h2 wird aufgenommen: h3/h4 sind dort Unterpunkte einzelner Leistungen
 * und würden das Menü unbrauchbar lang machen.
 */
export function baueSprungmarken(html: string): { html: string; marken: Sprungmarke[] } {
  if (!html) return { html, marken: [] };
  const marken: Sprungmarke[] = [];
  const vergeben = new Set<string>();

  const out = html.replace(
    /<h2([^>]*)>([\s\S]*?)<\/h2>/gi,
    (treffer, attr: string, inhalt: string) => {
      /* Titel der Terminkarten (vw-events-Liste) sind keine Abschnitte: Auf
         /leben-freizeit/veranstaltungen/ stand sonst ein Themenmenü mit allen
         51 Terminen über der eigentlichen Liste. */
      if (/\bvw-event-card-title\b/.test(attr)) return treffer;
      const titel = decodeEntities(inhalt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
      if (!titel) return treffer;

      // Vorhandene ID übernehmen, sonst aus dem Titel bilden
      const vorhanden = /\bid=["']([^"']+)["']/i.exec(attr)?.[1];
      let id =
        vorhanden ||
        titel
          .toLowerCase()
          .replace(/[äÄ]/g, 'ae').replace(/[öÖ]/g, 'oe').replace(/[üÜ]/g, 'ue').replace(/ß/g, 'ss')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 60);
      if (!id) id = `abschnitt-${marken.length + 1}`;
      // Doppelte Überschriften (z. B. zweimal „Gebühren") auseinanderhalten
      let eindeutig = id;
      let n = 2;
      while (vergeben.has(eindeutig)) eindeutig = `${id}-${n++}`;
      vergeben.add(eindeutig);

      marken.push({ id: eindeutig, titel, ebene: 2 });
      const attrOhneId = attr.replace(/\s*\bid=["'][^"']*["']/i, '');
      return `<h2${attrOhneId} id="${eindeutig}" tabindex="-1">${inhalt}</h2>`;
    },
  );
  return { html: out, marken };
}

/* „Button_news" ist die grüne Standardgrafik (Dokument-Symbol), die das alte
   Theme für Einträge ohne eigenes Bild einsetzte. Als Kachelbild sah sie auf
   den Tourismus-Seiten aus wie ein Fehler; die neue Seite hat dafür ihren
   eigenen Platzhalter. */
const PLACEHOLDER_PATTERNS = [/platzhalter/i, /placeholder/i, /beitrag_platzhalter/i, /\/Button_news[-\d x]*\./i];
function isPlaceholderUrl(url: string): boolean {
  return PLACEHOLDER_PATTERNS.some((p) => p.test(url));
}

/**
 * Alle Einträge eines Endpunkts über beliebig viele Seiten holen (per_page=100).
 * Wichtig, damit Detailseiten-Bau und Link-Umschreibung denselben Umfang sehen
 * (sonst zeigen umgeschriebene /neuigkeiten/{slug}-Links auf ungebaute Seiten).
 */
async function fetchAllPages<T>(restBase: string, params: Record<string, string> = {}): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= 25; page++) {
    const url = new URL(`${WP_BASE}/${restBase}`);
    url.searchParams.set('per_page', '100');
    url.searchParams.set('page', String(page));
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json', ...buildAuthHeader() },
    });
    if (!res.ok) {
      if (page > 1) break; // keine weitere Seite mehr
      throw new Error(`WP REST ${restBase} ${res.status} ${res.statusText}`);
    }
    const batch = (await res.json()) as T[];
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

export async function fetchWordPressNews(): Promise<NewsItem[]> {
  const posts = (await fetchAllPages<WPPost>('posts', {
    _embed: 'wp:featuredmedia,wp:term',
    orderby: 'date',
    order: 'desc',
  })).map((p) => (p.slug.includes('%') ? { ...p, slug: entschaerfeSlug(p.slug) } : p));
  const postSlugs = await ensurePostSlugs();
  const downloadKarte = await ensureDownloadKarte();
  const eventSlugs = await ensureEventSlugs();
  return posts
    .map((p) => mapWPPostToNewsItem(p, postSlugs, downloadKarte, eventSlugs))
    .filter((n): n is NewsItem => n !== null);
}

function mapWPPostToNewsItem(
  p: WPPost,
  postSlugs: Set<string>,
  downloadKarte: Map<string, string>,
  eventSlugs: Set<string> | null,
): NewsItem | null {
  const termSlugs = collectTermSlugs(p);
  const category = pickCategory(termSlugs);
  /* Erst umschreiben, dann das Vorschaubild herausziehen: Sonst stammt es aus
     dem Rohinhalt und behaelt Adressen der aufgeloesten Multisite — drei
     Vorschaubilder in der Neuigkeitenliste zeigten auf
     http://gruenhainichen.com/…, das dort 404 liefert und auf einer
     https-Seite ohnehin blockiert wuerde. */
  const inhalt = rewriteContentUrls(p.content?.rendered ?? '', postSlugs, downloadKarte, eventSlugs);
  const image = pickFeaturedImage(p) ?? pickInlineImage(inhalt);
  const titel = ergaenzeOrtsname(decodeEntities(p.title.rendered));

  return {
    slug: p.slug,
    title: titel,
    date: new Date(p.date),
    category,
    image,
    beitragsbild: pickBeitragsbildGross(p, titel),
    beitragsPdf: pickBeitragsPdf(p),
    excerpt: ergaenzeOrtsname(stripHtml(p.excerpt.rendered).trim()),
    featured: p.sticky ?? false,
    // Interne Detailseite statt Link auf die alte WP-Ansicht
    href: `/neuigkeiten/${p.slug}`,
    /* Leerer Inhalt zaehlt als kein Inhalt: Bei Plakat-Beitraegen steht im
       Editor oft nur "<p></p>" oder eine leere Baukasten-Huelle
       (/neuigkeiten/kindermusical-…: section ohne Spalten). Die Detailseite
       zeigt dann Beitragsbild, PDF oder einen Hinweis statt eines leeren
       Kastens. */
    contentHtml: hatEchtenInhalt(inhalt) ? inhalt : '',
  };
}

/**
 * Steht in einem Inhalt etwas, das ein Besucher sehen kann? Text ohne
 * Leerraum und &nbsp;, ein Bild, ein Verweis, eine Einbettung oder Tabelle.
 */
export function hatEchtenInhalt(html: string | undefined): boolean {
  if (!html) return false;
  const text = decodeEntities(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ''))
    .replace(/\s/g, '');
  if (text) return true;
  return /<(img|iframe|video|audio|object|embed|table|svg|hr)\b|<a\b[^>]*\bhref=/i.test(html);
}

/** Adressen aus der Mediathek auf den aktuellen WordPress-Host bringen
 *  (gleiche Regel wie im Fliesstext, siehe rewriteContentUrls). */
function wpMedienUrl(url: string): string {
  const wpHost = WP_BASE.replace(/\/wp-json.*$/, '');
  return url.replace(
    /^https?:\/\/(?:www\.)?(?:vv-wildenstein\.com|gruenhainichen\.com|boernichen\.de)\/wp-content/,
    `${wpHost}/wp-content`,
  );
}

/**
 * Beitragsbild in grosser Fassung fuer die Detailseite. Die Kachel nimmt
 * medium_large (768 px); auf der Detailseite oeffnet ein Klick die Lightbox,
 * und dort soll ein Plakat lesbar sein (/neuigkeiten/achtung-betrugsgefahr/
 * besteht nur aus diesem Bild).
 */
function pickBeitragsbildGross(
  p: WPPost,
  titel: string,
): { klein: string; gross: string; alt: string } | undefined {
  const kachel = pickFeaturedImage(p);
  if (!kachel) return undefined;
  const media = p._embedded?.['wp:featuredmedia']?.[0];
  const sizes = media?.media_details?.sizes ?? {};
  const gross = sizes['large']?.source_url ?? media?.source_url ?? kachel;
  /* Anzeige nicht aus der Kachelgroesse: Fehlt medium_large, nimmt die Kachel
     medium (240 x 300), und ein Plakat waere auf der Detailseite unlesbar. */
  const klein = sizes['large']?.source_url ?? sizes['medium_large']?.source_url ?? gross;
  return {
    klein: wpMedienUrl(klein),
    gross: wpMedienUrl(gross),
    alt: (media?.alt_text ?? '').trim() || titel,
  };
}

/**
 * Beitragsbild, das in Wahrheit ein PDF ist (Plakat als PDF hochgeladen).
 * pickFeaturedImage verwirft es zu Recht als Bild, dann fehlte aber jeder
 * Hinweis darauf: /neuigkeiten/kindermusical-felicitas-kunterbunt-… war leer.
 */
function pickBeitragsPdf(p: WPPost): { url: string; titel: string } | undefined {
  const media = p._embedded?.['wp:featuredmedia']?.[0];
  if (!media?.source_url || media.mime_type !== 'application/pdf') return undefined;
  // Der Medientitel ist meist der Dateiname ("18.03.26_Rückseite AB 04_26…")
  // und sagt dem Besucher nichts; deshalb eine feste Beschriftung.
  return { url: wpMedienUrl(media.source_url), titel: 'Aushang zu dieser Meldung' };
}

function collectTermSlugs(p: WPPost): Set<string> {
  const out = new Set<string>();
  for (const grp of p._embedded?.['wp:term'] ?? []) {
    for (const t of grp) out.add(t.slug);
  }
  return out;
}

function pickCategory(slugs: Set<string>): NewsCategory {
  for (const s of slugs) {
    for (const rule of CATEGORY_RULES) {
      if (rule.match.test(s)) return rule.cat;
    }
  }
  return 'bekanntmachung';
}

function pickFeaturedImage(p: WPPost): string | undefined {
  const media = p._embedded?.['wp:featuredmedia']?.[0];
  if (!media) return undefined;
  if (media.mime_type && !media.mime_type.startsWith('image/')) return undefined;
  const sizes = media.media_details?.sizes ?? {};
  const candidate =
    sizes['medium_large']?.source_url ??
    sizes['large']?.source_url ??
    sizes['medium']?.source_url ??
    media.source_url;
  if (!candidate || isPlaceholderUrl(candidate)) return undefined;
  return candidate;
}

function pickInlineImage(html: string): string | undefined {
  if (!html) return undefined;
  const regex = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    // Emoji-Grafiken aus kopierten Facebook-Posts taugen nicht als Vorschaubild
    if (!isPlaceholderUrl(m[1]) && !/fbcdn\.net\/images\/emoji/i.test(m[1])) return m[1];
  }
  return undefined;
}

/**
 * Emojis aus kopierten Facebook-Posts als Textzeichen statt als Bild.
 *
 * Wer Text aus Facebook übernimmt, bringt die Emojis als <img> mit, geladen
 * von static.xx.fbcdn.net. Jeder Besuch einer solchen Neuigkeit meldete die
 * IP-Adresse damit an Facebook. Das Zeichen selbst steht im alt-Text oder
 * als Unicode-Codepunkt im Dateinamen (…/1f964.png → 🥤).
 */
function emojisAlsText(html: string): string {
  return html.replace(
    /<img\b[^>]*\bsrc=["']https?:\/\/static\.xx\.fbcdn\.net\/images\/emoji\.php\/[^"']*?\/([0-9a-f_]+)\.png["'][^>]*>/gi,
    (tag, code: string) => {
      const alt = tag.match(/\balt=["']([^"']*)["']/i)?.[1]?.trim();
      if (alt) return alt;
      try {
        return String.fromCodePoint(...code.split('_').map((h) => parseInt(h, 16)));
      } catch {
        return '';
      }
    },
  );
}

/**
 * YouTube-Videos erst nach Klick laden (Zwei-Klick-Lösung).
 *
 * Eingebettete Videos verbanden sich beim bloßen Aufruf der Seite mit
 * YouTube, ohne Einwilligung. Jetzt steht dort ein Hinweis mit Knopf; erst
 * der Klick lädt das Video, im erweiterten Datenschutzmodus
 * (youtube-nocookie.com). Das Skript dazu steht im BaseLayout.
 */
function youtubeZweiKlick(html: string): string {
  return html.replace(
    /<iframe\b[^>]*\bsrc=["']https?:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,})[^"']*["'][^>]*>\s*<\/iframe>/gi,
    (tag, id: string) => {
      const titel = (tag.match(/\btitle=["']([^"']*)["']/i)?.[1] ?? '').replace(/^YouTube video player$/i, '').trim();
      const sicher = titel.replace(/"/g, '&quot;');
      return (
        `<div class="vv-video" data-video-id="${id}" data-titel="${sicher}">` +
        `<p class="vv-video__titel">${titel || 'Video'}</p>` +
        `<button type="button" class="vv-video__knopf">Video von YouTube laden</button>` +
        `<p class="vv-video__hinweis">Erst mit dem Klick wird eine Verbindung zu YouTube (Google) hergestellt. ` +
        `Dabei erfährt YouTube Ihre IP-Adresse. Mehr dazu in der <a href="/datenschutzerklaerung/">Datenschutzerklärung</a>.</p>` +
        `</div>`
      );
    },
  );
}

function stripHtml(html: string): string {
  // Tags entfernen, HTML-Entities dekodieren (Auszüge/Teaser zeigten sonst
  // Roh-Codes wie &#8222; / &amp;), Whitespace normalisieren.
  const text = decodeEntities(html.replace(/<[^>]*>/g, ' '));
  /* Trennlinien aus Strichen haben im Anreisser nichts verloren: Auf
     /neuigkeiten/seite/10 begann eine Kachel mit "———————— Pressemitteilung". */
  return text
    .replace(/[-–—―‒_=]{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Kurzer Anreißer aus HTML: Absätze und Überschriften bleiben als Sätze
 * getrennt, gekürzt wird an einer Wortgrenze mit „…“.
 *
 * Vorher stand dort stripHtml(…).slice(0, 180): Auf /veranstaltungen/ endete
 * ein Teaser mitten im Wort („…Kirchgemeinden, Fi“), und eine Überschrift lief
 * ohne Trennung in den Text („Märchenstunde im Holzwürmchen In der Kita…“).
 * Jetzt: „Märchenstunde im Holzwürmchen. In der Kita…“.
 */
export function kuerzeTeaser(html: string | undefined, max = 180): string {
  if (!html) return '';
  const teile = html
    .split(/<\/(?:h[1-6]|p|li|div|tr|blockquote)>|<br\s*\/?>/i)
    .map((t) => stripHtml(t))
    .filter(Boolean);
  // Satzzeichen nur dort ergänzen, wo der Abschnitt ohne endet (Überschriften)
  const text = teile
    .map((t, i) => (i < teile.length - 1 && !/[.!?:;…]$/.test(t) ? `${t}.` : t))
    .join(' ');
  if (text.length <= max) return text;
  let schnitt = text.slice(0, max);
  const wortgrenze = schnitt.lastIndexOf(' ');
  // Ein einzelnes Riesenwort (lange Adresse) lieber hart kürzen als fast alles wegwerfen
  if (wortgrenze > max * 0.6) schnitt = schnitt.slice(0, wortgrenze);
  return `${schnitt.replace(/[\s,;:.\-–·(]+$/, '')}…`;
}

/**
 * Beitrags-Slugs (für das Link-Mapping /{slug}/ → /neuigkeiten/{slug}).
 * Einmal pro Build geladen, von allen Fetchern geteilt.
 */
let postSlugsPromise: Promise<Set<string>> | null = null;
function ensurePostSlugs(): Promise<Set<string>> {
  if (!postSlugsPromise) {
    postSlugsPromise = (async () => {
      try {
        // Denselben (vollständigen) Umfang wie fetchWordPressNews — nur so
        // zeigen umgeschriebene Links immer auf tatsächlich gebaute Seiten.
        const posts = await fetchAllPages<{ slug: string }>('posts', { _fields: 'slug' });
        return new Set(posts.map((p) => entschaerfeSlug(p.slug)));
      } catch {
        return new Set<string>();
      }
    })();
  }
  return postSlugsPromise;
}

/**
 * Slugs der Veranstaltungen, die tatsaechlich eine Detailseite bekommen
 * (alle geladenen Termine der letzten zwei Jahre). Ältere Termine werden
 * nicht gebaut; Verweise darauf würden ins Leere laufen.
 *
 * null = unbekannt (Abruf gescheitert, Ersatzdaten im Einsatz). Dann bleiben
 * alle Verweise unangetastet, statt gute Links zu entfernen.
 */
let eventSlugsPromise: Promise<Set<string> | null> | null = null;
function ensureEventSlugs(): Promise<Set<string> | null> {
  if (!eventSlugsPromise) {
    eventSlugsPromise = (async () => {
      try {
        // Seit die Veranstaltungsseite auch Vergangenes zeigt, bekommt jeder
        // geladene Termin mit gültigem Beginn eine Detailseite.
        const slugs = new Set<string>();
        for (const ev of await ladeRohEvents()) {
          if (!ev.start || Number.isNaN(new Date(ev.start).valueOf())) continue;
          slugs.add(ev.slug);
        }
        return slugs.size ? slugs : null;
      } catch {
        return null;
      }
    })();
  }
  return eventSlugsPromise;
}

/** Links auf Seiten, die wir bewusst nicht generieren → sinnvolle Ziele. */
const LINK_REMAP: Record<string, string> = {
  'maengel-melder': 'https://melder.vv-wildenstein.com',
  'cookie-policy-eu': '/datenschutzerklaerung',
  'lebendigen-adventskalender-2': '/lebendigen-adventskalender',
  '5-creative-2': '/',
  'test-formular': '/',
};

/**
 * URLs im WP-Content umschreiben:
 *  1) /wp-content (Bilder, PDFs) → immer absolut auf den aktuellen WP-Host
 *     (Day-X-sicher: folgt PUBLIC_WP_API_BASE automatisch).
 *  2) Alle anderen internen Links → RELATIV, damit Besucher auf der neuen
 *     Seite bleiben statt zur alten Live-Site zu springen. Beitrags-Links
 *     ({slug} in postSlugs) landen auf unserer Detailseite /neuigkeiten/….
 */
/**
 * Bild-Basisname ohne WP-Größen-Suffix (-1000x750, -scaled) — für Dedup.
 */
function imageBaseName(src: string): string {
  // Voller Pfad (ohne Host/Query) minus Größen-Suffix — so kollidieren
  // gleichnamige Bilder aus verschiedenen /uploads/JJJJ/MM/-Ordnern NICHT.
  return src
    .replace(/^https?:\/\/[^/]+/i, '')
    .replace(/[?#].*$/, '')
    .replace(/-\d+x\d+(\.\w+)$/i, '$1')
    .replace(/-scaled(\.\w+)$/i, '$1')
    .toLowerCase();
}

/**
 * Impreza/WPBakery-Galerien (RoyalSlider) für die statische Auslieferung
 * aufräumen: Jeder Slide liefert im `<a class="rsImg" href>` das große
 * Originalbild samt Maßen — daraus bauen wir schlanke, SCHARFE <figure>-Bilder
 * statt der 150×150-Thumbnails. Anschließend werden über den GESAMTEN Inhalt
 * doppelte Bilder (gleiche Basisdatei) entfernt — im Original stehen die
 * Galerie-Aufmacher oft zusätzlich als Einzelbild im Text.
 */
function normalizeGalleries(html: string): string {
  // 1) RoyalSlider-Slides → saubere große Bilder
  let out = html.replace(/<div class="rsContent">[\s\S]*?<\/div>/g, (slide) => {
    const href = slide.match(/<a[^>]*class="rsImg"[^>]*href="([^"]+)"/i);
    if (!href) return '';
    const w = slide.match(/data-rsw="(\d+)"/i);
    const h = slide.match(/data-rsh="(\d+)"/i);
    const dim = w && h ? ` width="${w[1]}" height="${h[1]}"` : '';
    return `<figure class="vv-gal-item"><img class="vv-gal-img" src="${href[1]}"${dim} loading="lazy" decoding="async" alt=""></figure>`;
  });

  // 2) Duplikate über den gesamten Inhalt entfernen (erste Instanz gewinnt)
  const seen = new Set<string>();
  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc="([^"]+)"/i);
    if (!src) return tag;
    if (/wpdm|file-type-icons/i.test(src[1])) return tag; // Datei-Icons behalten
    const base = imageBaseName(src[1]);
    if (seen.has(base)) return ''; // Duplikat raus
    seen.add(base);
    return tag;
  });
  // 3) Galerie-Wrapper, deren Bild dedupliziert wurde, komplett entfernen
  out = out.replace(/<figure class="vv-gal-item">\s*<\/figure>/g, '');
  return out;
}

/**
 * Leere Baukasten-Spalten entfernen.
 *
 * Im Backend dienen schmale Spalten (meist vc_col-sm-3) haeufig nur als
 * Einrueckung und enthalten nichts. Ohne die Gestaltung des Baukastens
 * beanspruchen sie hier aber genauso viel Platz wie die Textspalte daneben —
 * auf /verband wurde der Text dadurch in eine schmale Saeule am rechten Rand
 * gequetscht. 34 Seiten waren betroffen.
 *
 * Als "leer" gilt eine Spalte nur ohne Text UND ohne alles, was etwas zeigen
 * koennte: Bild, Verweis, Tabelle, Einbettung, Hintergrundbild. Im Zweifel
 * bleibt sie stehen — eine zu viel ist harmloser als ein geloeschter Inhalt.
 */
function entferneLeereSpalten(html: string): string {
  let out = html;

  // Mehrere Durchlaeufe: wird eine innere Spalte entfernt, kann die aeussere
  // dadurch selbst leer werden.
  for (let runde = 0; runde < 3; runde++) {
    const vorher = out;
    let von = 0;

    for (let schutz = 0; schutz < 500; schutz++) {
      const treffer = /<div\b[^>]*\bvc_col-sm-\d+\b[^>]*>/i.exec(out.slice(von));
      if (!treffer) break;
      const start = von + treffer.index;
      const inhaltAb = start + treffer[0].length;

      // <div>-Tiefe zaehlen, bis der Block balanciert ist.
      const tag = /<\/?div\b[^>]*>/gi;
      tag.lastIndex = start;
      let tiefe = 0;
      let ende = -1;
      let t: RegExpExecArray | null;
      while ((t = tag.exec(out)) !== null) {
        tiefe += t[0].startsWith('</') ? -1 : 1;
        if (tiefe === 0) {
          ende = t.index + t[0].length;
          break;
        }
      }
      if (ende < 0) break; // unbalanciert — Finger weg

      const innen = out.slice(inhaltAb, ende);
      const ohneText = innen.replace(/<[^>]+>/g, '').replace(/&nbsp;|\s/g, '') === '';
      const ohneInhalt = !/<(img|iframe|video|audio|svg|input|table|hr|a)\b/i.test(innen);
      const ohneBild = !/background-image\s*:/i.test(innen);
      // Hier stand ein Kachelgitter (stripUsGrids) — die Spalte trägt Inhalt.
      const ohneKacheln = !/<!--vv-kacheln:\d+-->/.test(innen);

      if (ohneText && ohneInhalt && ohneBild && ohneKacheln) {
        out = out.slice(0, start) + out.slice(ende);
        // von bleibt stehen: an derselben Stelle weitersuchen
      } else {
        von = inhaltAb; // in die Spalte hinein — verschachtelte Spalten pruefen
      }
    }

    if (out === vorher) break;
  }

  return out;
}

/**
 * Zuordnung /download/<kuerzel>/ → echte Datei-Adresse.
 *
 * Der Download-Manager legt fuer jede Datei eine eigene WordPress-Seite an.
 * Die bauen wir nicht — 65 Verweise auf Formulare und Satzungen liefen
 * dadurch ins Leere, allein 14 auf der Seite mit den Kita-Formularen. Der
 * mu-Plugin-Endpunkt vvw/v1/downloads-alle kennt zu jeder dieser Seiten die
 * Datei selbst; darauf zeigen die Verweise jetzt direkt.
 */
let downloadKartePromise: Promise<Map<string, string>> | null = null;
function ensureDownloadKarte(): Promise<Map<string, string>> {
  if (!downloadKartePromise) downloadKartePromise = ladeDownloadKarte();
  return downloadKartePromise;
}

async function ladeDownloadKarte(): Promise<Map<string, string>> {
  const karte = new Map<string, string>();
  const basis = WP_BASE.replace(/\/wp\/v2\/?$/, '/vvw/v1');
  const abbruch = new AbortController();
  const wecker = setTimeout(() => abbruch.abort(), 20_000);
  try {
    const res = await fetch(`${basis}/downloads-alle`, {
      headers: { Accept: 'application/json', ...buildAuthHeader() },
      signal: abbruch.signal,
    });
    if (!res.ok) throw new Error(`vvw/v1/downloads-alle ${res.status}`);
    const daten = (await res.json()) as {
      gruppen?: Array<{ dateien?: Array<{ url?: string; seite?: string }> }>;
    };
    for (const g of daten.gruppen ?? []) {
      for (const f of g.dateien ?? []) {
        const kuerzel = (f.seite ?? '').match(/\/download\/([^/]+)\/?$/)?.[1];
        if (kuerzel && f.url) karte.set(decodeURIComponent(kuerzel), f.url);
      }
    }
  } catch (err) {
    console.warn('[verband] Download-Zuordnung nicht abrufbar:', err);
  } finally {
    clearTimeout(wecker);
  }
  return karte;
}

/**
 * Bedienelemente entfernen, die im statischen Bau nichts tun.
 *
 * Impreza legt Filterformulare (w-filter) und das vw-events-Plugin eine
 * Filterleiste in den Seiteninhalt. Beides braucht JavaScript und Endpunkte,
 * die es hier nicht gibt: Auf /leben-freizeit/gesundheit stand eine Liste
 * aller Gewerbekategorien zum Anklicken, ohne dass ein Klick etwas bewirkte,
 * auf /leben-freizeit/veranstaltungen eine Leiste mit "Alle | Heute | Diese
 * Woche" samt Monatsauswahl. Bedienelemente ohne Wirkung sind schlimmer als
 * keine.
 */
function entferneToteBedienelemente(html: string): string {
  let out = html;
  // <form class="w-filter …"> … </form>
  out = out.replace(/<form\b[^>]*\bw-filter\b[\s\S]*?<\/form>/gi, '');
  // Filterleiste des Veranstaltungs-Plugins
  for (let schutz = 0; schutz < 20; schutz++) {
    const start = /<div\b[^>]*\bvw-events-filterbar\b[^>]*>/i.exec(out);
    if (!start) break;
    const tag = /<\/?div\b[^>]*>/gi;
    tag.lastIndex = start.index;
    let tiefe = 0;
    let ende = -1;
    let t: RegExpExecArray | null;
    while ((t = tag.exec(out)) !== null) {
      tiefe += t[0].startsWith('</') ? -1 : 1;
      if (tiefe === 0) {
        ende = t.index + t[0].length;
        break;
      }
    }
    if (ende < 0) break;
    out = out.slice(0, start.index) + out.slice(ende);
  }
  return out;
}

/**
 * Der amtliche Name der Gemeinde ist "Boernichen/Erzgeb." — nie "Boernichen"
 * allein. In den Redaktionsfeldern steht er aber verkuerzt: fuenf Profile
 * tragen "09437 Boernichen" als Anschrift, die Taxonomie einen "Gemeinderat
 * Boernichen".
 *
 * Ergaenzt wird nur, wo der Name ALLEIN steht. Ausgenommen bleiben:
 *   - "Boernichener Str." und aehnliche Ableitungen (Strassennamen)
 *   - "Boernichen/Erzgeb.", "Boernichen/Erzgebirge" (schon vollstaendig)
 *   - boernichen.de und andere Internetadressen
 * Das ist ein Netz fuer die Anzeige; richtig waere, die Felder im
 * Redaktionssystem zu vervollstaendigen.
 */
export function ergaenzeOrtsname(text: string): string {
  /* Gedankenstriche in Redaktionstexten bleiben bewusst stehen. Ein
     automatisches Ersetzen änderte den Sinn: Aus „Montag – Freitag“ wurde
     „Montag, Freitag“, Datumsspannen wie „28.09. – 02.10.“ verloren den
     Strich ganz. Die Regel „keine Gedankenstriche“ gilt für Texte, die der
     Code selbst erzeugt (siehe lib/gedankenstrich.ts). */
  if (!text || !text.includes('Börnichen')) return text;

  /* 1. Vorhandene Abkuerzung vereinheitlichen: Im Redaktionssystem steht
     teils "Börnichen/Erzg.", teils "Börnichen/ Erzgeb." mit Leerzeichen.
     "Börnichen/Erzgebirge" bleibt unangetastet — ausgeschrieben ist es
     ebenso richtig. */
  let out = text.replace(
    /Börnichen\s*\/\s*Erzg(?:eb)?\.?(?![a-zäöüA-ZÄÖÜ])/g,
    'Börnichen/Erzgeb.',
  );

  /* 2. Der blosse Name wird ergaenzt. Nicht angefasst werden Ableitungen
     ("Börnichener Str."), Internetadressen (boernichen.de) und alles, was
     den Zusatz schon traegt. */
  out = out.replace(/(\S+\s+)?Börnichen(?!\s*\/\s*Erzg|er\b|\.de\b)/g, (treffer, davor?: string) => {
    /* "Gemarkung Börnichen" ist ein Flurname und heisst amtlich so, ohne
       Zusatz — die Gemeinde dagegen nie. */
    if (davor && /\bGemarkung\s+$/i.test(davor)) return treffer;
    return `${davor ?? ''}Börnichen/Erzgeb.`;
  });

  /* Im Deutschen wird der Abkuerzungspunkt am Satzende nicht verdoppelt:
     "…in Börnichen." wird zu "…in Börnichen/Erzgeb.", nicht "…Erzgeb..". */
  out = out.replace(/Erzgeb\.{2,}/g, 'Erzgeb.');
  /* Zählt ein Text die Gemeinde und ihren gleichnamigen Ortsteil auf
     („Börnichen/Erzgeb., Börnichen, Borstendorf …“ im Standesamt), stünde nach
     dem Ergänzen zweimal dasselbe da. Einmal genügt. */
  out = out.replace(/(Börnichen\/Erzgeb\.)(?:,\s*Börnichen\/Erzgeb\.)+/g, '$1');
  return out;
}

/**
 * Dasselbe fuer HTML: Nur der sichtbare Text wird angefasst, nie der Inhalt
 * von Tags — sonst wuerden Verweise wie href="…/gemeinde-boernichen/" oder
 * Bildquellen mit verbogen.
 */
export function ergaenzeOrtsnameInHtml(html: string): string {
  if (!html || !html.includes('Börnichen')) return html;
  return html.replace(/>([^<]+)</g, (_t, text: string) => `>${ergaenzeOrtsname(text)}<`);
}

/** Kontaktfelder: leere aussortieren und den Ortsnamen vervollstaendigen. */
function bereinigeKontakt(roh: unknown): VvKontakt | undefined {
  if (!roh || typeof roh !== 'object') return undefined;
  const eintraege = Object.entries(roh as Record<string, unknown>)
    .filter(([, v]) => typeof v === 'string' && v.trim() !== '')
    /* Zeilen nur aus Strichen („-------------------------“) trennten im alten
       Kontaktblock zwei Ansprechpartner (Ordnungsamt, Standesamt). Die Karte
       trennt die Blöcke selbst; als Text standen die Striche sichtbar da. */
    .map(([k, v]) => [k, (v as string).replace(/^[ \t]*[-_–—=]{5,}[ \t]*(?:\r?\n|$)/gm, '').trim()])
    .filter(([, v]) => v !== '')
    .map(([k, v]) => [k, ergaenzeOrtsname(v as string)]);
  if (!eintraege.length) return undefined;
  const kontakt = Object.fromEntries(eintraege) as VvKontakt;

  /* Die Redaktion schreibt die E-Mail-Adresse teils mit ins Telefonfeld:
     Bei Ferienwohnung Hempe steht im Mobil-Feld „… 0162/ 90 95 503 E-Mail
     Adresse: WilfriedHempe@web.de“, dieselbe Adresse steht im E-Mail-Feld.
     Die Karte zeigte sie dann zweimal. Gestrichen wird sie nur, wenn sie
     wirklich im E-Mail-Feld steht, sonst ginge sie verloren. */
  const adressen = [kontakt.email, kontakt.email2]
    .filter((e): e is string => Boolean(e))
    .map((e) => e.trim().toLowerCase());
  for (const feld of ['telefon', 'mobil'] as const) {
    const wert = kontakt[feld];
    if (!wert || !wert.includes('@')) continue;
    const ohne = wert
      .replace(
        /[,;]?\s*(?:E-?Mail(?:[- ]?Adresse)?\s*:?\s*)?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gi,
        (treffer, adresse: string) => (adressen.includes(adresse.toLowerCase()) ? '' : treffer),
      )
      .trim();
    if (ohne) kontakt[feld] = ohne;
    else delete kontakt[feld];
  }
  return kontakt;
}

/**
 * Download-Karten des WordPress Download Managers (WPDM) in echte Dateilinks
 * umbauen.
 *
 * WPDM legt jede Datei als Karte in den Inhalt: Symbol, Titel, die Zeile
 * „1 Datei(en) · 45.60 KB“ mit Font-Awesome-Symbolen und einen Knopf
 * „Download“ mit href='#'. Die Adresse steht nur in data-downloadurl, das
 * Plugin-Skript dazu gibt es hier nicht. 73 Knöpfe auf den Amtsseiten, den
 * Kita-Formularen und /verband/rechtssachen-satzungen taten beim Klick nichts
 * (oder sprangen an den Seitenanfang). Aus jeder Karte wird eine einzige
 * anklickbare Zeile, die direkt auf die Datei zeigt, mit Dateiart und Größe:
 * „Antrag auf Gewährung von Sozialhilfe · PDF · 557 KB“.
 *
 * Außerdem: Der Dateibaum ([wpdm_tree]) lädt seine Einträge per JavaScript
 * nach und bleibt im statischen Bau leer. Im Hort-Profil stand deshalb
 * „Downloads:“ über zwei leeren divs. Leerer Baum und seine Überschrift
 * fallen weg, ebenso die leere Seitenblätterung der WPDM-Kategorielisten.
 */
function wpdmKartenUmbauen(
  html: string,
  downloadKarte: Map<string, string>,
  wpHost: string,
): string {
  let out = html;
  if (/wpdm/i.test(out)) {
    out = out.replace(
      /(?:<!--\s*WPDM Link Template[^>]*-->\s*)?<div class="link-template-[^"]*">((?:(?!link-template-)[\s\S])*?<a\b[^>]*\bwpdm-download-link\b[^>]*>)[\s\S]*?<\/a>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/div>/gi,
      (karte, inhalt: string) => {
        const knopfUrl = inhalt.match(/\bdata-downloadurl=(["'])([\s\S]*?)\1/i)?.[2] ?? '';
        const titelHref = inhalt.match(/class=["']package-title["'][^>]*>\s*<a\b[^>]*href=(["'])([\s\S]*?)\1/i)?.[2] ?? '';
        const id = (knopfUrl + ' ' + titelHref).match(/[?&](?:amp;)?wpdmdl=(\d+)/i)?.[1];
        const kuerzel = (knopfUrl || titelHref).match(/\/download\/([^/?#"']+)/i)?.[1];
        let datei = kuerzel
          ? downloadKarte.get(decodeURIComponent(kuerzel)) ?? downloadKarte.get(kuerzel)
          : undefined;
        if (datei) {
          datei = datei.replace(/^https?:\/\/(?:www\.|cms\.)?vv-wildenstein\.com(?=\/wp-content)/i, wpHost);
        } else if (id) {
          // ?wpdmdl=ID auf der Startseite liefert die Datei direkt aus.
          datei = `${wpHost}/?wpdmdl=${id}`;
        } else {
          return karte; // keine Adresse gefunden: lieber stehen lassen
        }

        const titelRoh = inhalt.match(/class=["']package-title["'][^>]*>([\s\S]*?)<\/h\d>/i)?.[1] ?? '';
        const titel = titelRoh.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() || 'Datei herunterladen';

        // Dateiart aus der Dateiadresse, sonst aus dem Symbol (…/file-type-icons/pdf.svg)
        const art = (
          datei.match(/\.([a-z0-9]{2,4})(?:[?#]|$)/i)?.[1] ??
          inhalt.match(/file-type-icons\/([a-z0-9]+)\.svg/i)?.[1] ??
          ''
        ).toUpperCase();

        // „45.60 KB“ → „45,6 KB“, „128.29 KB“ → „128 KB“
        const infoZeile = inhalt.match(/class=["'][^"']*\btext-muted\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '';
        const groesseRoh = infoZeile.match(/([\d.,]+)\s*(KB|MB|GB|B)\b/);
        let groesse = '';
        if (groesseRoh) {
          const zahl = Number(groesseRoh[1].replace(/,/g, ''));
          if (Number.isFinite(zahl)) {
            const gerundet = zahl >= 100 ? Math.round(zahl).toString() : (Math.round(zahl * 10) / 10).toString();
            groesse = `${gerundet.replace('.', ',')} ${groesseRoh[2]}`;
          }
        }
        const anzahl = Number(infoZeile.match(/(\d+)\s*Datei\(en\)/)?.[1] ?? '1');
        const angaben = [anzahl > 1 ? `${anzahl} Dateien` : art, groesse].filter(Boolean).join(' · ');

        return (
          `<a class="vv-datei" href="${datei}" target="_blank" rel="noopener">` +
          (art && anzahl <= 1 ? `<span class="vv-datei__art" aria-hidden="true">${art}</span>` : '') +
          `<span class="vv-datei__text"><span class="vv-datei__titel">${titel}</span>` +
          (angaben ? `<span class="vv-datei__angaben">${angaben}</span>` : '') +
          `</span></a>`
        );
      },
    );
    // Leere Seitenblätterung der Kategorielisten (/amter/soziales)
    out = out.replace(/<ul\b[^>]*\bwpdm-pagination\b[^>]*>\s*<\/ul>/gi, '');
  }
  // Leerer Dateibaum samt direkt davorstehender Überschrift „Downloads:“
  out = out.replace(
    /(?:<p>\s*<(strong|b)>\s*Downloads?\s*:?\s*<\/\1>\s*<\/p>\s*)?<div id=["']wpdmtree["']>\s*<\/div>(?:\s*<div id=["']tree[0-9a-f]+["']>\s*<\/div>)?/gi,
    '',
  );
  return out;
}

/**
 * E-Mail-Verweise reparieren, die in WordPress ohne „mailto:" eingetragen
 * wurden. Der Browser macht daraus einen relativen Pfad und landet auf der
 * 404-Seite: href="info@gruenhainichener-heimatverein.de" auf
 * /neuigkeiten/nachbestellung-ortschroniken-…, oder angehaengt an die
 * Beitragsadresse ".../veranstaltungen/heimatfest-…/erlebnis@wendt-kuehn.de".
 * Ausserdem: <a>adresse@…</a> ganz ohne href (verbot-von-wasserentnahmen-…)
 * war nicht anklickbar.
 */
const EMAIL_RE = /^[^\s/:@?#"'<>]+@[^\s/:@?#"'<>]+\.[a-z]{2,}$/i;
function repariereMailLinks(html: string): string {
  let out = html.replace(/\bhref=(["'])((?:(?!\1)[\s\S])*)\1/gi, (treffer, _q: string, wert: string) => {
    const roh = wert.trim();
    if (!roh.includes('@') || /^mailto:/i.test(roh)) return treffer;
    const teile = roh.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/');
    // Absolute Adresse: Das E-Mail-Stueck muss hinter dem Host stehen, sonst
    // waere "https://name@host.de" (Anmeldename im Link) betroffen.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(roh) && teile.length <= 3) return treffer;
    let letztes = teile[teile.length - 1] ?? '';
    try { letztes = decodeURIComponent(letztes); } catch { /* bleibt roh */ }
    return EMAIL_RE.test(letztes) ? `href="mailto:${letztes}"` : treffer;
  });
  out = out.replace(
    /<a((?:\s(?:(?!\bhref=)[^>])*)?)>((?:(?!<\/a>)[\s\S])*)<\/a>/gi,
    (treffer, attr: string, innen: string) => {
      const text = decodeEntities(innen.replace(/<[^>]+>/g, '')).trim();
      return EMAIL_RE.test(text) ? `<a href="mailto:${text}"${attr}>${innen}</a>` : treffer;
    },
  );
  return out;
}

/**
 * Verweise auf Veranstaltungen, die nicht (mehr) gebaut werden, entschaerfen.
 * Vergangene Termine haben keine Detailseite; der Link fuehrte auf die
 * 404-Seite. Der Text bleibt stehen, nur der Verweis faellt weg. War der
 * Linktext die alte Adresse selbst ("Alle Informationen hier:
 * https://vv-wildenstein.com/veranstaltungen/ostern-im-waldlabyrinth/"),
 * zeigt er stattdessen auf den Veranstaltungskalender.
 */
function entschaerfeVeranstaltungsLinks(html: string, eventSlugs: Set<string> | null): string {
  if (!eventSlugs) return html;
  return html.replace(
    /<a\b[^>]*?\bhref=(["'])\/veranstaltungen\/([^"'/?#]+)\/?(?:[?#][^"']*)?\1[^>]*>((?:(?!<\/a>)[\s\S])*)<\/a>/gi,
    (treffer, _q: string, slug: string, innen: string) => {
      let klar = slug;
      try { klar = decodeURIComponent(slug); } catch { /* bleibt roh */ }
      if (eventSlugs.has(slug) || eventSlugs.has(klar)) return treffer;
      const text = decodeEntities(innen.replace(/<[^>]+>/g, '')).trim();
      if (!text || /^(https?:\/\/|www\.)/i.test(text)) {
        return '<a href="/veranstaltungen">Veranstaltungskalender</a>';
      }
      return innen;
    },
  );
}

/**
 * Trennlinien aus aneinandergereihten Strichen ("——————", "_____") zu einer
 * echten Linie machen. Als Text brachen sie auf dem Telefon ueber mehrere
 * Zeilen um (/neuigkeiten/pressemitteilung-zum-streik-der-bahn/, fuenf
 * ASSKomm-Projektseiten). Ein ganzer Absatz wird zu <hr>; steht die Linie
 * zwischen zwei Zeilenumbruechen mitten im Absatz, wird sie eine Linie im
 * Absatz, damit die Verschachtelung der Tags heil bleibt.
 */
const STRICH = String.raw`(?:[-–—―‒_=]|&#821[0-3];|&[mn]dash;)`;
function nurStriche(innen: string): boolean {
  const text = decodeEntities(innen.replace(/<[^>]+>/g, '').replace(/&[mn]dash;/g, '—')).replace(/\s/g, '');
  return /^[-–—―‒_=]{5,}$/.test(text);
}
function trennlinienAusStrichen(html: string): string {
  let out = html.replace(
    /<(p|h[1-6])\b[^>]*>((?:(?!<\/?\1\b)[\s\S])*?)<\/\1>/gi,
    (treffer, _tag: string, innen: string) => (nurStriche(innen) ? '<hr>' : treffer),
  );
  const zeile = new RegExp(
    String.raw`(<br\s*\/?>|<p\b[^>]*>)((?:\s|&nbsp;|${STRICH})+)(<br\s*\/?>|<\/p>)`,
    'gi',
  );
  out = out.replace(zeile, (treffer, vor: string, innen: string, nach: string) => {
    if (!nurStriche(innen)) return treffer;
    const linie = '<span class="vv-trennlinie" role="separator"></span>';
    return (vor.startsWith('<p') ? vor : '') + linie + (nach === '</p>' ? nach : '');
  });
  return out;
}

/**
 * Leerstellen aus dem alten Editor entfernen: <p>&nbsp;</p>, leere
 * Ueberschriften (<h5></h5> in 50 Neuigkeiten) und Word-Reste wie
 * <!--StartFragment-->. Am Anfang eines Beitrags erzeugten sie eine
 * sichtbare Luecke (/neuigkeiten/ostern-im-waldlabyrinth-…), mitten im Text
 * doppelte Abstaende. Nur Elemente, in denen nichts als Leerraum, <br> oder
 * leere Auszeichnungen steht. Unsere eigenen Marken (<!--vv-…-->) bleiben.
 */
const LEER_INNEN =
  /^(?:\s|&nbsp;|&#160;|<br\s*\/?>|<(?:strong|b|em|i|u|span)\b[^>]*>|<\/(?:strong|b|em|i|u|span)>)*$/i;
function entferneLeerstellen(html: string): string {
  let out = html.replace(/<!--(?!vv-)[\s\S]*?-->/g, '');
  out = out.replace(/<(p|h[1-6])\b[^>]*>((?:(?!<\/?\1\b)[\s\S])*?)<\/\1>/gi, (treffer, _t: string, innen: string) =>
    LEER_INNEN.test(innen) ? '' : treffer,
  );
  // Zeilenumbrueche am Absatzrand und lange Ketten davon
  out = out.replace(/(<p\b[^>]*>)(?:\s*<br\s*\/?>)+\s*/gi, '$1');
  out = out.replace(/(?:\s*<br\s*\/?>)+\s*<\/p>/gi, '</p>');
  out = out.replace(/(?:<br\s*\/?>\s*){3,}/gi, '<br /><br />');
  return out;
}

/**
 * Zeitzeilen der Terminkarten, die das vw-events-Plugin in Seiten schreibt
 * (<p class="vw-event-card-when">, z. B. /leben-freizeit/veranstaltungen/).
 *  - „11:00 · – 13. Dezember“: Bei mehrtägigen Terminen stand ein „ · “ vor
 *    dem Bis-Strich. Wird zu „11:00 bis 13. Dezember“.
 *  - „19:00–23:59“: 23:59 ist in WordPress der Platzhalter für „open end“,
 *    keine echte Endzeit. Es bleibt „19:00“.
 *  - „19:00–15:06“ am selben Tag: Ende vor Beginn ist ein Eingabefehler,
 *    angezeigt wird nur der Beginn.
 */
function bereinigeTerminZeilen(html: string): string {
  if (!html.includes('vw-event-card-when')) return html;
  return html.replace(
    /(<p\b[^>]*\bvw-event-card-when\b[^>]*>)([\s\S]*?)(<\/p>)/gi,
    (_t, auf: string, innen: string, zu: string) => {
      let text = innen
        .replace(/&#8211;|&ndash;/g, '–')
        .replace(/(?:\s|&nbsp;)*·(?:\s|&nbsp;)*[–—-](?:\s|&nbsp;)*/g, ' bis ')
        .replace(/(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})/g, (t, h1, m1, h2, m2) => {
          const beginn = Number(h1) * 60 + Number(m1);
          const ende = Number(h2) * 60 + Number(m2);
          if (ende === 23 * 60 + 59 || ende <= beginn) return `${h1}:${m1}`;
          // Uhrzeitspanne mit Bis-Strich ohne Leerzeichen: „14:00–18:00“
          return `${h1}:${m1}–${h2}:${m2}`;
        });
      /* Übrige Striche mit Leerraum stehen zwischen zwei Daten
         („1. Januar 2027 17:00 – 3. Januar 2027 15:00“): dort „bis“. */
      text = text.replace(/\s+[–—]\s+/g, ' bis ');
      return auf + text + zu;
    },
  );
}

/**
 * Gerenderte Impreza-Beitragslisten (<div class="w-grid us_post_list …">) in
 * dieselbe Liste umbauen, die auch die aufgelösten Kurzcodes bekommen
 * (vv-beitragsliste, siehe baueBeitragsliste).
 *
 * Im Rohzustand stand auf /sperrungen das Datum ohne Jahr („7 Okt. um 11:24
 * Uhr“, das Jahr nur im Tooltip), und zweimal „Vollsperrung Oswald-Wagner-Str.
 * Grünhainichen“ untereinander sah aus wie eine Dopplung. Das Jahr kommt jetzt
 * aus dem datetime-Attribut („07. Oktober 2026“).
 *
 * Meldungen, deren Titel ein Enddatum trägt, das vorbei ist („Verlängerung der
 * Vollsperrung … bis 09.10.2026“), rücken in einen zugeklappten Abschnitt
 * „Beendet“. Sie bleiben erreichbar, stehen aber nicht mehr zwischen den
 * aktuellen Sperrungen. Erkennt der Leser keinen Beitrag, bleibt der Block
 * unverändert.
 */
function wandleBeitragsraster(html: string): string {
  if (!/\bus_post_list\b/.test(html)) return html;
  const fmt = new Intl.DateTimeFormat('de-DE', {
    day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin',
  });
  const heute = new Date();
  heute.setHours(0, 0, 0, 0);
  let out = html;
  let von = 0;
  for (let schutz = 0; schutz < 20; schutz++) {
    const start = /<div\b[^>]*class="[^"]*\bus_post_list\b[^"]*"[^>]*>/i.exec(out.slice(von));
    if (!start) break;
    const anfang = von + start.index;
    const ende = divEnde(out, anfang);
    if (ende === -1) break;
    const block = out.slice(anfang, ende);
    const eintraege: string[] = [];
    const beendet: string[] = [];
    for (const m of block.matchAll(/<article\b[^>]*\bw-grid-item\b[\s\S]*?<\/article>/gi)) {
      const art = m[0];
      const titelHtml = art.match(/<(h\d|div)\b[^>]*\bpost_title\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2] ?? '';
      const href = titelHtml.match(/<a\b[^>]*\bhref="([^"]+)"/i)?.[1];
      // Dekodiert und neu maskiert: Mit „&#8220; – “ als Entity erkannte die
      // Gedankenstrich-Regel den Strich hinter dem Anführungszeichen nicht.
      const titel = decodeEntities(titelHtml.replace(/<[^>]*>/g, ''))
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;');
      if (!href || !titel) continue;
      const iso = art.match(/<time\b[^>]*\bdatetime="([^"]+)"/i)?.[1] ?? '';
      const datum = iso && !Number.isNaN(Date.parse(iso)) ? fmt.format(new Date(iso)) : '';
      const auszugHtml = art.match(/<div\b[^>]*\bpost_content\b[^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '';
      const auszug = kuerzeTeaser(auszugHtml);
      const zeile =
        `<li><a href="${href}">` +
        (datum ? `<time datetime="${iso.slice(0, 10)}">${datum}</time>` : '') +
        `<strong>${titel}</strong>` +
        (auszug ? `<span>${auszug}</span>` : '') +
        `</a></li>`;
      /* „… bis 09.10.2026“ im Titel: Ist der Tag vorbei, ist die Meldung erledigt. */
      const bis = titel.match(/\bbis\s+(?:zum\s+)?(\d{1,2})\.(\d{1,2})\.(\d{4})\b/i);
      const vorbei = bis ? new Date(Number(bis[3]), Number(bis[2]) - 1, Number(bis[1])) < heute : false;
      (vorbei ? beendet : eintraege).push(zeile);
    }
    if (eintraege.length + beendet.length === 0) {
      von = ende;
      continue;
    }
    const liste =
      (eintraege.length ? `<ul class="vv-beitragsliste">${eintraege.join('')}</ul>` : '') +
      (beendet.length
        ? `<details class="vv-aufklapp vv-beitragsliste-beendet"${eintraege.length ? '' : ' open'}>` +
          `<summary>Beendet (${beendet.length})</summary><div class="vv-aufklapp__inhalt">` +
          `<ul class="vv-beitragsliste">${beendet.join('')}</ul></div></details>`
        : '');
    out = out.slice(0, anfang) + liste + out.slice(ende);
    von = anfang + liste.length;
  }
  return out;
}

/**
 * Logo-Reihe über Namens-Reihe zusammenführen.
 *
 * Impreza-Seiten setzen Logos und Beschriftungen oft in zwei getrennte Reihen
 * mit gleich vielen Spalten: oben vier Wappen, darunter vier Spalten mit
 * „Ortsfeuerwehr …“ und einem Knopf „Website“ (/verband/feuerwehren). Auf dem
 * Telefon stapelten sich erst alle Logos, dann alle Namen, und welches Wappen
 * zu welcher Wehr gehört, war nicht mehr zu erkennen. Jetzt steht jedes Logo
 * in der Spalte seines Namens.
 *
 * Bedingung: Die obere Reihe besteht nur aus Spalten mit Bild und ohne Text,
 * die untere hat genauso viele Spalten, jede mit Text. Sonst bleibt alles.
 * Nebenbei bekommen gleichlautende Knöpfe („Website“) den Namen der Spalte als
 * Vorlesetext, damit sie unterscheidbar sind.
 */
function spaltenEiner(reihe: string): Array<{ start: number; ende: number }> {
  const spalten: Array<{ start: number; ende: number }> = [];
  const auf = /<div\b[^>]*\bvc_col-(?:sm|md|lg|xs)-\d+\b[^>]*>/gi;
  // Erst hinter dem öffnenden Tag der Reihe suchen, sonst träfe es sie selbst
  auf.lastIndex = (reihe.match(/^<div\b[^>]*>/)?.[0].length ?? 0);
  let m: RegExpExecArray | null;
  while ((m = auf.exec(reihe)) !== null) {
    const ende = divEnde(reihe, m.index);
    if (ende === -1) return [];
    spalten.push({ start: m.index, ende });
    auf.lastIndex = ende;
  }
  return spalten;
}
function fuehreLogoReihenZusammen(html: string): string {
  if (!/\bvc_row\b/.test(html) || !/<img\b/i.test(html)) return html;
  const reihen: Array<{ start: number; ende: number }> = [];
  const auf = /<div\b[^>]*class="[^"]*\bvc_row\b[^"]*"[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = auf.exec(html)) !== null) {
    const ende = divEnde(html, m.index);
    if (ende === -1) return html;
    reihen.push({ start: m.index, ende });
    auf.lastIndex = ende; // verschachtelte Reihen gehören zu ihrer äußeren
  }
  const textVon = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  // Von hinten nach vorn, damit die Positionen davor gültig bleiben
  let out = html;
  for (let i = reihen.length - 2; i >= 0; i--) {
    const a = reihen[i];
    const b = reihen[i + 1];
    // Zwischen den Reihen nur Tags (Ende der einen Section, Anfang der nächsten)
    if (textVon(out.slice(a.ende, b.start)) || /<(img|iframe|table|h\d)\b/i.test(out.slice(a.ende, b.start))) continue;
    const reiheA = out.slice(a.start, a.ende);
    const reiheB = out.slice(b.start, b.ende);
    const spA = spaltenEiner(reiheA);
    const spB = spaltenEiner(reiheB);
    if (spA.length < 2 || spA.length !== spB.length) continue;
    const logos = spA.map((s) => reiheA.slice(s.start, s.ende));
    if (!logos.every((s) => /<img\b/i.test(s) && !textVon(s))) continue;
    const namen = spB.map((s) => reiheB.slice(s.start, s.ende));
    if (!namen.every((s) => textVon(s))) continue;
    const neu = namen.map((spalte, k) => {
      const auf2 = spalte.match(/^<div\b[^>]*>/)?.[0] ?? '';
      // Inhalt der Logo-Spalte ohne deren eigenes Rahmen-div
      const logoInnen = logos[k].slice((logos[k].match(/^<div\b[^>]*>/)?.[0] ?? '').length, -'</div>'.length);
      // Wie im sichtbaren Text: „Ortsfeuerwehr Börnichen/Erzgeb.“
      const name = ergaenzeOrtsname(textVon(spalte.match(/<h\d\b[^>]*>([\s\S]*?)<\/h\d>/i)?.[1] ?? ''));
      let rest = spalte.slice(auf2.length);
      if (name) {
        rest = rest.replace(
          /<a\b(?![^>]*\baria-label=)([^>]*\bw-btn\b[^>]*)>([\s\S]*?)<\/a>/gi,
          (_t, attr: string, innen: string) =>
            `<a aria-label="${textVon(innen)} ${name.replace(/"/g, '&quot;')}"${attr}>${innen}</a>`,
        );
      }
      return auf2 + logoInnen + rest;
    });
    let neueReiheB = reiheB;
    for (let k = spB.length - 1; k >= 0; k--) {
      neueReiheB = neueReiheB.slice(0, spB[k].start) + neu[k] + neueReiheB.slice(spB[k].ende);
    }
    /* Als Kacheln kennzeichnen (prose.css): Die Wappen auf
       /verband/feuerwehren waren unterschiedlich groß, Namen und Knöpfe
       standen dadurch versetzt. Mit weiteren Wehren wird die Reihe länger. */
    neueReiheB = neueReiheB.replace(/^(<div\b[^>]*\bclass=")/, '$1vv-logokarten ');
    out = out.slice(0, a.start) + out.slice(a.ende, b.start) + neueReiheB + out.slice(b.ende);
  }
  return out;
}

/**
 * Reste aus dem alten Baukasten, die ohne dessen Gestaltung falsch aussehen.
 *
 *  - Weiße Schrift (style="color: #ffffff"): Sie stand auf einem dunklen
 *    Hintergrund, den das Theme über us_custom_*-Klassen lieferte. Den gibt es
 *    hier nicht mehr, auf /ortsteil-gruenhainichen stand der Kontakt weiß auf
 *    Weiß. Bleibt nur, wo dasselbe style-Attribut selbst einen Hintergrund setzt.
 *  - Initiale <span class="first-letter">W</span>illkommen: Im Seitentext egal,
 *    in der Kurzbeschreibung stand daraus „W illkommen“ (Waldhof).
 *  - Pfeile aus Strich und Spitze („—>“ vor „Hier geht es direkt zur Website“,
 *    Gasthof Oehme, Waldhof) werden zu „→“. Der Gedankenstrich darin wäre
 *    sonst zum Komma geworden.
 *  - Baustellen-Hinweise ohne Inhalt („Die Seite befindet sich im Aufbau.
 *    Weitere Informationen folgen.“, Bauamt, Hauptamt, Bauen/Wohnen) fallen
 *    weg, aber nur, wenn das Element aus nichts anderem besteht. Ein bloßes
 *    „Informationen folgen“ bleibt: In der Datenschutzerklärung markiert es
 *    eine fehlende Pflichtangabe, das soll sichtbar bleiben.
 *  - Fließtext, der als h5/h6 ausgezeichnet ist („Bei Fragen zum Bauen bzw.
 *    Wohnen wenden Sie sich gern an …“), wird ein Absatz. Als Fließtext gilt:
 *    lang, ein Satz mit Ausrufe- oder Fragezeichen, ein Satz aus mindestens
 *    fünf Wörtern mit Punkt, oder ein Verweis darin. Kurze Zwischentitel wie
 *    „Gemeinde Börnichen/Erzgeb.:“ bleiben Überschriften.
 *  - Überschriften, auf die direkt eine weitere folgt, bleiben dagegen
 *    stehen: In Terminen und Neuigkeiten sind gestapelte Überschriften oft
 *    der Text selbst („Advent in der Mäuseburg“, „Beginn 15:00 Uhr“).
 *  - Überschriften direkt über dem Formular-Ersatz („Bitte ausfüllen“) passen
 *    nicht mehr zu einem Hinweis und fallen weg.
 *  - Eine Linie ganz am Ende hat nichts mehr zu trennen.
 */
const BAUSTELLE_RE =
  /^(?:(?:die|diese)\s+seite\s+(?:befindet\s+sich|ist)\s+(?:noch\s+)?im\s+aufbau[.!]?\s*|(?:weitere\s+informationen|informationen\s+hierzu)\s+folgen[.!]?\s*)+$/i;
function raeumeAltinhaltAuf(html: string, istSeite = false): string {
  let out = html;

  out = out.replace(/\bstyle="([^"]*)"/gi, (treffer, stil: string) => {
    if (/background/i.test(stil)) return treffer;
    const ohne = stil
      .replace(/(?:^|;)\s*color\s*:\s*(?:#fff(?:fff)?|white|rgba?\(\s*255\s*,\s*255\s*,\s*255\s*(?:,\s*1(?:\.0+)?\s*)?\))\s*(?:!important\s*)?(?=;|$)/gi, '')
      .replace(/^\s*;\s*/, '')
      .trim();
    if (ohne === stil.trim()) return treffer;
    return ohne ? `style="${ohne}"` : '';
  });

  out = out.replace(/<span\b[^>]*\bclass="first-letter"[^>]*>([^<]*)<\/span>/gi, '$1');

  // Pfeil: Strich (auch als Entity) unmittelbar vor der Spitze
  out = out.replace(/(?:&#821[12];|&[mn]dash;|[–—]|-{1,2})(?:\s|&nbsp;)?&gt;(\s|&nbsp;)?/g, '→ ');

  // Aufbau-Hinweise, auch kursiv ausgezeichnet
  out = out.replace(/<(p|h[1-6])\b[^>]*>((?:(?!<\/?\1\b)[\s\S])*?)<\/\1>/gi, (treffer, _t: string, innen: string) => {
    const text = decodeEntities(innen.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    return text && BAUSTELLE_RE.test(text) ? '' : treffer;
  });

  /* Nur auf Seiten und Einträgen (Ämter, Profile, Tourismus): In Neuigkeiten
     und Terminen sind h5/h6 oft gewollte Hervorhebung („Beginn 15 Uhr!“). */
  if (istSeite) out = out.replace(/<(h[56])\b([^>]*)>([\s\S]*?)<\/\1>/gi, (treffer, _tag: string, attr: string, innen: string) => {
    const text = decodeEntities(innen.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    const woerter = text.split(' ').filter(Boolean).length;
    const fliesstext =
      text.length > 70 ||
      /<a\b/i.test(innen) ||
      (/[!?]$/.test(text) && woerter >= 2) ||
      (/\.$/.test(text) && woerter >= 5);
    return fliesstext ? `<p${attr}>${innen}</p>` : treffer;
  });

  /* Dazwischen erlaubt: nur Rahmen-Tags und Leerraum, keine Kommentare (dort
     stehen unsere Kachel-Marken), keine Bilder. */
  const ZWISCHEN = String.raw`(?:\s|&nbsp;|<\/?(?:div|section|p|span|br|strong|em|b|i)\b[^>]*>)*`;

  out = out.replace(
    new RegExp(String.raw`<h[1-6]\b[^>]*>(?:(?!<\/h)[\s\S])*<\/h[1-6]>(${ZWISCHEN})(?=<p class="vv-hinweis vv-formersatz")`, 'gi'),
    '$1',
  );

  out = out.replace(/<hr\b[^>]*>((?:\s|<\/(?:div|section|p)>)*)$/i, '$1');
  return out;
}

/**
 * E-Mail-Adressen, die nur als Text im Inhalt stehen, anklickbar machen.
 * Auf /veranstaltung-einreichen stand „Senden Sie uns gern eine E-Mail an:
 * info@wildenstein.ws“ ohne Verweis. Text in bestehenden Verweisen bleibt
 * unberührt, ebenso alles in Attributen.
 */
function verlinkeMailadressen(html: string): string {
  if (!html.includes('@')) return html;
  let inLink = 0;
  return html.replace(/(<[^>]*>)|([^<]+)/g, (_t, tag?: string, text?: string) => {
    if (tag) {
      if (/^<a\b/i.test(tag)) inLink++;
      else if (/^<\/a>/i.test(tag)) inLink = Math.max(0, inLink - 1);
      return tag;
    }
    if (inLink || !text || !text.includes('@')) return text ?? '';
    return text.replace(
      /(^|[\s(:;,])([\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,})(?=$|[\s).,;:!?])/gi,
      (_m, davor: string, adresse: string) => `${davor}<a href="mailto:${adresse}">${adresse}</a>`,
    );
  });
}

/**
 * Formular des Veranstaltungs-Plugins (vw-events) ersetzen.
 *
 * Auf /veranstaltung-einreichen stand das Formular als bloßes Markup: ohne
 * Ziel, ohne das Plugin-Skript, ohne das Turnstile-Skript. Abschicken tat
 * nichts, und der Knopf „Jetzt einreichen“ auf /leben-freizeit/veranstaltungen
 * führte genau dorthin. Statt eines Formulars, das Angaben verschluckt, ein
 * Weg, der funktioniert: eine E-Mail mit vorbereitetem Betreff und denselben
 * Angaben, die das Formular abfragte.
 */
const MAIL_VERBAND = 'info@wildenstein.ws';
function ersetzeVeranstaltungsformular(html: string): string {
  if (!/<form\b[^>]*\bvw-events-form\b/i.test(html)) return html;
  const vorlage = [
    'Titel der Veranstaltung:',
    'Beschreibung:',
    'Beginn (Datum, Uhrzeit):',
    'Ende (Datum, Uhrzeit):',
    'Ort und Adresse:',
    'Ortsteil (Börnichen/Erzgeb., Borstendorf, Grünhainichen, Waldkirchen oder verbandsweit):',
    'Veranstalter und E-Mail des Veranstalters:',
    'Website oder Link zur Veranstaltung:',
    'Ihr Name und Ihre E-Mail-Adresse:',
    '',
    'Plakat oder Bild bitte als Anhang mitschicken (JPEG, PNG oder WebP, höchstens 10 MB).',
  ].join('\n');
  const href =
    `mailto:${MAIL_VERBAND}?subject=${encodeURIComponent('Veranstaltung einreichen')}` +
    `&body=${encodeURIComponent(vorlage)}`;
  const ersatz =
    '<div class="vv-hinweis vv-formersatz">' +
    '<p>Ihre Veranstaltung nehmen wir gern per E-Mail auf. Ein Klick auf den Knopf öffnet eine ' +
    'vorbereitete Nachricht mit allen Angaben, die wir brauchen: Titel, Beschreibung, Beginn und Ende, ' +
    'Ort, Ortsteil, Veranstalter und einen Ansprechpartner. Ein Plakat oder Bild können Sie anhängen.</p>' +
    `<p><a class="w-btn" href="${href}">Veranstaltung per E-Mail einreichen</a></p>` +
    `<p>Oder schreiben Sie direkt an <a href="mailto:${MAIL_VERBAND}">${MAIL_VERBAND}</a>. ` +
    'Jede Veranstaltung wird vor der Veröffentlichung von der Verwaltung geprüft.</p>' +
    '</div>';
  return html.replace(/<form\b[^>]*\bvw-events-form\b[\s\S]*?<\/form>/gi, ersatz);
}

function rewriteContentUrls(
  html: string,
  postSlugs: Set<string>,
  downloadKarte: Map<string, string> = new Map(),
  eventSlugs: Set<string> | null = null,
  /** Seite oder Eintrag (nicht Neuigkeit/Termin): siehe raeumeAltinhaltAuf */
  istSeite = false,
): string {
  const wpHost = WP_BASE.replace(/\/wp-json.*$/, '');
  let out = entferneToteBedienelemente(normalizeGalleries(html));
  out = fuehreLogoReihenZusammen(wandleBeitragsraster(out));
  // Nicht aufgelöste WPBakery-Shortcodes, die als Roh-Text durchrutschen:
  //  - [vc_raw_html]…base64…[/vc_raw_html] / [vc_raw_js] (meist Redirect-/Script-Stubs)
  //  - verwaiste [vc_*]/[/vc_*]-Tags
  out = out.replace(/\[vc_raw_(?:html|js)\][\s\S]*?\[\/vc_raw_(?:html|js)\]/gi, '');
  out = out.replace(/\[\/?vc_[a-z_]*[^\]]*\]/gi, '');

  /* Kurzcodes abgeschalteter Erweiterungen standen als Roh-Text auf der Seite
     — für Besucher lesbar. Achtung: Die Redaktion hat typografische
     Anführungszeichen („ “ ″), deshalb [^\]] statt [^"\]]. */
  // Facebook-Einbettungen laufen im statischen Build nicht — ersatzlos raus.
  out = out.replace(/\[custom-facebook-feed[^\]]*\]/gi, '');

  /* Akkordeon-Kurzcode: Der Titel ist Inhalt, kein Beiwerk. Auf
     /lebendigen-adventskalender stecken darin die 24 Gastgeber
     ("Kindergarten Borstel Borstendorf", "CDU Ortsverband") — 27.000 Zeichen
     Text ohne eine einzige Ueberschrift. Als h3 gibt es der Seite Gliederung
     und ein Themenmenue. Ein h3 mitten im Absatz schliesst dieser im Browser
     sauber ab. */
  /* Abschnitte ohne jeden Inhalt fallen samt Titel weg. Auf dem
     Adventskalender standen sonst „Förderverein Freibad Borstendorf“ und
     „Grundschule Waldkirchen“ direkt untereinander, als gehörte das Programm
     der Schule dem Förderverein. */
  out = out.replace(/\[ultimate_exp_section\b[^\]]*\]([\s\S]*?)\[\/ultimate_exp_section\]/gi, (treffer, innen: string) =>
    /<(img|iframe|video|table|a)\b/i.test(innen) || innen.replace(/<[^>]*>|&nbsp;|\s/g, '') ? treffer : '',
  );
  out = out.replace(/\[ultimate_exp_section\b([^\]]*)\]/gi, (_treffer, attr: string) => {
    const roh = attr.match(/\btitle\s*=\s*(?:&#\d+;|["'„“”])([\s\S]*?)(?:&#\d+;|["'„“”])/i)?.[1] ?? '';
    const titel = decodeEntities(roh.replace(/<[^>]*>/g, '')).trim();
    // h2, damit das Themenmenue sie aufgreift — es wertet nur h2 aus.
    return titel ? `<h2>${titel}</h2>` : '';
  });
  out = out.replace(/\[\/ultimate_exp_section\]/gi, '');
  /* Sicherheitsnetz fuer Kurzcodes abgeschalteter Erweiterungen, die als Text
     auf der Seite landen. Bedingung: ein Unterstrich im Namen — den haben alle
     Plugin-Kurzcodes ([dt_portfolio_slider], [vc_empty_space]), gewoehnlicher
     Text in eckigen Klammern ("[siehe unten]") dagegen nicht.
     Ausgenommen [dt_blog_posts_small]: Daraus wird spaeter eine echte
     Beitragsliste. Ohne die Ausnahme fiel /vergabeausschreibungen wieder auf
     die Leermeldung zurueck. */
  out = out.replace(/\[\/?([a-z][a-z0-9]*_[a-z0-9_]*)(?:\s[^\]]*)?\]/gi, (treffer, name: string) =>
    /^dt_blog_posts_small$/i.test(name) ? treffer : '',
  );

  // Contact Form 7: ohne WordPress kein Formular. Statt des Kurzcodes ein Weg,
  // der funktioniert. Dieselbe Adresse wie in Kopf, Fuß und auf der Startseite
  // (info@wildenstein.ws); hier stand vorher als einzige Stelle
  // info@vv-wildenstein.com. Die Klasse vv-formersatz markiert den Ersatz für
  // raeumeAltinhaltAuf (Überschrift „Bitte ausfüllen“ darüber fällt weg).
  out = out.replace(
    /\[contact-form-7[^\]]*\]/gi,
    '<p class="vv-hinweis vv-formersatz">Das Online-Formular steht hier nicht zur Verfügung. ' +
      `Schreiben Sie uns bitte an <a href="mailto:${MAIL_VERBAND}">${MAIL_VERBAND}</a>. ` +
      'Wir nehmen Ihre Angaben dann auf.</p>',
  );
  out = ersetzeVeranstaltungsformular(out);
  // Skripte/Stylesheets aus dem WP-Inhalt: laufen im statischen Build ohne die
  // Plugin-Abhängigkeiten nicht und würden als Roh-Text auf der Seite landen
  // (z. B. der jQuery-Dateibaum des Download-Managers).
  out = out.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  out = out.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, '');
  /* Auch <style>-Bloecke: Impreza legt zu jedem Portalgitter eigene Regeln in
     den Inhalt, teils mit !important (".usg_post_title_1{font-size:1rem
     !important}"). Die Gitter ersetzen wir durch eigene Darstellungen — die
     Regeln kaempfen dann gegen unser Stylesheet. Betraf /sperrungen,
     /verband/bauleitplanung und /leben-freizeit/gesundheit. */
  out = out.replace(/<style\b[\s\S]*?<\/style>/gi, '');
  out = out.replace(/<noscript\b[\s\S]*?<\/noscript>/gi, '');
  // Die echte Seiten-h1 liefert der Header — h1 im WP-Body → h2 (keine doppelte h1)
  out = out.replace(/<(\/?)h1(\s|>)/gi, '<$1h2$2');
  // Vor dem Umschreiben der Adressen: sonst wird aus ".../erlebnis@…" ein
  // relativer Pfad, dem man die E-Mail nicht mehr so leicht ansieht.
  out = repariereMailLinks(out);
  out = out.replace(/https?:\/\/(?:www\.|cms\.)?vv-wildenstein\.com\/wp-content/g, `${wpHost}/wp-content`);
  /* Bilder und Dateien aus der aufgeloesten Multisite: Sie lagen unter
     gruenhainichen.com/wp-content/uploads/sites/2/…, liegen aber auf dem
     zentralen Server. Unter der alten Adresse antwortet heute die neue
     statische Seite mit 404 — und weil die Verweise auf http lauten, haette
     ein Browser sie auf einer https-Seite ohnehin blockiert. Betraf neun
     eingebettete Bilder und eine PDF-Datei. */
  out = out.replace(
    /https?:\/\/(?:www\.)?(?:gruenhainichen\.com|boernichen\.de)\/wp-content/g,
    `${wpHost}/wp-content`,
  );
  /* Einfache UND doppelte Anführungszeichen: Der Download-Manager schreibt
     href='https://vv-wildenstein.com/download/…/' in einfachen. Auf
     /amter/hauptamt zeigten die Dateititel deshalb weiter auf die alte
     WordPress-Seite statt auf die Datei.
     Seit dem Go-Live erzeugt WordPress seine Links mit cms.vv-wildenstein.com
     (home_url). Die müssen genauso umgeschrieben werden, sonst führten
     Beitrags- und Kachellinks über die Sperre auf cms. ins Leere. */
  out = out.replace(
    /href=(["'])https?:\/\/(?:www\.|cms\.)?vv-wildenstein\.com(\/(?:(?!\1)[\s\S])*)?\1/g,
    (match, _q: string, rawPath?: string) => {
      const path = rawPath ?? '/';
      // wp-content/wp-json/wp-login/wp-admin niemals relativieren
      if (/^\/wp-/.test(path)) return match;
      /* Alter Permalink-Präfix /blog/… aus einer früheren WordPress-Struktur.
         /blog/amter/bauamt-liegenschaften ist heute /amter/bauamt-liegenschaften. */
      const ohneBlog = path.replace(/^\/blog(?=\/)/, '');

      // Download-Manager-Seiten gibt es hier nicht → direkt auf die Datei
      const dl = path.match(/^\/download\/([^/?#]+)\/?$/i)?.[1];
      if (dl) {
        const datei = downloadKarte.get(decodeURIComponent(dl)) ?? downloadKarte.get(dl);
        if (datei) return `href="${datei}"`;
      }
      // erster Pfad-Teil ohne Slashes/Anker/Query
      const first = ohneBlog.replace(/^\//, '').split(/[/?#]/)[0];
      if (first && LINK_REMAP[first] !== undefined) return `href="${LINK_REMAP[first]}"`;

      /* Beitrags-Permalinks (/{slug}/) → interne News-Detailseite.
         Sonderzeichen machen dabei Ärger: Im Verweis steht „…-nach-§-3-abs-2-…"
         ausgeschrieben, WordPress liefert den Slug prozentkodiert, und gebaut
         wird er entschärft als „…-nach-3-abs-2-…". Deshalb beide Formen prüfen
         — der Umweg über encodeURIComponent bringt das ausgeschriebene § in
         die Form, die entschaerfeSlug erwartet. Auf /verband/bauleitplanung
         liefen zwei von sechs Bekanntmachungen deshalb ins Leere. */
      /* Steht der Pfad schon prozentkodiert im Inhalt („…-nach-%c2%a7-3-…"),
         darf er nicht ein zweites Mal kodiert werden: Aus encodeURIComponent
         wurde „%25c2%25a7" und daraus „…-nach-c2-a7-3-…", das es nicht gibt.
         Deshalb alle drei Formen der Reihe nach probieren. */
      const alsSlug = [first, entschaerfeSlug(first), entschaerfeSlug(encodeURIComponent(first))].find(
        (s) => s && postSlugs.has(s),
      );
      if (alsSlug) return `href="/neuigkeiten/${alsSlug}"`;

      // Prozent-kodierte Pfade, die zu keiner gebauten Seite führen: absolut
      // lassen, statt auf einen Pfad zu zeigen, den es hier nicht gibt.
      if (path.includes('%')) return match;
      return `href="${ohneBlog}"`;
    },
  );
  /* Verweise auf Download-Seiten, die schon relativ im Inhalt stehen (ohne
     Domain) — die Regel oben greift nur bei absoluten Adressen. */
  out = out.replace(/href=(["'])\/download\/([^"'/?#]+)\/?\1/gi, (match, _q: string, kuerzel: string) => {
    const datei = downloadKarte.get(decodeURIComponent(kuerzel)) ?? downloadKarte.get(kuerzel);
    return datei ? `href="${datei}"` : match;
  });

  /* Erst nach den href-Umschreibungen: Die Dateilinks, die hier entstehen,
     sind fertig. Ein ?wpdmdl=… auf der Startseite von vv-wildenstein.com
     machte die Regel oben sonst zu einem relativen "/?wpdmdl=…", das auf
     dieser Website ins Leere läuft. */
  out = wpdmKartenUmbauen(out, downloadKarte, wpHost);
  out = entschaerfeVeranstaltungsLinks(out, eventSlugs);
  out = bereinigeTerminZeilen(out);
  out = entferneLeerstellen(trennlinienAusStrichen(out));
  out = verlinkeMailadressen(raeumeAltinhaltAuf(out, istSeite));
  out = youtubeZweiKlick(emojisAlsText(out));

  // Zum Schluss: Erst jetzt — nach dem Entfernen von Skripten, Stylesheets
  // und Kurzcode-Resten — steht fest, welche Spalte wirklich leer ist.
  return ergaenzeOrtsnameInHtml(entferneLeereSpalten(out));
}

/* ----------------------------------------------------------------
 * Seiten — die kompletten Inhaltsseiten des Verbands.
 * Quelle der Wahrheit bleibt WordPress: Redaktion pflegt im Backend,
 * jeder Build zieht den aktuellen Stand (Auto-Deploy via Webhook/Zeitplan).
 * ---------------------------------------------------------------- */

/** Kontaktdaten aus den Impreza-Custom-Feldern (mu-Plugin vv-rest-profilfelder). */
export interface VvKontakt {
  fuehrende_person?: string;
  strasse_hausnummer?: string;
  plz_ort?: string;
  telefon?: string;
  email?: string;
  website?: string;
  /** nur bei Vereinen: Mitgliederzahl */
  mitglieder?: string;
  /** Ämter: Funktion des Ansprechpartners (z. B. „Sachbearbeiterin") */
  funktion?: string;
  /** Ämter: mehrzeilige Anschrift (statt Straße/PLZ getrennt) */
  anschrift?: string;
  /** Sprech-/Öffnungszeiten als Redaktions-Freitext */
  oeffnungszeiten?: string;
  fax?: string;
  mobil?: string;
  email2?: string;
  informationen?: string;
  sonstiges?: string;
}

export interface VvGalleryImage {
  url: string;
  full: string;
  alt: string;
}

export interface WPPageItem {
  id: number;
  slug: string;
  /** Hierarchischer Pfad wie im Original (URL-Parität für den Day-X-Umzug) */
  path: string;
  title: string;
  contentHtml: string;
  breadcrumb: Array<{ title: string; path: string }>;
  /** WP-Eltern-ID (0 = keine) — für die Kind-Seiten-Kachelgitter der Hubs */
  parentId: number;
  /** True, wenn die Seite ein Impreza-`us_grid`-Portalgitter enthielt
   *  (das wir entfernt haben) → Signal, ein natives Kachelgitter zu rendern. */
  hadHubGrid: boolean;
  /** Kacheln, die im entfernten Grid standen (Titel + Ziel) — Fallback-Quelle */
  gridTiles?: HubTile[];
  /** Dieselben Kacheln je Gitter, in Textreihenfolge (Marke KACHEL_MARKE(n) im Inhalt) */
  gridGruppen?: HubTile[][];
  /** Kontaktdaten (Ämter/Profile/Vereine/Tourismus) — bei diesen CPTs steht der
   *  eigentliche Inhalt in Custom-Feldern, nicht im post_content. */
  kontakt?: VvKontakt;
  /** Zusatzbilder aus „Erweiterte Einstellungen" */
  gallery?: VvGalleryImage[];
  /** Beitragsbild */
  image?: string;
  /** Beitragsbild ist ein breites Banner (Logo) — nicht beschneiden */
  imageBreit?: boolean;
  /** Was in der rechten Spalte der alten Seite stand (Suche, Kontaktblock).
   *  Ist aus contentHtml herausgenommen; die Seite stellt es selbst dar. */
  alteSeitenleiste?: AlteSeitenleiste;
}

export interface AlteSeitenleiste {
  /** Das alte WordPress-Suchfeld stand dort */
  suche: boolean;
  /** Kontakt-/Öffnungszeiten-Text der Spalte (HTML), falls vorhanden */
  kontaktHtml?: string;
  /** E-Mail-Adressen daraus — damit lässt sich das zuständige Amt finden */
  emails: string[];
}

/**
 * Impreza-`us_grid`-Portalgitter aus dem Content entfernen.
 * Diese dynamischen Gitter überstehen den statischen REST-Schnappschuss nicht:
 * Die Abfrage fällt oft auf einen generischen „letzte Beiträge"-Satz zurück
 * (Amtsblatt-PDFs statt Tourismus) und ohne Impreza-CSS werden bildlose
 * Kacheln zu riesigen Leerkästen. Wir ersetzen sie durch native Kachelgitter
 * (siehe VvHubGrid), die aus den echten Daten gespeist werden.
 * Entfernt den kompletten, balancierten <div class="…us_grid…">-Block.
 */
/**
 * Kacheln aus einem gerenderten Impreza-Grid lesen (Titel, Ziel, Bild).
 * Damit geht der Inhalt der Portalgitter NICHT verloren: Was das alte Grid
 * anzeigte, rendern wir als natives Kachelgitter nach.
 */
function extractGridTiles(gridHtml: string): HubTile[] {
  const tiles: HubTile[] = [];
  const seen = new Set<string>();
  for (const m of gridHtml.matchAll(/<article\b[^>]*class="[^"]*w-grid-item[^"]*"[\s\S]*?<\/article>/gi)) {
    const item = m[0];
    // Titel steht je nach Layout in <h2 …post_title> mit Link ODER in einem
    // schlichten <div class="…post_title"> ganz ohne Link (dann über die ID).
    const titleMatch =
      item.match(/<(?:h\d|div)[^>]*class="[^"]*post_title[^"]*"[^>]*>([\s\S]*?)<\/(?:h\d|div)>/i);
    if (!titleMatch) continue;
    const title = ergaenzeOrtsname(decodeEntities(stripHtml(titleMatch[1])));
    if (!title) continue;

    // Ziel: eigener Titel-Link, sonst Bild-Link — Taxonomie-Links (…/gemeindeteil/…)
    // taugen nicht als Ziel, dann bleibt die Auflösung über sourceId.
    const hrefRaw =
      titleMatch[1].match(/<a[^>]*href="([^"]+)"/i)?.[1] ??
      item.match(/class="[^"]*post_image[^"]*"[\s\S]*?<a[^>]*href="([^"]+)"/i)?.[1] ??
      '';
    const href = hrefRaw.replace(/^https?:\/\/(?:www\.|cms\.)?vv-wildenstein\.com/i, '').trim();
    const brauchbar =
      href !== '' &&
      !/^\/?$/.test(href) &&
      !/\/(download|gemeindeteil|category|tag|anliegen)\//i.test(href) &&
      !/^(https?:)?\/\//i.test(href);

    const sourceId = Number(item.match(/\bdata-id="(\d+)"/i)?.[1] ?? 0) || undefined;
    if (!brauchbar && !sourceId) continue;

    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const img = item.match(/class="[^"]*post_image[^"]*"[\s\S]*?<img[^>]+src="([^"]+)"/i);
    tiles.push({
      title,
      href: brauchbar ? href : '',
      image: img && !isPlaceholderUrl(img[1]) ? img[1] : undefined,
      sourceId,
    });
  }
  return tiles;
}

/**
 * Kachel-Verweise auf denselben Stand bringen wie die Verweise im Fliesstext.
 *
 * extractGridTiles liest die Original-Permalinks aus dem WP-Schnappschuss
 * ("/bundesweiter-warntag-.../"). Beitraege liegen hier aber unter
 * /neuigkeiten/<slug>. Im Fliesstext macht rewriteContentUrls das schon; die
 * Kacheln liefen daran vorbei — auf /verband/neuigkeiten zeigten dadurch 29
 * von 29 Kacheln ins Leere.
 */
function kachelZieleUmschreiben(tiles: HubTile[], postSlugs: Set<string>): HubTile[] {
  return tiles.map((t) => {
    if (!t.href) return t;
    const erstes = t.href.replace(/^\//, '').split('/')[0];
    if (erstes && postSlugs.has(erstes)) return { ...t, href: `/neuigkeiten/${erstes}` };
    return t;
  });
}

/** Ende des balancierten <div>-Blocks, der bei `start` beginnt (-1 = unbalanciert). */
function divEnde(html: string, start: number): number {
  const tag = /<\/?div\b[^>]*>/gi;
  tag.lastIndex = start;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(html)) !== null) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  return -1;
}

/**
 * Die rechte Spalte der alten Seiten herauslösen.
 *
 * Auf den Tourismus-Übersichten stand im alten Theme rechts eine mitlaufende
 * Spalte mit dem WordPress-Suchfeld und einem Textblock „Kontaktdaten" samt
 * Öffnungszeiten. Ohne das Theme-CSS landete beides als ungestaltetes
 * Formular und langer Textblock UNTER den Kacheln. Hier wird es aus dem
 * Fließtext genommen und als Angabe zurückgegeben; die Seite zeigt dafür eine
 * eigene Suche über den Kacheln und eine Kontaktkarte rechts.
 *
 * Eine Spalte wird nur entfernt, wenn sie ausschließlich aus Suchfeld,
 * Kontaktdaten und Öffnungszeiten besteht. Steht dort anderes, bleibt sie.
 * Das Suchfeld selbst wird überall entfernt: Es suchte auf der alten Seite
 * und führte aus der neuen heraus.
 */
function trenneAlteSeitenleiste(html: string): { html: string; leiste?: AlteSeitenleiste } {
  let out = html;
  let suche = false;
  for (let guard = 0; guard < 10; guard++) {
    const m = /<div\b[^>]*class="[^"]*\bwidget_search\b[^"]*"[^>]*>/i.exec(out);
    if (!m) break;
    const ende = divEnde(out, m.index);
    if (ende === -1) break;
    out = out.slice(0, m.index) + out.slice(ende);
    suche = true;
  }

  let kontaktHtml: string | undefined;
  const spalte = /<div\b[^>]*class="[^"]*\bvc_col-sm-(?:3|4)\b[^"]*"[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = spalte.exec(out)) !== null) {
    const ende = divEnde(out, m.index);
    if (ende === -1) break;
    const block = out.slice(m.index, ende);
    const text = stripHtml(block).replace(/\s+/g, ' ').trim();
    const istKontakt = /kontaktdaten|öffnungszeiten|sprechzeiten/i.test(text);
    // Nur Kontakt + Zeiten (oder gar nichts mehr) — sonst nicht anfassen.
    const rest = text
      .replace(/kontaktdaten|öffnungszeiten:?|sprechzeiten:?/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const nurKontakt = istKontakt && !/<(img|table|iframe|form)\b/i.test(block) && rest.length < 700;
    if (!nurKontakt && text.length > 0) continue;
    /* Ohne Text heißt nicht leer: Auf /verband/feuerwehren standen die vier
       Wappen in Spalten ganz ohne Text und verschwanden hier mit. */
    if (!istKontakt && /<(img|iframe|video|table|svg)\b/i.test(block)) continue;
    // Den ganzen Block behalten, nicht nur die Textspalten: Auf der Kita-Seite
    // stand der zweite Kontakt (Kita Wunderland) in Feldern außerhalb davon.
    if (istKontakt) kontaktHtml = (kontaktHtml ?? '') + block;
    out = out.slice(0, m.index) + out.slice(ende);
    spalte.lastIndex = m.index;
  }

  if (!suche && !kontaktHtml) return { html: out };
  const emails = [
    ...new Set(
      [...(kontaktHtml ?? '').matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((e) => e[0].toLowerCase()),
    ),
  ];
  return { html: out, leiste: { suche, kontaktHtml, emails } };
}

/**
 * Impreza-Reiter (w-tabs) in Aufklapp-Abschnitte umwandeln.
 *
 * Ohne das Theme-Skript funktionierten die Reiter nicht: Auf
 * /tourismus_uebersicht/aktivitaeten stand die Reiterleiste als Wortsalat
 * „BorstendorfGrünhainichenWaldkirchen" über dem Text, und alle drei
 * Abschnitte liefen ohne Trennung untereinander. Jetzt wird jeder Abschnitt
 * ein <details> mit seinem Titel; der erste ist offen.
 */
function wandleImprezaReiter(html: string): string {
  let out = html;
  for (let guard = 0; guard < 20; guard++) {
    const start = /<div\b[^>]*class="[^"]*\bw-tabs\b[^"]*"[^>]*>/i.exec(out);
    if (!start) break;
    const ende = divEnde(out, start.index);
    if (ende === -1) break;
    const block = out.slice(start.index, ende);
    const abschnitte: string[] = [];
    const sektion = /<div\b[^>]*class="[^"]*\bw-tabs-section\b(?![-\w])[^"]*"[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = sektion.exec(block)) !== null) {
      const e = divEnde(block, m.index);
      if (e === -1) break;
      const teil = block.slice(m.index, e);
      const titel = stripHtml(teil.match(/class="[^"]*\bw-tabs-section-title\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '').trim();
      const innenStart = /<div\b[^>]*class="[^"]*\bw-tabs-section-content-h\b[^"]*"[^>]*>/i.exec(teil);
      let inhalt = '';
      if (innenStart) {
        const ie = divEnde(teil, innenStart.index);
        if (ie !== -1) inhalt = teil.slice(innenStart.index + innenStart[0].length, ie - '</div>'.length);
      }
      if (titel || inhalt.trim()) {
        abschnitte.push(
          `<details class="vv-aufklapp"${abschnitte.length === 0 ? ' open' : ''}><summary>${titel || 'Mehr'}</summary><div class="vv-aufklapp__inhalt">${inhalt}</div></details>`,
        );
      }
      sektion.lastIndex = e;
    }
    out = out.slice(0, start.index) + abschnitte.join('') + out.slice(ende);
  }
  return out;
}

/** Platzhalter für die Stelle, an der Gitter Nr. n im Text stand. */
export const KACHEL_MARKE = (n: number) => `<!--vv-kacheln:${n}-->`;
export const KACHEL_MARKE_RE = /<!--vv-kacheln:(\d+)-->/g;

function stripUsGrids(html: string): {
  html: string;
  had: boolean;
  tiles: HubTile[];
  /** Kacheln je Gitter in Textreihenfolge (für die Darstellung an Ort und Stelle) */
  gruppen: HubTile[][];
} {
  let out = html;
  let had = false;
  const tiles: HubTile[] = [];
  const gruppen: HubTile[][] = [];
  for (let guard = 0; guard < 50; guard++) {
    const start = /<div\b[^>]*\bus_grid\b[^>]*>/i.exec(out);
    if (!start) break;
    had = true;
    const end = divEnde(out, start.index);
    if (end === -1) break; // unbalanciert → abbrechen, Rest unangetastet lassen
    const gitter = extractGridTiles(out.slice(start.index, end));
    tiles.push(...gitter);
    /* Die Stelle merken: Seiten mit mehreren Gittern unter eigenen
       Überschriften (Kita-Seite: Grünhainichen / Börnichen; Freizeit:
       Vereine / Sportmöglichkeiten) zeigen jede Gruppe dort, wo sie stand. */
    out = out.slice(0, start.index) + KACHEL_MARKE(gruppen.length) + out.slice(end);
    gruppen.push(gitter);
  }
  // Über mehrere Grids einer Seite hinweg deduplizieren
  const seen = new Set<string>();
  const uniq = tiles.filter((t) => {
    const k = t.title.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { html: out, had, tiles: uniq, gruppen };
}

interface WPPageRaw {
  id: number;
  slug: string;
  parent: number;
  title: { rendered: string };
  content: { rendered: string };
}

/** Seiten, die im neuen Frontend NICHT generiert werden. */
const EXCLUDED_PAGE_SLUGS = new Set([
  '5-creative-2',                    // alte Impreza-Startseite (haben eine eigene)
  'verwaltungsverband-wildenstein-2', // Entwurfs-Kopie der Startseite
  'test-formular',                   // Testseite
  'lebendigen-adventskalender-2',    // "VORSCHAU"-Duplikat
  'cookie-policy-eu',                // Complianz-Seite (statische Site setzt keine Cookies)
  'maengel-melder',                  // ersetzt durch melder.vv-wildenstein.com
]);

export async function fetchWordPressPages(): Promise<WPPageItem[]> {
  const url = new URL(`${WP_BASE}/pages`);
  url.searchParams.set('per_page', '100');
  url.searchParams.set('_fields', 'id,slug,parent,title,content');

  const res = await fetch(url.toString(), {
    headers: { Accept: 'application/json', ...buildAuthHeader() },
  });
  if (!res.ok) {
    // Bewusst hart scheitern: lieber Build-Abbruch (alter Stand bleibt live)
    // als ein Deployment ohne Inhaltsseiten.
    throw new Error(`WP REST pages ${res.status} ${res.statusText}`);
  }
  const raw = (await res.json()) as WPPageRaw[];
  const postSlugs = await ensurePostSlugs();
  const downloadKarte = await ensureDownloadKarte();
  const eventSlugs = await ensureEventSlugs();
  const byId = new Map(raw.map((p) => [p.id, p]));

  function chain(p: WPPageRaw): WPPageRaw[] {
    const out: WPPageRaw[] = [p];
    let cur = p;
    while (cur.parent) {
      const parent = byId.get(cur.parent);
      if (!parent) break;
      out.unshift(parent);
      cur = parent;
    }
    return out;
  }

  return raw
    .filter((p) => !EXCLUDED_PAGE_SLUGS.has(p.slug))
    .map((p) => {
      const parents = chain(p);
      const path = '/' + parents.map((x) => x.slug).join('/');
      const stripped = stripUsGrids(p.content.rendered);
      const getrennt = trenneAlteSeitenleiste(wandleImprezaReiter(stripped.html));
      return {
        id: p.id,
        slug: p.slug,
        path,
        parentId: p.parent,
        hadHubGrid: stripped.had,
        gridTiles: kachelZieleUmschreiben(stripped.tiles, postSlugs),
        gridGruppen: stripped.gruppen.map((g) => kachelZieleUmschreiben(g, postSlugs)),
        title: ergaenzeOrtsname(decodeEntities(stripHtml(p.title.rendered).trim())),
        contentHtml: rewriteContentUrls(getrennt.html, postSlugs, downloadKarte, eventSlugs, true),
        alteSeitenleiste: getrennt.leiste,
        breadcrumb: parents.slice(0, -1).map((x) => ({
          title: ergaenzeOrtsname(decodeEntities(stripHtml(x.title.rendered).trim())),
          path: '/' + chain(x).map((y) => y.slug).join('/'),
        })),
      };
    });
}

/* ----------------------------------------------------------------
 * Custom Post Types — Ämter, Tourismus-Einträge, Vereine, Profile.
 * Flache Permalinks: /{prefix}/{slug}/ (wie im Original-WordPress).
 * ---------------------------------------------------------------- */

const CPT_SOURCES: Array<{
  restBase: string;
  pathPrefix: string;
  crumb: { title: string; path: string };
  /** Weitere Stufen hinter crumb, z. B. die Vereinsliste unter Leben & Freizeit */
  zwischen?: Array<{ title: string; path: string }>;
  /** Beitragsbild nur für die Kachel der Übersicht, nicht groß über dem Text. */
  ohneKopfbild?: boolean;
}> = [
  { restBase: 'amter',     pathPrefix: 'amter',     crumb: { title: 'Verwaltung',       path: '/verwaltung' } },
  { restBase: 'tourismus', pathPrefix: 'tourismus', crumb: { title: 'Tourismus',        path: '/tourismus_uebersicht' } },
  /* Vereine: Die Brotkrumen zeigten nur „Startseite › Leben & Freizeit“, der
     Weg zurück zur Vereinsliste fehlte (/verein/fanfarenzug-gruenhainichen-e-v/). */
  { restBase: 'verein',    pathPrefix: 'verein',    crumb: { title: 'Leben & Freizeit', path: '/leben-freizeit' },
    zwischen: [{ title: 'Vereine', path: '/leben-freizeit/freizeit/vereine' }] },
  { restBase: 'profile',   pathPrefix: 'profile',   crumb: { title: 'Wirtschaft',       path: '/wirtschaft' } },
  /* Projekte waren bis November 2026 Unterseiten von /projekte. Seit dem
     Inhaltstyp „projekt" (mu-Plugin vv-projekte.php) kommen sie von hier, unter
     denselben Adressen. Das Beitragsbild steht bei ihnen meist schon im Text
     (Plakat, Logo): als Kopfbild darüber wäre es doppelt. */
  { restBase: 'projekte',  pathPrefix: 'projekte',  crumb: { title: 'Projekte',         path: '/projekte' }, ohneKopfbild: true },
];

/**
 * Die CPT-Seiten werden inzwischen von mehreren Seiten gebraucht (Detailrouten
 * und die vier Übersichten). Ergebnis einmal pro Build merken, statt die
 * REST-API mehrfach abzufragen.
 */
let cptPagesPromise: Promise<WPPageItem[]> | null = null;
export function fetchWordPressCptPages(): Promise<WPPageItem[]> {
  if (!cptPagesPromise) cptPagesPromise = ladeCptPages();
  return cptPagesPromise;
}

async function ladeCptPages(): Promise<WPPageItem[]> {
  const out: WPPageItem[] = [];
  const postSlugs = await ensurePostSlugs();
  const downloadKarte = await ensureDownloadKarte();
  const eventSlugs = await ensureEventSlugs();
  for (const src of CPT_SOURCES) {
    // Bis zu 2 Seiten à 100 — deckt alle aktuellen Bestände (max 60)
    for (let pageNo = 1; pageNo <= 2; pageNo++) {
      const url = new URL(`${WP_BASE}/${src.restBase}`);
      url.searchParams.set('per_page', '100');
      url.searchParams.set('page', String(pageNo));
      // vv_kontakt/vv_gallery liefert das mu-Plugin vv-rest-profilfelder. Bei
      // Profilen, Vereinen und Tourismus-Einträgen steht der eigentliche Inhalt
      // (Ansprechpartner, Adresse, Telefon …) NUR dort — post_content ist leer.
      url.searchParams.set('_embed', 'wp:featuredmedia');
      const res = await fetch(url.toString(), {
        headers: { Accept: 'application/json', ...buildAuthHeader() },
      });
      if (!res.ok) {
        if (pageNo > 1) break; // keine weitere Seite vorhanden
        throw new Error(`WP REST ${src.restBase} ${res.status} ${res.statusText}`);
      }
      const raw = (await res.json()) as Array<
        WPPageRaw & { vv_kontakt?: VvKontakt; vv_gallery?: VvGalleryImage[] } & WPCptEmbed
      >;
      for (const p of raw) {
        const stripped = stripUsGrids(p.content?.rendered ?? '');
        stripped.html = wandleImprezaReiter(stripped.html);
        const kontakt = bereinigeKontakt(p.vv_kontakt);
        const contentHtml = rewriteContentUrls(stripped.html, postSlugs, downloadKarte, eventSlugs, true);
        /* Dasselbe Foto nicht zweimal: Auf „Das historische Schachdorf
           Borstendorf“ (-2) stand das Beitragsbild oben groß und im Text noch
           einmal klein, bei der Grundschule oben und als einziges Bild der
           Galerie. Verglichen wird über die Datei ohne Größenangabe
           (-239x300, -scaled). Steht es im Text, entfällt das Kopfbild (der
           Text hat es an seiner Stelle); in der Galerie entfällt die Kopie. */
        let kopf = src.ohneKopfbild ? undefined : cptImage(p);
        if (kopf) {
          const basis = imageBaseName(kopf);
          const imText = [...contentHtml.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].some(
            (m) => imageBaseName(m[1]) === basis,
          );
          if (imText) kopf = undefined;
        }
        const galerie = (Array.isArray(p.vv_gallery) ? p.vv_gallery : []).filter(
          (g) => !kopf || ![g.full, g.url].some((u) => u && imageBaseName(u) === imageBaseName(kopf!)),
        );
        out.push({
          id: p.id,
          slug: p.slug,
          path: `/${src.pathPrefix}/${p.slug}`,
          parentId: 0,
          hadHubGrid: stripped.had,
          gridTiles: kachelZieleUmschreiben(stripped.tiles, postSlugs),
          gridGruppen: stripped.gruppen.map((g) => kachelZieleUmschreiben(g, postSlugs)),
          title: ergaenzeOrtsname(decodeEntities(stripHtml(p.title.rendered).trim())),
          contentHtml,
          breadcrumb: [src.crumb, ...(src.zwischen ?? [])],
          kontakt: kontakt && Object.keys(kontakt).length ? kontakt : undefined,
          gallery: galerie.length ? galerie : undefined,
          image: kopf,
          imageBreit: kopf ? cptImageIstBreit(p) : undefined,
        });
      }
      if (raw.length < 100) break;
    }
  }
  return out;
}

/* ----------------------------------------------------------------
 * Hub-Kacheln — echte Datenquellen für die Übersichtsseiten, die
 * die entfernten Impreza-`us_grid`-Portalgitter ersetzen.
 * ---------------------------------------------------------------- */

export interface HubTile {
  title: string;
  href: string;
  image?: string;
  /** Kleine Fassung des Beitragsbilds (Logo) für Verzeichnislisten */
  logo?: string;
  /** Kategorie-Kürzel (tourismus_kat, profilkategorie, projektkategorie) */
  kats?: string[];
  /** Anzeigenamen der Kategorien (z. B. „Handwerk") — für gruppierte Listen */
  katNamen?: string[];
  /** WP-Post-ID (aus `data-id` eines Grid-Items) — um das Ziel aufzulösen,
   *  wenn die Kachel im Original keinen eigenen Link hatte. */
  sourceId?: number;
  /** Redaktionsfelder für Listen-Darstellungen (Ämter, Gewerbe): Ohne sie
   *  müsste man jede Kachel anklicken, um Ansprechpartner oder Telefonnummer
   *  zu sehen. */
  kontakt?: VvKontakt;
}

interface WPCptEmbed {
  slug: string;
  title: { rendered: string };
  _embedded?: {
    'wp:featuredmedia'?: Array<{
      source_url?: string;
      mime_type?: string;
      media_details?: {
        width?: number;
        height?: number;
        sizes?: Record<string, { source_url: string }>;
      };
    }>;
    'wp:term'?: Array<Array<{ slug: string; name?: string; taxonomy: string }>>;
  };
}

/**
 * Ist das Beitragsbild ein breites Banner (Firmenlogo) statt eines Fotos?
 *
 * Das Logo der GRUENPERGA Papier GmbH ist 900 x 194 Pixel. Als Kopfbild ueber
 * die volle Inhaltsbreite gezogen und auf 380 Pixel Hoehe beschnitten sah es
 * aus wie ein Fehler. Ab etwa 2,2:1 wird ein Bild deshalb nicht beschnitten,
 * sondern klein und mittig gesetzt.
 */
function cptImageIstBreit(item: WPCptEmbed): boolean {
  const md = item._embedded?.['wp:featuredmedia']?.[0]?.media_details;
  const b = md?.width ?? 0;
  const h = md?.height ?? 0;
  return b > 0 && h > 0 && b / h > 2.2;
}

/** Beitragsbild in kleiner Größe: In der Gewerbeliste steht es als Logo
    in einem 64-px-Kasten, die große Fassung wäre dort Verschwendung. */
function cptLogo(item: WPCptEmbed): string | undefined {
  const media = item._embedded?.['wp:featuredmedia']?.[0];
  if (!media || !media.source_url) return undefined;
  if (media.mime_type && !media.mime_type.startsWith('image/')) return undefined;
  const sizes = media.media_details?.sizes ?? {};
  const url = sizes['medium']?.source_url ?? sizes['thumbnail']?.source_url ?? media.source_url;
  if (isPlaceholderUrl(url)) return undefined;
  const wpHost = WP_BASE.replace(/\/wp-json.*$/, '');
  return url.replace(/https?:\/\/(?:www\.|cms\.)?vv-wildenstein\.com/g, wpHost);
}

function cptImage(item: WPCptEmbed): string | undefined {
  const media = item._embedded?.['wp:featuredmedia']?.[0];
  if (!media || !media.source_url) return undefined;
  if (media.mime_type && !media.mime_type.startsWith('image/')) return undefined;
  const sizes = media.media_details?.sizes ?? {};
  const url =
    sizes['medium_large']?.source_url ??
    sizes['large']?.source_url ??
    sizes['medium']?.source_url ??
    media.source_url;
  if (isPlaceholderUrl(url)) return undefined;
  const wpHost = WP_BASE.replace(/\/wp-json.*$/, '');
  return url.replace(/https?:\/\/(?:www\.|cms\.)?vv-wildenstein\.com/g, wpHost);
}

async function fetchCptTiles(
  restBase: string,
  pathPrefix: string,
  /** Taxonomie, deren Begriffe mitgelesen werden (Tourismus-Filter, Branchenliste) */
  taxonomie?: string,
): Promise<HubTile[]> {
  const url = new URL(`${WP_BASE}/${restBase}`);
  url.searchParams.set('per_page', '100');
  url.searchParams.set('_embed', taxonomie ? 'wp:featuredmedia,wp:term' : 'wp:featuredmedia');
  const res = await fetch(url.toString(), {
    headers: { Accept: 'application/json', ...buildAuthHeader() },
  });
  if (!res.ok) return [];
  const raw = (await res.json()) as Array<WPCptEmbed & { vv_kontakt?: VvKontakt }>;
  const tiles = raw.map((item) => {
    const begriffe = taxonomie
      ? (item._embedded?.['wp:term'] ?? []).flat().filter((t) => t.taxonomy === taxonomie)
      : [];
    const kats = taxonomie ? begriffe.map((t) => t.slug) : undefined;
    const katNamen = taxonomie
      ? begriffe.map((t) => ergaenzeOrtsname(decodeEntities(t.name ?? t.slug)))
      : undefined;
    // Leere Felder aussortieren, damit die Liste nicht mit Nichts rechnet
    const kontakt = bereinigeKontakt(item.vv_kontakt);
    return {
      title: ergaenzeOrtsname(decodeEntities(stripHtml(item.title.rendered).trim())),
      href: `/${pathPrefix}/${item.slug}`,
      image: cptImage(item),
      logo: cptLogo(item),
      kats,
      katNamen: katNamen && katNamen.length ? katNamen : undefined,
      kontakt: kontakt && Object.keys(kontakt).length ? kontakt : undefined,
    } as HubTile;
  });
  // Nach Titel deduplizieren (WP hat „…-2"-Dubletten) — Variante MIT Bild gewinnt.
  const byTitle = new Map<string, HubTile>();
  for (const t of tiles) {
    const key = t.title.toLowerCase();
    const existing = byTitle.get(key);
    if (!existing || (!existing.image && t.image)) byTitle.set(key, t);
  }
  return [...byTitle.values()];
}

export interface HubSources {
  amter: HubTile[];
  profile: HubTile[];
  tourismus: HubTile[];
  /** Inhaltstyp „projekt", neueste zuerst; `katNamen` aus den Projektkategorien */
  projekte: HubTile[];
}

/** Einmal pro Build alle CPT-Kachelquellen für die Hub-Seiten laden. */
export async function fetchHubSources(): Promise<HubSources> {
  const [amter, profile, tourismus, projekte] = await Promise.all([
    fetchCptTiles('amter', 'amter'),
    fetchCptTiles('profile', 'profile', 'profilkategorie'),
    fetchCptTiles('tourismus', 'tourismus', 'tourismus_kat'),
    fetchCptTiles('projekte', 'projekte', 'projektkategorie'),
  ]);
  return { amter, profile, tourismus, projekte };
}

/* ----------------------------------------------------------------
 * Events — vw-events Plugin (Namespace vw-events/v1)
 * ---------------------------------------------------------------- */

const VW_EVENTS_BASE =
  (import.meta.env.PUBLIC_VW_EVENTS_BASE as string | undefined) ??
  (typeof process !== 'undefined' ? process.env.PUBLIC_VW_EVENTS_BASE : undefined) ??
  'https://cms.vv-wildenstein.com/wp-json/vw-events/v1';

interface VWEvent {
  id: number;
  slug: string;
  title: string;
  description_html: string;
  start: string | null;
  end: string | null;
  all_day: boolean;
  location: { name: string; address: string };
  organizer: { name: string };
  url: string;
  image: { url: string; alt: string } | null;
  standort: string[];
  category: string[];
  permalink: string;
}

export interface VvStelle {
  id: number;
  slug: string;
  titel: string;
  beschreibungHtml: string;
  arbeitgeber?: string;
  ort?: string;
  umfang?: string;
  ab?: string;
  frist?: string;
  /** Läuft ab am (JJJJ-MM-TT) — danach wird die Anzeige nicht mehr gezeigt */
  bis?: string;
  email?: string;
  telefon?: string;
  website?: string;
  /** Fertiger Aushang als PDF oder Bild, wie die Betriebe ihn schicken */
  datei?: { url: string; typ: string; name: string };
  /** Vorschaubild (Beitragsbild) */
  bild?: string;
  /** Auf welchen Websites die Anzeige erscheinen soll */
  orte: string[];
  art: string[];
}

/**
 * Stellenanzeigen aus dem Redaktionssystem.
 *
 * Abgelaufene Anzeigen werden hier herausgefiltert — das ist der Kern der
 * Umstellung: Vorher lagen die Aushänge als Bild-Kurzcodes in einer Seite,
 * und eine abgelaufene Anzeige fiel erst auf, wenn sich jemand beschwerte.
 *
 * @param website  'verband' | 'gruenhainichen' | 'boernichen' — es werden nur
 *                 Anzeigen zurückgegeben, die für diese Website gedacht sind
 *                 ('verband-weit' erscheint überall).
 */
export async function fetchWordPressStellen(
  website: 'verband' | 'gruenhainichen' | 'boernichen' = 'verband',
): Promise<VvStelle[]> {
  const url = new URL(`${WP_BASE}/stellenanzeigen`);
  url.searchParams.set('per_page', '100');
  url.searchParams.set('_embed', 'wp:featuredmedia');
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      headers: { Accept: 'application/json', ...buildAuthHeader() },
    });
  } catch {
    return [];
  }
  if (!res.ok) return [];

  const heute = new Date().toISOString().slice(0, 10);
  const raw = (await res.json()) as Array<
    WPPageRaw & WPCptEmbed & { vvw_stelle?: Record<string, unknown> }
  >;

  return raw
    .map((p) => {
      const s = (p.vvw_stelle ?? {}) as Record<string, any>;
      const txt = (v: unknown) => {
        const t = typeof v === 'string' ? v.trim() : '';
        return t === '' ? undefined : t;
      };
      return {
        id: p.id,
        slug: p.slug,
        titel: ergaenzeOrtsname(decodeEntities(stripHtml(p.title.rendered).trim())),
        beschreibungHtml: p.content?.rendered ?? '',
        arbeitgeber: txt(s.arbeitgeber),
        ort: txt(s.ort),
        umfang: txt(s.umfang),
        ab: txt(s.ab),
        frist: txt(s.frist),
        bis: txt(s.bis),
        email: txt(s.email),
        telefon: txt(s.telefon),
        website: txt(s.website),
        datei: s.datei?.url ? s.datei : undefined,
        bild: cptImage(p as WPCptEmbed),
        orte: Array.isArray(s.orte) ? s.orte : [],
        art: Array.isArray(s.art) ? s.art : [],
      } as VvStelle;
    })
    // Abgelaufene fliegen raus — der eigentliche Zweck der Umstellung
    .filter((st) => !st.bis || st.bis >= heute)
    // Nur Anzeigen für diese Website
    .filter((st) => st.orte.length === 0 || st.orte.includes('verband-weit') || st.orte.includes(website))
    // Nächste Bewerbungsfrist zuerst, Anzeigen ohne Frist danach
    .sort((a, b) => {
      if (a.frist && b.frist) return a.frist.localeCompare(b.frist);
      if (a.frist) return -1;
      if (b.frist) return 1;
      return a.titel.localeCompare(b.titel, 'de');
    });
}

/** Rohdaten der Termine, einmal pro Build: fetchWordPressEvents und
 *  ensureEventSlugs muessen dieselbe Liste sehen. */
let rohEventsPromise: Promise<VWEvent[]> | null = null;
function ladeRohEvents(): Promise<VWEvent[]> {
  if (!rohEventsPromise) {
    rohEventsPromise = (async () => {
      // Zwei Jahre zurück, damit die Veranstaltungsseite wie auf
      // gruenhainichen.com auch vergangene Termine zeigen kann. Das Plugin
      // liefert höchstens 100 je Seite, daher seitenweise.
      const fromDate = new Date();
      fromDate.setFullYear(fromDate.getFullYear() - 2);
      const alle: VWEvent[] = [];
      for (let page = 1; page <= 6; page++) {
        const url = new URL(`${VW_EVENTS_BASE}/events`);
        url.searchParams.set('per_page', '100');
        url.searchParams.set('from', fromDate.toISOString().slice(0, 19));
        url.searchParams.set('page', String(page));
        const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
        if (!res.ok) {
          if (page > 1) break;
          throw new Error(`vw-events ${res.status} ${res.statusText} (${url.pathname})`);
        }
        const batch = (await res.json()) as VWEvent[];
        if (!Array.isArray(batch) || batch.length === 0) break;
        alle.push(...batch);
        if (batch.length < 100) break;
      }
      return alle;
    })();
    // Ein Fehlschlag soll beim naechsten Aufruf neu versucht werden.
    rohEventsPromise.catch(() => { rohEventsPromise = null; });
  }
  return rohEventsPromise;
}

export async function fetchWordPressEvents(opts: { includePast?: boolean } = {}): Promise<EventItem[]> {
  const events = await ladeRohEvents();
  const postSlugs = await ensurePostSlugs();
  const downloadKarte = await ensureDownloadKarte();
  const eventSlugs = await ensureEventSlugs();

  const now = new Date();
  return events
    .map((ev) => mapVWEvent(ev, postSlugs, downloadKarte, eventSlugs))
    .filter((e): e is EventItem => e !== null)
    .filter((e) => opts.includePast || terminEnde(e) >= now.valueOf())
    .sort((a, b) => a.startDate.valueOf() - b.startDate.valueOf());
}

/** Gemeinde bzw. Ortsteil eines Termins für den Ortsfilter: aus dem
 *  Standort in WordPress, sonst aus Ort und Titel erraten. */
function ermittleOrt(ev: VWEvent, text: string): string | undefined {
  const s = new Set(ev.standort ?? []);
  if ([...s].some((x) => x.startsWith('boernichen'))) return 'boernichen';
  if ([...s].some((x) => x.startsWith('borstendorf'))) return 'borstendorf';
  if ([...s].some((x) => x.startsWith('waldkirchen'))) return 'waldkirchen';
  if (s.has('gruenhainichen')) return 'gruenhainichen';
  const t = text.toLowerCase();
  if (/börnichen|boernichen/.test(t)) return 'boernichen';
  if (/borstendorf/.test(t)) return 'borstendorf';
  if (/waldkirchen/.test(t)) return 'waldkirchen';
  if (/grünhainichen|gruenhainichen/.test(t)) return 'gruenhainichen';
  return undefined;
}

/** Ganztägige Termine gelten bis zum Ende ihres letzten Tages (WordPress liefert
 *  dann nur das Datum, das als Mitternacht gelesen würde: Der Adventskalender
 *  wäre am 24.12. ab 1 Uhr verschwunden). */
function terminEnde(e: { startDate: Date; endDate?: Date; allDay?: boolean }): number {
  const ende = new Date(e.endDate ?? e.startDate);
  if (e.allDay) ende.setHours(23, 59, 59, 999);
  return ende.valueOf();
}

function mapVWEvent(
  ev: VWEvent,
  postSlugs: Set<string>,
  downloadKarte: Map<string, string>,
  eventSlugs: Set<string> | null,
): EventItem | null {
  if (!ev.start) return null;
  const startDate = new Date(ev.start);
  if (Number.isNaN(startDate.valueOf())) return null;
  const endRoh = ev.end ? new Date(ev.end) : undefined;
  /* Ein Ende, das nicht nach dem Beginn liegt, ist ein Eingabefehler in
     WordPress: Der BCV-Fasching am 13.02.2027 stand als „19:00 Uhr bis
     15:06 Uhr“ da. Dann lieber nur den Beginn zeigen. */
  const endDate =
    endRoh && !Number.isNaN(endRoh.valueOf()) && endRoh.valueOf() > startDate.valueOf() ? endRoh : undefined;
  const title = ergaenzeOrtsname(decodeEntities(ev.title));

  return {
    slug: ev.slug,
    title,
    startDate,
    endDate,
    location: ergaenzeOrtsname(ev.location?.name || ev.location?.address || ''),
    teaser: ergaenzeOrtsname(kuerzeTeaser(ev.description_html)),
    featured: false,
    image: ev.image?.url,
    // Ohne Alternativtext in der Mediathek beschreibt der Titel das Plakat
    imageAlt: ev.image?.url ? (ev.image.alt?.trim() || title) : undefined,
    // Interne Detailseite (gleicher Pfad wie das Original-Permalink)
    href: `/veranstaltungen/${ev.slug}`,
    contentHtml: rewriteContentUrls(ev.description_html ?? '', postSlugs, downloadKarte, eventSlugs),
    organizer: ev.organizer?.name || undefined,
    allDay: ev.all_day || undefined,
    categories: ev.category ?? [],
    ort: ermittleOrt(ev, `${ev.location?.name ?? ''} ${ev.location?.address ?? ''} ${title}`),
  };
}

export function decodeEntities(html: string): string {
  return html
    // numerische Entities generisch (deckt „ – — ‚ ' " … usw. ab)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&hellip;/g, '…')
    .replace(/&nbsp;/g, ' ');
}

/**
 * Sprechzeiten des Rathauses für den Seitenfuß.
 *
 * Steht auf der Verwaltungsseite (WP-Seite "verwaltung") und wird von dort
 * geholt, statt im Fuß ein zweites Mal getippt zu werden — die getippte
 * Fassung war zuletzt an drei Stellen veraltet. Ergebnis einmal pro Build
 * merken: der Fuß steckt im BaseLayout und liefe sonst pro Seite neu.
 *
 * Schlägt der Abruf fehl, kommt eine leere Liste zurück und der Fuß verweist
 * auf /verwaltung. Lieber keine Zeit als eine falsche.
 */
let rathausZeitenPromise: Promise<Zeitspanne[]> | null = null;
export function fetchRathausZeiten(): Promise<Zeitspanne[]> {
  if (!rathausZeitenPromise) rathausZeitenPromise = ladeRathausZeiten();
  return rathausZeitenPromise;
}

async function ladeRathausZeiten(): Promise<Zeitspanne[]> {
  try {
    const url = new URL(`${WP_BASE}/pages`);
    url.searchParams.set('slug', 'verwaltung');
    url.searchParams.set('_fields', 'content');
    // Mit Zeitlimit: der Fuß steckt in jeder Seite. Ohne Abbruch hing ein
    // Build schon einmal über eine Stunde an einer nicht antwortenden REST-API.
    const abbruch = new AbortController();
    const wecker = setTimeout(() => abbruch.abort(), 15_000);
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: { Accept: 'application/json', ...buildAuthHeader() },
        signal: abbruch.signal,
      });
    } finally {
      clearTimeout(wecker);
    }
    if (!res.ok) throw new Error(`WP REST pages?slug=verwaltung ${res.status}`);
    const raw = (await res.json()) as Array<{ content?: { rendered?: string } }>;
    const html = raw[0]?.content?.rendered ?? '';
    return zerlegeOeffnungszeiten(html).zeiten;
  } catch (err) {
    console.warn('[verband] Sprechzeiten für den Fuß nicht abrufbar:', err);
    return [];
  }
}

/* ============================================================
 * Amtsblatt
 * ============================================================ */

export interface AmtsblattAusgabe {
  id: number;
  titel: string;
  /** Erscheinungsdatum (ISO, ohne Zeit) — für die Zeile unter dem Titel. */
  datum: string;
  /** Jahr der AUSGABE, nicht des Erscheinens. */
  jahr: number;
  /** Monat der Ausgabe, 1–12. Bestimmt die Monatsmarke. */
  monat: number;
  pdfUrl: string;
  /** Dateigröße in Bytes, 0 wenn unbekannt. */
  groesse: number;
}

interface WPAmtsblattRaw {
  id: number;
  date: string;
  title: { rendered: string };
  excerpt?: { rendered: string };
  vv_amtsblatt?: {
    pdfUrl?: string | null;
    groesse?: number;
    veroeffentlicht?: string | null;
    ausgabeMonat?: number | null;
    ausgabeJahr?: number | null;
  };
}

/**
 * Ein Blatt aus dem Inhaltstyp, das KEINE Monatsausgabe ist.
 *
 * „Anzeigenpreise" und der „Terminplan" liegen im selben Inhaltstyp wie die
 * Ausgaben, tragen aber keine Nummer im Titel. Sie gehören nicht in die
 * Jahresliste, wohl aber in den Kasten daneben — Grünhainichen hatte sie
 * dort mit fest eingetragenen Adressen stehen, die mit jedem Jahreswechsel
 * veralten.
 */
export interface AmtsblattInfo {
  id: number;
  titel: string;
  pdfUrl: string;
}

interface AmtsblattBestand {
  ausgaben: AmtsblattAusgabe[];
  infos: AmtsblattInfo[];
}

let amtsblattPromise: Promise<AmtsblattBestand> | null = null;
function ladeBestand(): Promise<AmtsblattBestand> {
  if (!amtsblattPromise) amtsblattPromise = ladeAmtsblaetter();
  return amtsblattPromise;
}

export async function fetchAmtsblaetter(): Promise<AmtsblattAusgabe[]> {
  return (await ladeBestand()).ausgaben;
}

/** Die Blätter ohne Ausgabennummer — Anzeigenpreise, Terminplan. */
export async function fetchAmtsblattInfos(): Promise<AmtsblattInfo[]> {
  return (await ladeBestand()).infos;
}

async function ladeAmtsblaetter(): Promise<AmtsblattBestand> {
  const roh: WPAmtsblattRaw[] = [];

  // 71 Ausgaben heute; zwei Seiten à 100 reichen weit in die Zukunft.
  for (let seite = 1; seite <= 2; seite++) {
    const url = new URL(`${WP_BASE}/amtsblatt_download`);
    url.searchParams.set('per_page', '100');
    url.searchParams.set('page', String(seite));
    url.searchParams.set('_fields', 'id,date,title,excerpt,vv_amtsblatt');

    const abbruch = new AbortController();
    const wecker = setTimeout(() => abbruch.abort(), 20_000);
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: { Accept: 'application/json', ...buildAuthHeader() },
        signal: abbruch.signal,
      });
    } finally {
      clearTimeout(wecker);
    }
    if (!res.ok) {
      if (seite > 1) break; // keine weitere Seite vorhanden
      // Bewusst hart scheitern: das Amtsblatt trägt amtliche Bekanntmachungen.
      // Eine still leere Liste (so stand die Seite bisher da) ist schlimmer als
      // ein Build-Abbruch — dann bleibt wenigstens der alte Stand online.
      throw new Error(`WP REST amtsblatt_download ${res.status} ${res.statusText}`);
    }
    const teil = (await res.json()) as WPAmtsblattRaw[];
    roh.push(...teil);
    if (teil.length < 100) break;
  }

  const alle = roh
    .map((p) => {
      const feld = p.vv_amtsblatt;
      const titel = decodeEntities(p.title?.rendered ?? '');

      /* Einordnung nach der AUSGABE, nicht nach dem Erscheinen: Das Amtsblatt
         08/2026 kam am 31. Juli heraus und stünde sonst unter „Jul". Die
         Nummer steht im Titel und wird auch von dort gelesen — das Feld kommt
         aus einem mu-Plugin und fehlt, wenn ein Build auf einem älteren
         Zwischenspeicher läuft. */
      const nr = titel.match(/(\d{1,2})\s*\/\s*(\d{4})/);
      const erschienen = feld?.veroeffentlicht || p.date || '';
      const alsDatum = erschienen ? new Date(erschienen) : null;

      const monat = feld?.ausgabeMonat ?? (nr ? Number(nr[1]) : alsDatum ? alsDatum.getMonth() + 1 : 0);
      const jahr = feld?.ausgabeJahr ?? (nr ? Number(nr[2]) : alsDatum ? alsDatum.getFullYear() : 0);

      /* Die PDF-Adresse reicht vv-rest-amtsblatt.php nach; wp/v2 gibt sie nicht
         heraus. Der Auszug bleibt als Rückfall, falls eine Ausgabe sie nur
         dort stehen hat. */
      const ausAuszug = (p.excerpt?.rendered ?? '').match(/href="([^"]+\.pdf)"/i)?.[1];
      const pdfUrl = feld?.pdfUrl || ausAuszug || '';

      return {
        id: p.id,
        titel,
        datum: erschienen.slice(0, 10),
        jahr,
        monat,
        pdfUrl,
        groesse: feld?.groesse ?? 0,
        /* „Anzeigenpreise" und „Terminplan" liegen im selben Inhaltstyp, sind
           aber keine Ausgaben und gehören nicht in die Jahresliste. */
        _istAusgabe: feld?.ausgabeMonat != null || nr != null,
      };
    })
    .filter((a) => a.pdfUrl);

  return {
    ausgaben: alle
      .filter((a) => a._istAusgabe)
      .map(({ _istAusgabe, ...a }) => a)
      .sort((a, b) => (b.jahr !== a.jahr ? b.jahr - a.jahr : b.monat - a.monat)),
    /* Ohne Nummer im Titel: kein Monatsblatt, sondern ein Dauerdokument.
       Alphabetisch, damit die Reihenfolge nicht am Post-Datum hängt. */
    infos: alle
      .filter((a) => !a._istAusgabe)
      .map((a) => ({ id: a.id, titel: a.titel, pdfUrl: a.pdfUrl }))
      .sort((a, b) => a.titel.localeCompare(b.titel, 'de')),
  };
}

/**
 * Die Ansprechpartnerin für das Amtsblatt, aus dem Inhaltstyp `amter`.
 *
 * Verankert am Amt „Kultur / Tourismus" (Slug `kultur-tourismus`) — dort
 * sitzt die Sachbearbeiterin, kein Amt nennt das Amtsblatt selbst. Fest
 * eingetragen stünde der Name hier, bis ihn jemand bemerkt: genau dieser
 * Fehler ist dem Projekt am 17.08.2026 mit einer Kita-Leitung passiert und
 * hat scripts/pruefe-doppelte-daten.mjs hervorgebracht.
 *
 * Verschwindet das Amt oder wird es umbenannt, kommt null zurück und der
 * Kasten bleibt ohne Kontaktangaben — lieber keine Angabe als eine falsche.
 */
let amtsblattKontaktPromise: Promise<VvKontakt | null> | null = null;
export function fetchAmtsblattKontakt(): Promise<VvKontakt | null> {
  if (!amtsblattKontaktPromise) amtsblattKontaktPromise = ladeAmtsblattKontakt();
  return amtsblattKontaktPromise;
}

async function ladeAmtsblattKontakt(): Promise<VvKontakt | null> {
  const abbruch = new AbortController();
  const wecker = setTimeout(() => abbruch.abort(), 20_000);
  try {
    const url = new URL(`${WP_BASE}/amter`);
    url.searchParams.set('slug', 'kultur-tourismus');
    url.searchParams.set('_fields', 'vv_kontakt');
    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json', ...buildAuthHeader() },
      signal: abbruch.signal,
    });
    if (!res.ok) return null;
    const rohe = (await res.json()) as Array<{ vv_kontakt?: VvKontakt }>;
    return rohe[0]?.vv_kontakt ?? null;
  } catch (err) {
    console.warn('[verband] Amtsblatt-Kontakt nicht abrufbar:', err);
    return null;
  } finally {
    clearTimeout(wecker);
  }
}

/* ============================================================
 * Gremien und ihre Mitglieder
 * ============================================================ */

export interface GremiumMitglied {
  name: string;
  /** Weitere Gremien derselben Person — z. B. „Bürgermeister". */
  rollen: string[];
}

export interface Gremium {
  id: number;
  name: string;
  slug: string;
  mitglieder: GremiumMitglied[];
}

/**
 * Personen und Gremien aus dem Inhaltstyp `personen`.
 *
 * Die Verbandsversammlungs-Seite zeigte diese Menschen bisher als
 * Bild-Kacheln aus einem Impreza-Portalgitter: 38 Kacheln mit leerer
 * Bildfläche, alle vier Abschnitte der Seite zu einem Haufen verschmolzen,
 * und JEDER der 38 Verweise zeigte auf eine Seite, die es nicht gibt
 * (/personen/… wird hier nicht gebaut). Zu den Personen sind ohnehin nur
 * Name und Gremium hinterlegt — kein Foto, keine Funktion, kein Kontakt.
 * Deshalb jetzt als schlichte Liste aus den echten Daten.
 */
let gremienPromise: Promise<Gremium[]> | null = null;
export function fetchGremien(): Promise<Gremium[]> {
  if (!gremienPromise) gremienPromise = ladeGremien();
  return gremienPromise;
}

/** Rollen, die neben der Mitgliedschaft als Zusatz erscheinen, statt als eigener Abschnitt. */
const ROLLEN_SLUGS = new Set(['buergermeister']);

async function ladeGremien(): Promise<Gremium[]> {
  const hole = async (pfad: string) => {
    const abbruch = new AbortController();
    const wecker = setTimeout(() => abbruch.abort(), 20_000);
    try {
      const res = await fetch(`${WP_BASE}/${pfad}`, {
        headers: { Accept: 'application/json', ...buildAuthHeader() },
        signal: abbruch.signal,
      });
      if (!res.ok) throw new Error(`WP REST ${pfad} ${res.status} ${res.statusText}`);
      return await res.json();
    } finally {
      clearTimeout(wecker);
    }
  };

  const [terme, personen] = await Promise.all([
    hole('gremien?per_page=100&_fields=id,name,slug') as Promise<
      Array<{ id: number; name: string; slug: string }>
    >,
    hole('personen?per_page=100&_fields=id,title,gremien') as Promise<
      Array<{ id: number; title: { rendered: string }; gremien?: number[] }>
    >,
  ]);

  const termById = new Map(terme.map((t) => [t.id, t]));

  /** Nach Nachnamen sortieren — „Dr. Nico Richter" gehört unter R, nicht unter D. */
  const nachname = (n: string) =>
    n.replace(/^(Dr\.|Prof\.|Dipl\.-\w+\.?)\s+/i, '').split(/\s+/).pop() ?? n;

  const out: Gremium[] = [];
  for (const t of terme) {
    if (ROLLEN_SLUGS.has(t.slug)) continue;

    const mitglieder = personen
      .filter((p) => (p.gremien ?? []).includes(t.id))
      .map((p) => ({
        name: ergaenzeOrtsname(decodeEntities(p.title.rendered)),
        rollen: (p.gremien ?? [])
          .filter((g) => g !== t.id && ROLLEN_SLUGS.has(termById.get(g)?.slug ?? ''))
          .map((g) => termById.get(g)!.name),
      }))
      .sort((a, b) => nachname(a.name).localeCompare(nachname(b.name), 'de'));

    if (mitglieder.length > 0)
      out.push({ id: t.id, name: ergaenzeOrtsname(t.name), slug: t.slug, mitglieder });
  }

  /* Reihenfolge wie im Backend gepflegt: Verbandsversammlung zuerst, dann die
     beiden Gemeinderäte. */
  const rang = ['verbandsversammlung', 'gemeinderat-boernichen', 'gemeinderat-gruenhainichen'];
  return out.sort((a, b) => {
    const ra = rang.indexOf(a.slug);
    const rb = rang.indexOf(b.slug);
    return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb);
  });
}

/* ============================================================
 * Beitragslisten-Kurzcode [dt_blog_posts_small]
 * ============================================================ */

/**
 * Löst `[dt_blog_posts_small category="…" number="…"]` in eine echte Liste auf.
 *
 * Der Kurzcode stammt aus einer abgeschalteten Erweiterung und stand als
 * Roh-Text auf drei Seiten — zwei davon (/stellenausschreibungen,
 * /vergabeausschreibungen) hängen im Hauptmenü. Besucher lasen dort
 * `[dt_blog_posts_small category=„stellenausschreibungen"]`.
 *
 * Typografische Anführungszeichen sind Absicht: die Redaktion schreibt
 * category=„…" mit „ und ″, nicht mit geraden Anführungszeichen.
 */
/**
 * Beitragsliste für eine Seite, die im Redaktionssystem leer ist, deren
 * Kürzel aber einer Beitragskategorie entspricht.
 *
 * /stellenanzeigen ist im WordPress leer — auch auf der alten Seite stand dort
 * nur die Überschrift. Die Kategorie „Stellenanzeigen" hat aber Beiträge.
 * Liefert '' wenn es weder Kategorie noch Beiträge gibt; dann bleibt der
 * bisherige Leer-Hinweis stehen.
 */
export async function beitragslisteFuerKuerzel(kuerzel: string): Promise<string> {
  if (!/^[a-z0-9-]{3,}$/.test(kuerzel)) return '';
  const beitraege = await ladeKategorieBeitraege(kuerzel, 20);
  return beitraege.length ? baueBeitragsliste(beitraege) : '';
}

export async function loeseBeitragslisten(html: string): Promise<string> {
  if (!/\[dt_blog_posts_small/i.test(html)) return html;

  const treffer = [...html.matchAll(/\[dt_blog_posts_small([^\]]*)\]/gi)];
  let out = html;

  for (const m of treffer) {
    /* Die Anführungszeichen stehen im Inhalt als HTML-Entity (&#8220;), nicht
       als Zeichen — erst entschärfen, dann lesen. Ohne das blieb die Kategorie
       leer und der Kurzcode wurde ersatzlos entfernt: /stellenausschreibungen
       stand danach als leere Seite da. */
    const attr = m[1].replace(/&#\d+;|&#x[0-9a-f]+;|&quot;/gi, '"');
    const kat = attr.match(/category\s*=\s*["'„“”]?\s*([a-z0-9_-]+)/i)?.[1];
    const anzahl = Number(attr.match(/number\s*=\s*["'„“”]?\s*(\d+)/i)?.[1] ?? 10);
    if (!kat) {
      out = out.replace(m[0], '');
      continue;
    }
    const beitraege = await ladeKategorieBeitraege(kat, Math.min(anzahl, 20));
    out = out.replace(m[0], baueBeitragsliste(beitraege));
  }
  return out;
}

interface KatBeitrag {
  titel: string;
  pfad: string;
  datum: string;
  auszug: string;
}

const katCache = new Map<string, Promise<KatBeitrag[]>>();

function ladeKategorieBeitraege(slug: string, anzahl: number): Promise<KatBeitrag[]> {
  const schluessel = `${slug}:${anzahl}`;
  let p = katCache.get(schluessel);
  if (!p) {
    p = holeKategorieBeitraege(slug, anzahl);
    katCache.set(schluessel, p);
  }
  return p;
}

async function holeKategorieBeitraege(slug: string, anzahl: number): Promise<KatBeitrag[]> {
  const abbruch = new AbortController();
  const wecker = setTimeout(() => abbruch.abort(), 20_000);
  try {
    const katUrl = new URL(`${WP_BASE}/categories`);
    katUrl.searchParams.set('slug', slug);
    katUrl.searchParams.set('_fields', 'id');
    const katRes = await fetch(katUrl.toString(), {
      headers: { Accept: 'application/json', ...buildAuthHeader() },
      signal: abbruch.signal,
    });
    if (!katRes.ok) return [];
    const kats = (await katRes.json()) as Array<{ id: number }>;
    if (!kats.length) return [];

    const url = new URL(`${WP_BASE}/posts`);
    url.searchParams.set('categories', String(kats[0].id));
    url.searchParams.set('per_page', String(anzahl));
    url.searchParams.set('_fields', 'slug,title,date,excerpt');
    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json', ...buildAuthHeader() },
      signal: abbruch.signal,
    });
    if (!res.ok) return [];
    const roh = (await res.json()) as Array<{
      slug: string;
      title: { rendered: string };
      date: string;
      excerpt?: { rendered: string };
    }>;
    return roh.map((b) => ({
      titel: ergaenzeOrtsname(decodeEntities(stripHtml(b.title.rendered).trim())),
      pfad: `/neuigkeiten/${entschaerfeSlug(b.slug)}`,
      datum: b.date?.slice(0, 10) ?? '',
      // kuerzeTeaser setzt das „…“ selbst, und nur wenn wirklich gekürzt wurde
      auszug: kuerzeTeaser(b.excerpt?.rendered ?? ''),
    }));
  } catch (err) {
    console.warn(`[verband] Beitragsliste "${slug}" nicht abrufbar:`, err);
    return [];
  } finally {
    clearTimeout(wecker);
  }
}

function baueBeitragsliste(beitraege: KatBeitrag[]): string {
  if (beitraege.length === 0) {
    return '<p class="vv-hinweis">Derzeit liegen hierzu keine Einträge vor.</p>';
  }
  const fmt = new Intl.DateTimeFormat('de-DE', {
    day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin',
  });
  const zeilen = beitraege
    .map((b) => {
      const datum = b.datum ? fmt.format(new Date(b.datum)) : '';
      return (
        `<li><a href="${b.pfad}">` +
        (datum ? `<time datetime="${b.datum}">${datum}</time>` : '') +
        `<strong>${b.titel}</strong>` +
        (b.auszug ? `<span>${b.auszug}</span>` : '') +
        `</a></li>`
      );
    })
    .join('');
  return `<ul class="vv-beitragsliste">${zeilen}</ul>`;
}

/* ================================================================
   Foerderbescheide (Seite /verband/ausschreibungen)
   ================================================================ */

export interface Foerdermassnahme {
  titel: string;
  gesamt?: string;   // Gesamtausgaben, z. B. „32.644,52 Euro"
  satz?: string;     // Foerdersatz, z. B. „60"
  betrag?: string;   // Foerderbetrag, z. B. „19.586,71 Euro"
  textHtml: string;  // Beschreibung ohne die beiden Geldsaetze
}

export interface Foerderblock {
  logos: { src: string; alt: string }[];
  /* Abschnitte desselben Foerderprogramms teilen ein Logoband. Die Gruppe
     sagt der Anzeige, wo das Band wiederholt wuerde — dort bleibt es weg. */
  logoGruppe: number;
  grundlage?: string;              // „Folgende … wurde bewilligt:"
  massnahmen: Foerdermassnahme[];
  anmerkungHtml?: string;
}

export interface Foerderuebersicht {
  bloecke: Foerderblock[];
  hinweise: string[];
}

/**
 * Alternativtexte fuer die Foerderlogos.
 *
 * Im WordPress stehen alle fuenf ohne alt-Attribut — fuer einen Screenreader
 * war der halbe Seitenkopf dadurch stumm. Zuordnung ueber den Dateinamen,
 * die Texte stammen von den Logos selbst.
 */
const FOERDER_LOGOS: { muster: RegExp; alt: string }[] = [
  { muster: /Logo-EU_NEU/i,   alt: 'Kofinanziert von der Europäischen Union' },
  { muster: /SMUL_LO_EPLR/i,  alt: 'EPLR: Entwicklungsprogramm für den ländlichen Raum im Freistaat Sachsen 2014–2020, Europäischer Landwirtschaftsfonds für die Entwicklung des ländlichen Raums' },
  { muster: /LEADER-\d+x\d+/, alt: 'Verein zur Entwicklung der Erzgebirgsregion Flöha- und Zschopautal e. V.' },
  { muster: /Leader/i,        alt: 'LEADER' },
];

function logoAlt(src: string): string {
  const name = src.split('/').pop() ?? '';
  return FOERDER_LOGOS.find((l) => l.muster.test(name))?.alt ?? '';
}

/** Äußere Auszeichnungs-Hüllen abschälen, die WPBakery um ganze Absätze legt. */
function schaeleHuellen(html: string): string {
  let s = html.trim();
  for (let i = 0; i < 6; i++) {
    const m = /^<(span|b|strong|i|em|u)\b[^>]*>([\s\S]*)<\/\1>$/i.exec(s);
    if (!m) break;
    // Nur abschälen, wenn die Hülle wirklich den ganzen Absatz umfasst.
    if (/<\/(span|b|strong|i|em|u)>/i.test(m[2]) && m[2].split(`</${m[1]}>`).length > 1) {
      // Mehrere gleichnamige Enden: Hülle ist nicht eindeutig — Finger weg.
      const tag = new RegExp(`</?${m[1]}\\b[^>]*>`, 'gi');
      let tiefe = 0;
      let heil = true;
      let t: RegExpExecArray | null;
      const ganz = s;
      while ((t = tag.exec(ganz)) !== null) {
        tiefe += t[0].startsWith('</') ? -1 : 1;
        if (tiefe === 0 && t.index + t[0].length < ganz.length) { heil = false; break; }
      }
      if (!heil) break;
    }
    s = m[2].trim();
  }
  return s;
}

const nurText = (html: string) =>
  decodeEntities(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/**
 * Liest die Foerderbescheide aus dem WordPress-Absatzsalat in eine Struktur.
 *
 * Die Seite kam als einziger Textblock: fuenf Logos ohne Alternativtext, die
 * Rechtsgrundlagen als fettes Kursiv mitten im Fliesstext, jede Massnahme ein
 * Absatz, der mit fettem Titel beginnt und die beiden Geldbetraege im Satz
 * versteckt. Zwoelf Bewilligungen sahen dadurch aus wie eine Textwueste.
 *
 * Erkannt wird ueber die Form der Absaetze, nicht ueber ihren Wortlaut:
 *   - Absatz nur mit Bildern        → Logoband, beginnt einen neuen Block
 *   - fett ueber den ganzen Absatz  → Rechtsgrundlage des Blocks
 *   - fetter Anfang + Resttext      → einzelne Massnahme
 *   - „Anmerkung:"                  → Fussnote des Blocks
 *   - schlichter Satz               → Hinweis am Seitenende
 *
 * Gibt null zurueck, sobald die Seite nicht diesem Muster entspricht. Dann
 * bleibt der gewohnte Fliesstext stehen — eine Umstellung im Backend kann die
 * Seite so nicht leer werden lassen.
 */
export function leseFoerderbloecke(html: string): Foerderuebersicht | null {
  const absaetze = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => m[1]);
  if (absaetze.length < 4) return null;

  const bloecke: Foerderblock[] = [];
  const hinweise: string[] = [];
  let aktuell: Foerderblock | null = null;
  let gruppe = 0;
  const neuerBlock = (eigeneGruppe = true) => {
    if (eigeneGruppe) gruppe++;
    aktuell = { logos: [], logoGruppe: gruppe, massnahmen: [] };
    bloecke.push(aktuell);
    return aktuell;
  };

  for (const roh of absaetze) {
    const bilder = [...roh.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)].map((m) => m[1]);
    const text = nurText(roh);

    // Leerabsatz (&nbsp;-Platzhalter aus dem Baukasten)
    if (!text && bilder.length === 0) continue;

    // Logoband: beginnt einen neuen Foerderabschnitt
    if (!text && bilder.length > 0) {
      const b = neuerBlock();
      b.logos = bilder.map((src) => ({ src, alt: logoAlt(src) }));
      continue;
    }

    const kern = schaeleHuellen(roh);
    const fett = /^<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(kern);
    const rest = fett ? kern.slice(fett[0].length) : '';
    const restText = nurText(rest);

    /* Rechtsgrundlage. Erkannt am Doppelpunkt am Ende, nicht an der
       Fett-Auszeichnung: diese Absaetze sind im Baukasten komplett in
       <b><strong><i><em> gehuellt, und genau die Huelle schaelt
       schaeleHuellen() ab. Eine Massnahme endet nie auf einem Doppelpunkt. */
    if (/:\s*$/.test(text) && text.length > 60) {
      const b = aktuell ?? neuerBlock();
      if (b.grundlage && b.massnahmen.length > 0) {
        // Zweite Rechtsgrundlage ohne eigenes Logoband → eigener Abschnitt
        // im selben Foerderprogramm.
        const n = neuerBlock(false);
        n.logos = [...b.logos];
        n.grundlage = text;
      } else {
        b.grundlage = text;
      }
      continue;
    }

    // Fussnote des Abschnitts
    if (/^Anmerkung\b/i.test(text)) {
      const b = aktuell ?? neuerBlock();
      b.anmerkungHtml = kern.replace(/^<em><u>\s*Anmerkung:\s*<\/u><\/em>\s*/i, '').trim();
      continue;
    }

    // Fetter Titel + Beschreibung → Massnahme
    if (fett && restText.length >= 20) {
      const titel = nurText(fett[2]).replace(/[,\s]+$/, '');
      const gesamt = /Gesamtausgaben\s+in\s+Höhe\s+von\s+([\d.,]+)\s*Euro/i.exec(restText)?.[1];
      const foerder = /Fördersatz\s+von\s+(\d+)\s*%\s*beträgt\s+([\d.,]+)\s*Euro/i.exec(restText);
      // Die beiden Geldsaetze stehen oben als Kennzahlen — im Text sind sie
      // dann doppelt und verdecken, worum es bei der Massnahme eigentlich geht.
      const textHtml = rest
        .replace(
          /^\s*(?:<[^>]+>\s*)*mit\s+Gesamtausgaben\s+in\s+Höhe\s+von\s+[\d.,]+\s*Euro\.\s*Der\s+Fördersatz\s+von\s+\d+\s*%\s*beträgt\s+[\d.,]+\s*Euro\.\s*/i,
          '',
        )
        .trim();
      (aktuell ?? neuerBlock()).massnahmen.push({
        titel,
        gesamt: gesamt ? `${gesamt} Euro` : undefined,
        satz: foerder?.[1],
        betrag: foerder ? `${foerder[2]} Euro` : undefined,
        textHtml: textHtml || rest.trim(),
      });
      continue;
    }

    // Schlichter Satz ohne Auszeichnung → Hinweis unter die Seite
    if (text.length > 0 && text.length < 200) {
      hinweise.push(text);
      continue;
    }

    // Etwas Unerwartetes — Struktur nicht verlaesslich, Fliesstext behalten.
    return null;
  }

  const massnahmen = bloecke.reduce((n, b) => n + b.massnahmen.length, 0);
  if (massnahmen < 2) return null;

  /* Freistehende Logos ohne eigenen Inhalt: am Seitenende hing das
     LEADER-Zeichen allein unter dem letzten Satz. Es gehoert zum Programm des
     letzten Abschnitts — also an dessen ganze Logo-Gruppe, nicht nur an den
     letzten Absatz. */
  for (let i = bloecke.length - 1; i > 0; i--) {
    const b = bloecke[i];
    if (b.massnahmen.length > 0 || b.grundlage || b.logos.length === 0) continue;
    const ziel = bloecke.slice(0, i).reverse().find((v) => v.massnahmen.length > 0);
    if (ziel) {
      for (const v of bloecke.filter((x) => x.logoGruppe === ziel.logoGruppe)) {
        for (const l of b.logos) {
          if (!v.logos.some((x) => x.alt === l.alt)) v.logos.push(l);
        }
      }
    }
    bloecke.splice(i, 1);
  }

  return { bloecke: bloecke.filter((b) => b.massnahmen.length > 0), hinweise };
}

export interface Vergabeverfahren {
  titel: string;
  datum?: string;
  textHtml: string;
}

let vergabenPromise: Promise<Vergabeverfahren[]> | null = null;

/**
 * Laufende Vergabeverfahren aus dem CPT „ausschreibungen".
 *
 * Auf der alten Seite stand ueber den Foerderbescheiden ein Impreza-Gitter
 * genau dieses Inhaltstyps (mit no_items_action="hide_grid", deshalb war dort
 * nichts zu sehen: veroeffentlicht ist derzeit kein einziger Eintrag). Ohne
 * diesen Abruf wuerde eine kuenftige Vergabe auf der neuen Seite still
 * fehlen — sie erscheint jetzt oben, sobald die Verwaltung eine einstellt.
 */
export function fetchAusschreibungen(): Promise<Vergabeverfahren[]> {
  if (!vergabenPromise) vergabenPromise = holeAusschreibungen();
  return vergabenPromise;
}

async function holeAusschreibungen(): Promise<Vergabeverfahren[]> {
  const abbruch = new AbortController();
  const wecker = setTimeout(() => abbruch.abort(), 20_000);
  try {
    const url = new URL(`${WP_BASE}/ausschreibungen`);
    url.searchParams.set('per_page', '20');
    url.searchParams.set('orderby', 'date');
    url.searchParams.set('order', 'desc');
    url.searchParams.set('_fields', 'title,date,content,excerpt');
    const res = await fetch(url.toString(), {
      headers: { Accept: 'application/json', ...buildAuthHeader() },
      signal: abbruch.signal,
    });
    if (!res.ok) return [];
    const rohe = (await res.json()) as Array<{
      title?: { rendered?: string };
      date?: string;
      content?: { rendered?: string };
      excerpt?: { rendered?: string };
    }>;
    return rohe.map((r) => ({
      titel: ergaenzeOrtsname(decodeEntities(r.title?.rendered ?? '').trim()),
      datum: r.date,
      textHtml: (r.content?.rendered ?? r.excerpt?.rendered ?? '').trim(),
    })).filter((v) => v.titel);
  } catch (err) {
    console.warn('[verband] Vergabeverfahren nicht abrufbar:', err);
    return [];
  } finally {
    clearTimeout(wecker);
  }
}
