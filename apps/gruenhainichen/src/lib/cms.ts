/**
 * CMS-Adapter — eine einheitliche Schnittstelle für News, Events und Ortsteile.
 *
 * Quelle ist immer das WordPress des Verbands. Es gibt keine Beispieldaten: Ein Fehler
 * bricht den Bau ab, und die alte Seite bleibt online.
 */

import { fetchWordPressNews, fetchWordPressEvents } from './cms-wordpress';

export type Ortsteil = 'borstendorf' | 'gruenhainichen' | 'waldkirchen';
export type NewsCategory = 'verwaltung' | 'veranstaltung' | 'sperrung' | 'tourismus';
export type Severity = 'info' | 'warn' | 'alert';

/** Normalisiertes News-Item — aus WordPress. */
export interface NewsItem {
  slug: string;
  title: string;
  date: Date;
  category: NewsCategory;
  ortsteil?: Ortsteil | 'alle';
  image?: string;
  excerpt: string;
  /** Volltext (HTML) aus WordPress. */
  contentHtml?: string;
  featured: boolean;
  href: string;
  // Sperrungs-spezifische Felder (optional)
  affectedStreet?: string;
  detour?: string;
  validUntil?: Date;
  severity?: Severity;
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
  /** Slugs der Terminkategorien aus WordPress, z. B. „highlight“ für den Blickfang der Startseite. */
  categories?: string[];
  /** Vollständige Beschreibung als HTML aus WordPress. */
  descriptionHtml?: string;
}

/* Einmal pro Bau holen: Das Menü fragt auf fast jeder Seite danach. */
const eventsLaufend = new Map<boolean, Promise<EventItem[]>>();

export function getEvents(opts: { includePast?: boolean } = {}): Promise<EventItem[]> {
  const past = !!opts.includePast;
  if (!eventsLaufend.has(past)) {
    eventsLaufend.set(past, fetchWordPressEvents(opts));
  }
  return eventsLaufend.get(past)!;
}

function sortByDateDesc(items: NewsItem[]): NewsItem[] {
  return [...items].sort((a, b) => b.date.valueOf() - a.date.valueOf());
}

