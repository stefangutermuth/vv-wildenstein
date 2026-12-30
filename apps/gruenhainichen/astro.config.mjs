import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

export default defineConfig({
  site: 'https://www.gruenhainichen.com',
  integrations: [
    {
      // Bricht den Bau ab, wenn ein WordPress-Abruf scheiterte (src/lib/wp-cache.ts).
      // Dann wird nichts hochgeladen, und die alte Seite bleibt online.
      name: 'wp-abruf-waechter',
      hooks: {
        'astro:build:done': () => {
          const fehler = globalThis.__wpAbrufFehler ?? [];
          if (fehler.length) {
            throw new Error(`${fehler.length} WordPress-Abrufe fehlgeschlagen, Bau abgebrochen:\n${fehler.slice(0, 10).join('\n')}`);
          }
        },
      },
    },
    sitemap({
      // Seiten, die für die Suche keinen Wert haben oder Nutzerzustand brauchen.
      filter: (page) =>
        !page.includes('/gemeinde/amtsblatt/einreichen') &&
        // EURORANDO 2026 ist vorbei: Seite bleibt für alte Links erreichbar
        !page.includes('/veranstaltungen/eurorando-2026') &&
        // Raummiete noch nicht freigegeben: erreichbar zum Ansehen,
        // aber nicht in der Sitemap (die Seiten tragen zusätzlich noindex).
        !page.includes('/gemeinde/raeume') &&
        // Ältere Fassungen der Wanderkarte: nicht verlinkt, tragen noindex.
        !page.includes('/tourismus/wandern/karte/') &&
        !page.includes('/tourismus/wandern/karte-3d') &&
        !page.includes('/404'),
      changefreq: 'weekly',
      lastmod: new Date(),
    }),
  ],
  build: {
    inlineStylesheets: 'auto',
  },
  vite: {
    css: {
      devSourcemap: true,
    },
  },
});
