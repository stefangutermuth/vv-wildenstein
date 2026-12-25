/* Gemeinsam für Verband und Börnichen: Börnichen verlinkt auf die Verbandsseiten
   und muss dieselben Adressen bilden. */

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
