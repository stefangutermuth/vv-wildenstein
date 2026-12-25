/**
 * CMS-Adapter — eine einheitliche Schnittstelle für News, Events und Ortsteile.
 *
 * Quelle steuert die ENV-Variable `PUBLIC_CMS_SOURCE`:
 *   - "local"     → liest aus Astro Content Collections (Phase 1, Default)
 *   - "wordpress" → fetched aus dem WordPress-REST von vv-wildenstein.com (Phase 2)
 *
 * Bei "wordpress" gibt es keinen Rückfall auf die lokalen Beispieldaten: Ein
 * Fehler bricht den Bau ab, und die alte Seite bleibt online.
 */

import type { CollectionEntry } from 'astro:content';
import { getCollection } from 'astro:content';
import { fetchWordPressNews, fetchWordPressEvents } from './cms-wordpress';

export type Ortsteil = 'borstendorf' | 'gruenhainichen' | 'waldkirchen';
export type NewsCategory = 'verwaltung' | 'veranstaltung' | 'sperrung' | 'tourismus';
export type Severity = 'info' | 'warn' | 'alert';

/** Normalisiertes News-Item — egal ob aus Local oder WP. */
export interface NewsItem {
  slug: string;
  title: string;
  date: Date;
  category: NewsCategory;
  ortsteil?: Ortsteil | 'alle';
  image?: string;
  excerpt: string;
  /** Volltext (HTML) aus WordPress; fehlt bei lokalen Einträgen. */
  contentHtml?: string;
  featured: boolean;
  href: string;
  // Sperrungs-spezifische Felder (optional)
  affectedStreet?: string;
  detour?: string;
  validUntil?: Date;
  severity?: Severity;
}

const SOURCE = (
  import.meta.env.PUBLIC_CMS_SOURCE ??
  (typeof process !== 'undefined' ? process.env.PUBLIC_CMS_SOURCE : undefined) ??
  'local'
).toLowerCase();

export async function getNews(): Promise<NewsItem[]> {
  if (SOURCE === 'wordpress') return sortByDateDesc(await fetchWordPressNews());
  return sortByDateDesc(await getLocalNews());
}

async function getLocalNews(): Promise<NewsItem[]> {
  const entries = await getCollection('news');
  return entries.map((e: CollectionEntry<'news'>) => ({
    slug: e.slug,
    title: e.data.title,
    date: e.data.date,
    category: e.data.category,
    ortsteil: e.data.ortsteil,
    image: e.data.image,
    excerpt: e.data.excerpt,
    featured: e.data.featured ?? false,
    href: `/neuigkeiten/${e.slug}`,
    affectedStreet: e.data.affectedStreet,
    detour: e.data.detour,
    validUntil: e.data.validUntil,
    severity: e.data.severity,
  }));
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
    eventsLaufend.set(past, SOURCE === 'wordpress' ? fetchWordPressEvents(opts) : getLocalEvents());
  }
  return eventsLaufend.get(past)!;
}

async function getLocalEvents(): Promise<EventItem[]> {
  const entries = await getCollection('events');
  const now = new Date();
  return entries
    .map((e: CollectionEntry<'events'>) => ({
      slug: e.slug,
      title: e.data.title,
      startDate: e.data.startDate,
      endDate: e.data.endDate,
      location: e.data.location,
      ortsteil: e.data.ortsteil,
      teaser: e.data.teaser,
      featured: e.data.featured ?? false,
      image: e.data.image,
      href: `/veranstaltungen/${e.slug}`,
    }))
    .filter((e) => (e.endDate ?? e.startDate).valueOf() >= now.valueOf())
    .sort((a, b) => a.startDate.valueOf() - b.startDate.valueOf());
}

function sortByDateDesc(items: NewsItem[]): NewsItem[] {
  return [...items].sort((a, b) => b.date.valueOf() - a.date.valueOf());
}

