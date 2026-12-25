# Dieser Ordner ist nicht mehr die Ablage der mu-Plugins

Ausgeliefert wird **`wp-plugin/mu-plugins/`** — der Workflow
`deploy-mu-plugins.yml` rsynct diesen Ordner bei jedem Push, der ihn
berührt, nach `wp-content/mu-plugins/` auf vv-wildenstein.com.

`docs/wordpress/` ist die ältere Konvention. Was hier noch liegt, wird
**nicht** automatisch ausgeliefert und muss von Hand hochgeladen werden:

- `vv-rest-cors.php`
- `vv-rest-downloads.php`
- `vv-rest-freibad.php`
- `vv-rest-hinweise.php`
- `wuw-*.php` (fünf Dateien, Kopien vom Server)

`vv-rest-profilfelder.php` und `vv-rest-amtsblatt.php` liegen aktuell nur in `wp-plugin/mu-plugins/` und werden vom Workflow ausgeliefert.

`vv-deploy-webhook.php` ist am 11.09.2026 nach `wp-plugin/mu-plugins/`
umgezogen: er löst jeden Neubau aus, und eine Datei, die das tut, sollte
sich nicht auf Handarbeit verlassen.

`burst_rest_api_optimizer.php` (fremd, vom Statistik-Plugin) liegt seit
25.12.2026 nicht mehr auf dem Server (per ls geprüft). Kommt es zurück, in
`deploy-mu-plugins.yml` als `--exclude` eintragen, sonst löscht `--delete` es.

Siehe [STAND-2026-09-11.md](../STAND-2026-09-11.md), Abschnitt 4.
