/* Wann ein Termin zu Ende ist. Gemeinsam für Grünhainichen, Börnichen und Verband.
   .mjs statt .ts, damit `npm test` die Datei auch unter Node 20 direkt laden kann. */

/**
 * Ende eines Termins aus WordPress. Ein Ende, das nicht nach dem Beginn liegt, ist ein
 * Eingabefehler (BCV-Fasching: „19:00 Uhr bis 15:06 Uhr“) und zählt als fehlend.
 * @param {Date} start
 * @param {string | null | undefined} end
 * @returns {Date | undefined}
 */
export function gueltigesEnde(start, end) {
  const d = end ? new Date(end) : undefined;
  return d && d.valueOf() > start.valueOf() ? d : undefined;
}

/**
 * Zeitpunkt in ms, ab dem ein Termin vorbei ist. Ganztägige Termine und Termine ohne
 * Ende gelten bis zum Ende ihres letzten Tages.
 * @param {{ startDate: Date; endDate?: Date; endsAt?: Date; allDay?: boolean }} e
 * @returns {number}
 */
export function terminEnde(e) {
  const ende = e.endsAt ?? e.endDate;
  const d = new Date(ende ?? e.startDate);
  if (e.allDay || !ende) d.setHours(23, 59, 59, 999);
  return d.valueOf();
}
