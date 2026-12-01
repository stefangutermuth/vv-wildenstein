# Go-Live Verbandsseite — Ablaufplan

**Ausgangslage (Stand 17.08.2026)**

Die neue Seite ist inhaltlich fertig (Audit: 207 Einträge, keine Lücken) und läuft auf
`2026.vv-wildenstein.com`. Was den Go-Live blockiert, ist **nicht** die Seite, sondern die
Serverstruktur.

## Warum der Grünhainichen-Weg hier nicht funktioniert

| | Grünhainichen | Verband |
|---|---|---|
| Rolle im Netzwerk | Unterseite (blog_id 2) | **Hauptinstallation** (blog_id 1) |
| WordPress liegt physisch in | `vv-wildenstein.com/` | **`vv-wildenstein.com/`** |
| Domain umhängen | ein DB-Eintrag → fertig | greift ins Fundament |

Bei Grünhainichen wurde in der Datenbank die Domain der Unterseite von `gruenhainichen.com`
auf `alt.gruenhainichen.com` geändert und das Verzeichnis `gruenhainichen.com/` mit dem
Astro-Build gefüllt. WordPress selbst blieb unberührt, weil es woanders liegt.

Bei `vv-wildenstein.com` liegt WordPress **selbst** in dem Verzeichnis, das überschrieben
würde. Ohne Vorbereitung wären sofort weg:

- `vv-wildenstein.com/wp-admin` — Backend für **alle** Seiten des Netzwerks
- `/wp-json/...` — die Schnittstelle, aus der sich Grünhainichen, Börnichen, Mängelmelder
  **und** die neue Verbandsseite bedienen (alle vier fallen beim nächsten Build leer aus)
- Meldungs-Eingang des Mängelmelders

## Der Weg, der funktioniert (Stand 01.12.2026, geprüft)

Seit 10.09.2026 ist WordPress **kein Multisite** mehr; umgestellt werden nur
die Optionen `siteurl` und `home`, keine wp-config.

Vorbereitet:
- Vollbackup `~/golive-backup-20261201-1504/` (DB + Dateien, Prüfsummen)
- Subdomain `cms.vv-wildenstein.com` → bestehendes WordPress-Verzeichnis, Let's Encrypt aktiv
- Branch `golive-verband`: alle Seiten lesen von `cms.`; Verbandsseite deployt nach
  `/www/htdocs/w01f6038/vv-wildenstein-frontend/` ohne noindex; `.htaccess` leitet
  `/wp-content`, `/wp-admin`, `/wp-login.php`, `/wp-json`, `?wpdmdl` nach `cms.`,
  `/download/…` → `/downloads/`, 399 alte Beitragsadressen `/<kürzel>/` →
  `/neuigkeiten/<kürzel>/` (scripts/alte-adressen.mjs); mu-Plugin `vv-cms-nur-backend`
- Umstellbefehl auf dem Server: `php ~/golive-siteurl.php cms` (zurück: `… zurueck`)

**Reihenfolge (wichtig!): 1 → 2 → 3 ohne Pause zwischen 2 und 3**

1. **Branch nach main mergen.** Warten, bis deploy-verband, deploy-allinkl,
   deploy-maengelmelder und deploy-mu-plugins grün sind. Die Live-Seiten lesen
   dann schon von `cms.`; die neue Verbandsseite liegt unsichtbar in
   `vv-wildenstein-frontend/`. Das mu-Plugin tut unter der Hauptadresse nichts.
2. **KAS (Stefan):** Domain `vv-wildenstein.com` und `www` auf
   `/vv-wildenstein-frontend/` umstellen. Prüfen: `curl -sI https://vv-wildenstein.com/`
   liefert die Astro-Seite.
3. **Sofort danach:** `php ~/golive-siteurl.php cms`. Prüfen: Login unter
   `https://cms.vv-wildenstein.com/wp-admin`, `https://cms.vv-wildenstein.com/` → 301
   auf die Hauptadresse, REST 200, Testmeldung im Mängelmelder, Raumbuchung,
   Freibad-Anzeige, Downloads, alte Beitragsadressen.

Warum diese Reihenfolge: Stünde `home` schon auf `cms.`, während die Hauptadresse
noch WordPress ist, leiteten sich beide im Kreis um. Zwischen 2 und 3 kann sich die
Redaktion nicht anmelden (wenige Minuten).

**Rückweg:** `php ~/golive-siteurl.php zurueck`, dann im KAS die Domain wieder auf
`/vv-wildenstein.com/`, bei Bedarf Merge-Commit zurücknehmen.

**Nachlauf:** `2026.vv-wildenstein.com` auf die Hauptadresse umleiten, Sitemap in der
Search Console einreichen, Redaktion über die neue Anmeldeadresse
`cms.vv-wildenstein.com/wp-admin` informieren, Plugins aufräumen (erst deaktivieren).

## Archiv-Ansicht (bereits erledigt)

Auf dem Server liegt unter `/www/htdocs/w01f6038/alt.vv-wildenstein.com/` ein **statischer
Schnappschuss** des heutigen WordPress-Stands: 948 Seiten (alle Ämter, 38 Vereine, 58 Profile,
25 Tourismus-Einträge), 283 MB, mit rotem Archiv-Hinweis auf jeder Seite, `noindex`, kein PHP.
Alle internen Links sind wurzel-relativ — die Navigation bleibt im Archiv.

Sobald die Subdomain `alt.vv-wildenstein.com` im KAS auf dieses Verzeichnis zeigt, ist der
Stand zum Abgleichen erreichbar. Er ist vom Live-System **völlig unabhängig** und übersteht
den Umzug unverändert.
