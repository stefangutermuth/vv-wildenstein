/** Stellenanzeige aus WordPress (Inhaltstyp vvw_stelle). */
export interface GrhStelle {
  id: number;
  slug: string;
  titel: string;
  beschreibungHtml: string;
  arbeitgeber?: string;
  ort?: string;
  umfang?: string;
  ab?: string;
  frist?: string;
  bis?: string;
  email?: string;
  telefon?: string;
  website?: string;
  datei?: { url: string; typ: string; name: string };
  orte: string[];
  art: string[];
}
