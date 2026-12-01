/**
 * Nach dem Bauen: Weiterleitungen für alte WordPress-Adressen in dist/.htaccess.
 *
 * Bis zum Go-Live (Dezember 2026) lag unter vv-wildenstein.com das alte
 * WordPress. Dessen Beiträge hatten Adressen direkt unter der Wurzel
 * (vv-wildenstein.com/winterfeuer-am-28-12-2024-in-waldkirchen/), die neue
 * Seite führt sie unter /neuigkeiten/<kürzel>/. Diese alten Adressen stehen
 * in Suchmaschinen, verschickten Mails, Amtsblättern — und WordPress selbst
 * erzeugt sie weiter (unter cms.vv-wildenstein.com, von wo das mu-Plugin
 * vv-cms-nur-backend hierher umleitet).
 *
 * Erzeugt wird je gebautem Beitrag eine Zeile, aber nur, wenn es unter
 * derselben Adresse keine eigene Seite gibt. Deshalb beim Bauen statt mit
 * einer allgemeinen Regel: Die Liste ist exakt die gebaute Menge.
 */
import { readdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
const htaccess = join(dist, '.htaccess');
const marke = '# .html-Endung aus URLs entfernen';

const beitraege = readdirSync(join(dist, 'neuigkeiten'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== 'seite' && existsSync(join(dist, 'neuigkeiten', d.name, 'index.html')))
  .map((d) => d.name)
  // Eigene Seite unter derselben Adresse geht vor
  .filter((slug) => !existsSync(join(dist, slug)))
  .filter((slug) => /^[a-z0-9_-]+$/i.test(slug))
  .sort();

const regeln = [
  '# === Alte WordPress-Adressen (erzeugt von scripts/alte-adressen.mjs) ===',
  '# Kategorien und Einzelseiten, die es so nicht mehr gibt',
  'RewriteRule ^category/ /neuigkeiten/ [R=301,L]',
  'RewriteRule ^maengel-melder/?$ https://melder.vv-wildenstein.com/ [R=301,L]',
  'RewriteRule ^cookie-policy-eu/?$ /datenschutzerklaerung/ [R=301,L]',
  '# Feeds, Schlagwörter, Autoren',
  'RewriteRule ^(feed|comments/feed)/?$ /neuigkeiten/ [R=301,L]',
  'RewriteRule ^(tag|author)/ /neuigkeiten/ [R=301,L]',
  '# Vergangene Termine werden nicht mehr gebaut: auf die Terminübersicht',
  'RewriteCond %{REQUEST_FILENAME} !-d',
  'RewriteCond %{REQUEST_FILENAME}/index.html !-f',
  'RewriteRule ^veranstaltungen/[^/]+/?$ /veranstaltungen/ [R=301,L]',
  '# Sitemaps des alten Systems',
  'RewriteRule ^sitemap_index\\.xml$ /sitemap-index.xml [R=301,L]',
  'RewriteRule ^[a-z_-]+-sitemap[0-9]*\\.xml$ /sitemap-index.xml [R=301,L]',
  `# Beiträge: /<kürzel>/ → /neuigkeiten/<kürzel>/ (${beitraege.length} Stück)`,
  ...beitraege.map((s) => `RewriteRule ^${s}/?$ /neuigkeiten/${s}/ [R=301,L]`),
  '',
].join('\n');

const kopf = '# === Alte WordPress-Adressen';
const alt = readFileSync(htaccess, 'utf8');
if (alt.includes(kopf)) {
  console.log('alte-adressen: Regeln stehen schon in dist/.htaccess, nichts zu tun');
  process.exit(0);
}
if (!alt.includes(marke)) throw new Error(`Marke „${marke}" fehlt in dist/.htaccess`);
writeFileSync(htaccess, alt.replace(marke, `${regeln}\n${marke}`));
console.log(`alte-adressen: ${beitraege.length} Beitrags-Weiterleitungen in dist/.htaccess`);
