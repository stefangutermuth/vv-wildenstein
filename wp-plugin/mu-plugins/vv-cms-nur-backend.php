<?php
/**
 * Plugin Name: VV · cms. nur als Redaktionssystem
 * Description: Unter cms.vv-wildenstein.com zeigt WordPress keine Webseite mehr. Besucher landen auf der neuen Seite vv-wildenstein.com; Backend, Schnittstelle, Medien und Downloads bleiben erreichbar.
 * Version:     1.0.0
 *
 * Warum: Seit dem Go-Live (Dezember 2026) ist vv-wildenstein.com die neue,
 * statische Verbandsseite. WordPress läuft weiter, weil es alle vier Seiten
 * (Verband, Grünhainichen, Börnichen, Mängelmelder) mit Inhalten versorgt —
 * aber nur noch unter cms.vv-wildenstein.com. Die alte Darstellung dort soll
 * niemand mehr sehen und keine Suchmaschine finden, sonst stünden zwei
 * Fassungen derselben Seite im Netz.
 *
 * Was bleibt erreichbar:
 *  - /wp-admin, /wp-login.php (laufen nicht über template_redirect)
 *  - /wp-json/… (Schnittstelle, ebenso nicht über template_redirect)
 *  - /wp-content/… (Dateien liefert der Webserver direkt aus)
 *  - ?wpdmdl=… (Downloads des Download-Managers)
 *  - Vorschau für angemeldete Redakteurinnen und Redakteure
 *
 * Alles andere wird auf dieselbe Adresse unter vv-wildenstein.com umgeleitet.
 * Unter der Hauptadresse selbst tut dieses Plugin nichts (wichtig für die
 * Zeit vor der Umstellung).
 *
 * Ablage: wp-content/mu-plugins/vv-cms-nur-backend.php
 */

if ( ! defined( 'ABSPATH' ) ) exit;

const VV_CMS_HOST     = 'cms.vv-wildenstein.com';
const VV_NEUE_SEITE   = 'https://vv-wildenstein.com';

function vv_cms_ist_backend_host(): bool {
	$host = strtolower( (string) ( $_SERVER['HTTP_HOST'] ?? '' ) );
	return $host === VV_CMS_HOST;
}

/* Keine Suchmaschine soll irgendetwas unter cms. aufnehmen. */
add_action( 'send_headers', static function () {
	if ( vv_cms_ist_backend_host() ) {
		header( 'X-Robots-Tag: noindex, nofollow', true );
	}
} );

/* Seiten nicht, Medien schon: Die neuen Seiten binden Bilder und PDFs direkt
   von cms. ein. Ein pauschales „Disallow: /" nähme sie Suchmaschinen weg.
   Google folgt der spezifischeren Regel, Allow gewinnt also. */
add_filter( 'robots_txt', static function ( $ausgabe ) {
	if ( ! vv_cms_ist_backend_host() ) return $ausgabe;
	return "User-agent: *\nAllow: /wp-content/uploads/\nAllow: /*?wpdmdl=\nAllow: /*&wpdmdl=\nDisallow: /\n";
}, 99 );

/* Absender der WordPress-Mails: Seit home_url auf cms. zeigt, hieße der
   Standard-Absender wordpress@cms.vv-wildenstein.com. Den behalten wir wie
   bisher bei wordpress@vv-wildenstein.com — gleiche Zustellbarkeit, kein
   neues Postfach nötig. Eigene Absender von Plugins bleiben unberührt. */
add_filter( 'wp_mail_from', static function ( $from ) {
	return strtolower( (string) $from ) === 'wordpress@' . VV_CMS_HOST ? 'wordpress@vv-wildenstein.com' : $from;
}, 99 );

add_action( 'template_redirect', static function () {
	if ( ! vv_cms_ist_backend_host() ) return;
	if ( is_robots() ) return;                 // robots.txt oben
	if ( is_user_logged_in() ) return;         // Vorschau beim Bearbeiten
	if ( isset( $_GET['wpdmdl'] ) ) return;    // Dateien aus dem Download-Manager

	$pfad = (string) ( $_SERVER['REQUEST_URI'] ?? '/' );
	/* Fehlende Dateien unter /wp-content (gelöschtes Bild, Tippfehler) landen
	   bei WordPress. Weiterleiten ginge im Kreis: Die Hauptadresse schickt
	   /wp-content/… wieder hierher. Also schlicht „nicht gefunden". */
	if ( preg_match( '#^/(wp-content|wp-includes|wp-admin|wp-json)(/|$)#', $pfad ) ) {
		status_header( 404 );
		nocache_headers();
		exit;
	}
	wp_redirect( VV_NEUE_SEITE . $pfad, 301, 'VV cms' );
	exit;
}, 0 );
