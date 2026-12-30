/**
 * CMS-Adapter des Verbands-Frontends — einheitliche Schnittstelle für
 * Neuigkeiten/Bekanntmachungen und Veranstaltungen.
 *
 * Quelle ist immer das WordPress des Verbands. Es gibt keine Beispieldaten: Ein Fehler
 * bricht den Bau ab, und die alte Seite bleibt online.
 *
 * Anders als das Grünhainichen-Frontend filtert der Verband NICHT auf einen
 * Ortsteil — er ist die Klammer über alle Mitgliedsgemeinden (Grünhainichen +
 * Börnichen) und zeigt verbandsweite Bekanntmachungen.
 */

import { fetchWordPressNews, fetchWordPressEvents } from './cms-wordpress';

export type NewsCategory = 'bekanntmachung' | 'veranstaltung' | 'sperrung' | 'ausschreibung';
export type Severity = 'info' | 'warn' | 'alert';

/** Normalisiertes News-Item — aus WordPress. */
export interface NewsItem {
  slug: string;
  title: string;
  date: Date;
  category: NewsCategory;
  image?: string;
  /** Beitragsbild aus WordPress für die Detailseite (klein = Anzeige,
   *  gross = Lightbox). Fehlt, wenn das Kachelbild nur aus dem Text stammt. */
  beitragsbild?: { klein: string; gross: string; alt: string };
  /** Beitragsbild, das ein PDF ist (Plakat als PDF hochgeladen) */
  beitragsPdf?: { url: string; titel: string };
  excerpt: string;
  featured: boolean;
  href: string;
  /** Volltext (gerendertes HTML) */
  contentHtml?: string;
  // Sperrungs-spezifische Felder (optional)
  affectedStreet?: string;
  detour?: string;
  validUntil?: Date;
  severity?: Severity;
}

export async function getNews(): Promise<NewsItem[]> {
  return sortByDateDesc(await fetchWordPressNews());
}

/** Normalisiertes Event-Item. */
export interface EventItem {
  slug: string;
  title: string;
  startDate: Date;
  endDate?: Date;
  location: string;
  teaser: string;
  featured: boolean;
  image?: string;
  /** Alternativtext zum Bild: aus der Mediathek, sonst der Titel */
  imageAlt?: string;
  href: string;
  /** Volltext (gerendertes HTML) */
  contentHtml?: string;
  organizer?: string;
  allDay?: boolean;
  /** Slugs der Terminkategorien, z. B. „highlight“ für den Blickfang der Startseite */
  categories?: string[];
  /** Gemeinde/Ortsteil für den Ortsfilter: boernichen, borstendorf, gruenhainichen, waldkirchen */
  ort?: string;
}

export async function getEvents(opts: { includePast?: boolean } = {}): Promise<EventItem[]> {
  return fetchWordPressEvents(opts);
}

function sortByDateDesc(items: NewsItem[]): NewsItem[] {
  return [...items].sort((a, b) => b.date.valueOf() - a.date.valueOf());
}
