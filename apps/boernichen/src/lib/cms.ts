/**
 * CMS-Adapter — eine einheitliche Schnittstelle für News, Events und Ortsteile.
 *
 * Quelle ist immer das WordPress des Verbands. Es gibt keine Beispieldaten: Ein Fehler
 * bricht den Bau ab, und die alte Seite bleibt online.
 */

import { fetchWordPressNews, fetchWordPressEvents, fetchAmtsblaetter, fetchProfiles, fetchTourismus } from './cms-wordpress';

export type Ortsteil = 'borstendorf' | 'gruenhainichen' | 'waldkirchen';
export type NewsCategory = 'verwaltung' | 'veranstaltung' | 'sperrung' | 'tourismus';
export type Severity = 'info' | 'warn' | 'alert';

/** Normalisiertes News-Item — aus WordPress. */
export interface NewsItem {
  slug: string;
  title: string;
  date: Date;
  category: NewsCategory;
  /** Rohe WordPress-Kategorie-Slugs (z. B. 'allgemein', 'boernichen') — für Filter. */
  categories?: string[];
  ortsteil?: Ortsteil | 'alle';
  image?: string;
  excerpt: string;
  featured: boolean;
  href: string;
  // Sperrungs-spezifische Felder (optional)
  affectedStreet?: string;
  detour?: string;
  validUntil?: Date;
  severity?: Severity;
}

/**
 * Anzeige-Namen der echten WordPress-Kategorien (Stand boernichen.de).
 * Quelle: REST /wp/v2/categories des gemeinsamen VV-Wildenstein-Backends.
 */
export const CATEGORY_LABELS: Record<string, string> = {
  allgemein: 'Allgemein',
  boernichen: 'Börnichen',
  gemeinde: 'Gemeinde',
  kultur: 'Kultur',
  gemeinderat: 'Gemeinderat',
  verwaltungsverband: 'Verwaltungsverband',
  verbandsversammlung: 'Verbandsversammlung',
  sperrung: 'Sperrung',
  bauleitplanung: 'Bauleitplanung',
  verkehr: 'Verkehr',
  stellenausschreibungen: 'Stellenausschreibungen',
  stellenanzeigen: 'Stellenanzeigen',
  senioren: 'Senioren',
  kirche: 'Kirche',
  kindergarten: 'Kindergarten',
  'kommunale-gesundheitsfoerderung': 'kommunale Gesundheitsförderung',
  verwaltung: 'Verwaltung',
  // Standort-Kategorien (werden in der Badge-Anzeige ausgeblendet)
  'leben-in-gruenhainichen': 'Leben in Grünhainichen',
  gruenhainichen: 'Grünhainichen',
  waldkirchen: 'Waldkirchen',
  borstendorf: 'Borstendorf',
  // interne Alt-Enum-Werte (Fallback)
  veranstaltung: 'Veranstaltung',
  tourismus: 'Tourismus',
};

/** Standort-Slugs, die nicht als Kategorie-Badge erscheinen sollen. */
const HIDDEN_CATEGORY_SLUGS = new Set([
  'gruenhainichen', 'waldkirchen', 'borstendorf', 'leben-in-gruenhainichen',
  'gemeinderat-gruenhainichen',
]);

/** Anzeige-Kategorien eines News-Items (echte WP-Kategorien, Standort gefiltert). */
export function displayCategories(n: Pick<NewsItem, 'categories' | 'category'>): string[] {
  const raw = n.categories?.length ? n.categories : [n.category];
  const labels = raw
    .filter((s) => !HIDDEN_CATEGORY_SLUGS.has(s))
    .map((s) => CATEGORY_LABELS[s] ?? s);
  return [...new Set(labels)];
}

export async function getNews(): Promise<NewsItem[]> {
  return sortByDateDesc(await fetchWordPressNews());
}

/** Normalisiertes Event-Item — gleiche Form wie das alte Content-Schema. */
export interface EventItem {
  slug: string;
  title: string;
  startDate: Date;
  endDate?: Date;
  /** Tatsächliches Ende, auch am selben Tag (endDate fehlt dann für die Anzeige). */
  endsAt?: Date;
  location: string;
  ortsteil?: Ortsteil;
  teaser: string;
  featured: boolean;
  image?: string;
  href: string;
  /** Ganztägig — dann darf keine Uhrzeit angezeigt werden (sonst „00:00 Uhr"). */
  allDay?: boolean;
}

export async function getEvents(): Promise<EventItem[]> {
  return fetchWordPressEvents();
}

/* ----------------------------------------------------------------
 * Amtsblätter — CPT `amtsblatt_download` vom Master vv-wildenstein.com.
 * PDF hängt als Anhang (media?parent=ID) am jeweiligen Eintrag.
 * ---------------------------------------------------------------- */
export interface AmtsblattItem {
  id: number;
  title: string;
  date: Date;
  pdfUrl: string | null;
  link: string;
  isInfo: boolean;
}

export async function getAmtsblaetter(): Promise<AmtsblattItem[]> {
  // Ohne Fehlerfang: eine leere Amtsblatt-Seite soll nie live gehen.
  return fetchAmtsblaetter();
}

function sortByDateDesc(items: NewsItem[]): NewsItem[] {
  return [...items].sort((a, b) => b.date.valueOf() - a.date.valueOf());
}

/* ----------------------------------------------------------------
 * Profile & Tourismus — CPTs `profile` / `tourismus` vom Master.
 * Kontaktfelder kommen via `vv_kontakt` (mu-Plugin vv-rest-profilfelder).
 * Börnichen-gefiltert über die Taxonomie `gemeindeteil` (Börnichen = 175).
 * ---------------------------------------------------------------- */
export interface CptKontakt {
  fuehrende_person?: string;
  strasse_hausnummer?: string;
  plz_ort?: string;
  telefon?: string;
  /** Handynummer — bei Ferienwohnungen oft der einzige Weg, den Vermieter zu erreichen. */
  mobil?: string;
  fax?: string;
  email?: string;
  website?: string;
  /** Freitext der Redaktion: Öffnungszeiten, Anmeldung, Besuchskontakt. */
  oeffnungszeiten?: string;
  /** Freitext „Informationen": Preise, Hinweise, Leistungen. */
  informationen?: string;
}
export interface CptGalleryImage {
  /** Anzeigegröße (Grid-Kachel). */
  url: string;
  /** Originalgröße (Lightbox). */
  full: string;
  alt: string;
}
export interface CptEntry {
  /** Original-Slug aus WordPress (für URL-Zuordnung). */
  cptSlug: string;
  title: string;
  /** Sauberes Beschreibungs-HTML (content.rendered). */
  contentHtml: string;
  image?: string;
  kontakt: CptKontakt;
  /** Foto-Galerie aus den „Erweiterten Einstellungen" (us_tile_additional_image). */
  gallery: CptGalleryImage[];
  /** profilkategorie-Term-IDs (nur bei Profilen relevant). */
  kategorie: number[];
  /** WordPress-Permalink (Fallback/Referenz). */
  link: string;
}
export type ProfileItem = CptEntry;
export type TourismusItem = CptEntry;

export async function getProfiles(): Promise<ProfileItem[]> {
  return fetchProfiles();
}

export async function getTourismus(): Promise<TourismusItem[]> {
  return fetchTourismus();
}

