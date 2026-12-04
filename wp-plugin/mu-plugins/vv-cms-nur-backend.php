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
 *  - Vorschau beim Bearbeiten (nur angemeldet)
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

/* Vorschau oder Bearbeitung im Frontend: Die muss WordPress selbst zeigen. */
function vv_cms_ist_vorschau(): bool {
	if ( is_preview() || is_customize_preview() ) return true;
	foreach ( array_keys( $_GET ) as $k ) {
		if ( preg_match( '/^(preview|vc_|us_|elementor|fl_builder|et_fb|ct_builder)/i', (string) $k ) ) return true;
	}
	return false;
}

/* Admin-Leiste: „Zur Website“ und „Ansehen“ führen auf die neue Seite statt
   auf die alte Darstellung unter cms. Sonst denken Redakteure, das sei noch
   die alte Website. */
add_action( 'admin_bar_menu', static function ( WP_Admin_Bar $bar ): void {
	if ( ! vv_cms_ist_backend_host() ) return;
	foreach ( [ 'site-name', 'view-site' ] as $id ) {
		$knoten = $bar->get_node( $id );
		if ( $knoten ) {
			$knoten->href = VV_NEUE_SEITE . '/';
			$knoten->meta = array_merge( (array) $knoten->meta, [ 'target' => '_blank' ] );
			$bar->add_node( (array) $knoten );
		}
	}
	$ansehen = $bar->get_node( 'view' );
	if ( $ansehen && is_admin() ) {
		global $post;
		if ( $post instanceof WP_Post && $post->post_status === 'publish' ) {
			$ansehen->href = vv_cms_oeffentliche_adresse( get_permalink( $post ), $post );
			$ansehen->meta = array_merge( (array) $ansehen->meta, [ 'target' => '_blank' ] );
			$bar->add_node( (array) $ansehen );
		}
	}
}, 999 );

add_action( 'template_redirect', static function () {
	if ( ! vv_cms_ist_backend_host() ) return;
	if ( is_robots() ) return;                 // robots.txt oben
	/* Angemeldete wurden früher gar nicht weitergeleitet und sahen über die
	   Admin-Leiste die alte Seite. Jetzt bleibt nur die Vorschau beim
	   Bearbeiten (und ein Seiten-Editor im Frontend) auf cms. */
	if ( is_user_logged_in() && vv_cms_ist_vorschau() ) return;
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

/* WP to Buffer: Social-Media-Posts verlinken auf die neue Seite.
   WordPress kennt seine Beiträge als cms.vv-wildenstein.com/<kürzel>/. Das
   führt über zwei Weiterleitungen zwar ans Ziel, sähe in Facebook & Co. aber
   nach Redaktionssystem aus. Deshalb bekommt Buffer gleich die Adresse, unter
   der die neue Seite den Inhalt zeigt:
     Beitrag  → vv-wildenstein.com/neuigkeiten/<kürzel>/
     Termin   → vv-wildenstein.com/veranstaltungen/<kürzel>/
     sonst    → derselbe Pfad unter vv-wildenstein.com */
function vv_cms_oeffentliche_adresse( $url, $post ): string {
	$post = get_post( $post );
	if ( $post instanceof WP_Post ) {
		$slug = (string) $post->post_name;
		if ( $slug !== '' && strpos( $slug, '%' ) === false ) {
			if ( $post->post_type === 'post' )     return VV_NEUE_SEITE . '/neuigkeiten/' . $slug . '/';
			if ( $post->post_type === 'vw_event' ) return VV_NEUE_SEITE . '/veranstaltungen/' . $slug . '/';
		}
	}
	return (string) preg_replace( '#^https?://' . preg_quote( VV_CMS_HOST, '#' ) . '#i', VV_NEUE_SEITE, (string) $url );
}
add_filter( 'wp_to_buffer_publish_get_permalink', static function ( $url, $post ) {
	return vv_cms_oeffentliche_adresse( $url, $post );
}, 10, 2 );
// Kurzlinks (?p=123) kennt die neue Seite nicht: auch hier die volle Adresse.
add_filter( 'wp_to_buffer_publish_get_short_permalink', static function ( $url, $post ) {
	return vv_cms_oeffentliche_adresse( $url, $post );
}, 10, 2 );
