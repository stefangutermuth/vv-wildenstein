/**
 * Telefonfelder aus dem Redaktionssystem in wählbare Verweise zerlegen.
 *
 * Vorher wurde aus dem ganzen Feld ein einziger tel:-Verweis, indem alles
 * außer Ziffern und „+“ wegfiel. Bei zwei Nummern im Feld entstand so eine
 * unwählbare Ziffernkette: „037294/879946   0172/6116648“ wurde zu
 * tel:03729487994601726116648, „+49 (0) 37294 1265“ zu tel:+490372941265.
 *
 * Jetzt bleibt der Feldtext vollständig stehen (auch Zusätze wie „Wilfried
 * Hempe:“ oder „(Hotline Havarie-Service & Ersatzteile)“), und nur die
 * Nummern darin werden einzeln verlinkt.
 */

export interface TelTeil {
  text: string;
  /** Nur gesetzt, wenn der Teil eine wählbare Nummer ist. */
  href?: string;
  /**
   * Nur Leerraum zwischen zwei Nummern („037294/96491  0173/9616813“). Im
   * Browser schrumpft er auf ein Leerzeichen, dann sähen beide Verweise wie
   * einer aus. Die Anzeige setzt dafür einen Zeilenumbruch oder „ · “.
   */
  nurAbstand?: boolean;
}

/**
 * Eine Nummer: Ziffernblöcke, getrennt durch höchstens EIN Leerzeichen, „/“,
 * „-“ oder eine Klammer. Zwei Leerzeichen, Komma, „oder“, „und“ trennen
 * dagegen zwei Nummern, weil die Redaktion so mehrere Nummern in ein Feld
 * schreibt („037294/96491  0173/9616813“, „015255263696 oder 01622110490“).
 * Erfasst werden auch „(03 72 94) 16 50“, „037294 / 1612“, „(+49) 37294 939-0“
 * und „+49(0)171 4479350“. „Ein Leerzeichen“ meint jedes einzelne, auch
 * das schmale (U+2009) aus „01 76 - 42 04 67 44“, das die Redaktion aus
 * Textprogrammen mitbringt; zwei hintereinander trennen trotzdem.
 */
const NUMMER =
  /(?:\([^\S\r\n]?\+?\d[\d \u00a0\u2009\u202f]*\)|\+\d+(?:[^\S\r\n]?\(0\))?|\d)(?:(?:[^\S\r\n]?[/\-\u2010-\u2013][^\S\r\n]?|[^\S\r\n]?\(0\)[^\S\r\n]?|\)[^\S\r\n]?|[^\S\r\n])?\d+)*/g;
// [^\S\r\n] ist ein Leerzeichen, aber kein Zeilenumbruch: Eine neue Zeile trennt zwei Nummern.

/** Vorwahl am Anfang einer Nummer: „037294“ aus „037294/ 170-0“. */
function vorwahlVon(nummer: string): string | undefined {
  const m = /^\(?\s?(0\d{2,5})\s?[)/\s-]/.exec(nummer);
  return m?.[1].replace(/\s/g, '');
}

/**
 * Aus einer gefundenen Nummer den Wert für tel: bilden. Gibt undefined
 * zurück, wenn die Ziffernfolge nicht wählbar ist (zu kurz oder zu lang),
 * dann bleibt der Text ohne Verweis stehen.
 */
function telWert(nummer: string, vorwahl?: string): string | undefined {
  let n = nummer.trim()
    // „(+49) 37294 …“ → „+49 37294 …“
    .replace(/^\(\s?(\+\d+)\s?\)/, '$1')
    // „+49 (0) 37294“ → „+49 37294“: Die 0 in Klammern wird international nicht gewählt.
    .replace(/^(\+\d+)\s?\(0\)/, '$1');
  let ziffern = n.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
  // „+49 037294 …“ ohne Klammer, dieselbe überzählige 0
  ziffern = ziffern.replace(/^\+49 ?0/, '+49');
  /* „037294/ 170-0 oder 170-10“: Die zweite Nummer ist nur die Durchwahl
     ohne Vorwahl. Sie gehört zum selben Anschluss, also die Vorwahl davor. */
  if (!/^[+0]/.test(ziffern) && vorwahl && ziffern.length <= 6) ziffern = vorwahl + ziffern;
  // Notrufe und Behördennummer: kurz, aber überall ohne Vorwahl wählbar
  // (die Feuerwehr Börnichen nennt „112“).
  if (/^(?:110|112|115|116\d{3})$/.test(ziffern)) return `tel:${ziffern}`;
  const anzahl = ziffern.replace('+', '').length;
  // Ohne Vorwahl („87492“) ist eine Nummer vom Handy aus nicht wählbar,
  // mehr als 15 Ziffern gibt es nach E.164 nicht.
  if (!/^[+0]/.test(ziffern) || anzahl < 6 || anzahl > 15) return undefined;
  return `tel:${ziffern}`;
}

/**
 * Zerlegt ein Telefonfeld in Text- und Nummernteile. Der zusammengesetzte
 * Text aller Teile ergibt wieder genau das Feld, es geht nichts verloren.
 * Beispiel: „015255263696 oder 01622110490“ →
 *   [{ text: '015255263696', href: 'tel:015255263696' },
 *    { text: ' oder ' },
 *    { text: '01622110490', href: 'tel:01622110490' }]
 */
export function telefonTeile(roh: string): TelTeil[] {
  const teile: TelTeil[] = [];
  let pos = 0;
  let vorwahl: string | undefined;
  for (const m of roh.matchAll(NUMMER)) {
    const text = m[0];
    const start = m.index ?? 0;
    const href = telWert(text, vorwahl);
    if (!href) continue;
    if (start > pos) teile.push({ text: roh.slice(pos, start) });
    teile.push({ text, href });
    vorwahl = vorwahlVon(text) ?? vorwahl;
    pos = start + text.length;
  }
  if (pos < roh.length) teile.push({ text: roh.slice(pos) });
  for (let i = 1; i < teile.length - 1; i++) {
    if (!teile[i].href && teile[i - 1].href && teile[i + 1].href && !teile[i].text.trim()) {
      teile[i].nurAbstand = true;
    }
  }
  return teile;
}

/** Enthält das Feld mindestens eine wählbare Nummer? */
export function hatTelefonnummer(roh?: string): boolean {
  return Boolean(roh && telefonTeile(roh).some((t) => t.href));
}
