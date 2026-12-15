<?php
/**
 * Plugin Name: VV — Amtsblatt-Ausgaben als REST
 * Description: Reicht dem CPT amtsblatt_download das Feld vv_amtsblatt (PDF, Größe, Datum, Ausgabennummer) in wp/v2 nach.
 * Version:     1.1.0
 *
 * Warum: wp/v2/amtsblatt_download liefert weder die ACF-Felder (acf = [])
 * noch die PDF-Datei als Anhang (_embedded leer), und Inhalt wie Auszug sind
 * bei diesen Einträgen leer. Der PDF-Link steckt in den Post-Metas
 * `datei_url` bzw. `datei` (Attachment-ID) — genau die liest dieses Plugin
 * aus, mehr nicht.
 *
 * register_rest_field hängt `vv_amtsblatt` an wp/v2/amtsblatt_download.
 * Genau so lesen es die drei Astro-Frontends (Verband, Grünhainichen,
 * Börnichen). Dieses Feld fehlte bis Version 1.1.0: das Plugin registrierte
 * NUR eine eigene Route (vvw/v1/amtsblatt, inzwischen entfernt, weil nichts
 * sie las). Die Verbandsseite zeigte dadurch „Alle 0 Ausgaben".
 *
 * Ablage: wp-content/mu-plugins/vv-rest-amtsblatt.php (vv-wildenstein.com)
 */

if ( ! defined( 'ABSPATH' ) ) exit;

add_action( 'rest_api_init', function () {

	register_rest_field( 'amtsblatt_download', 'vv_amtsblatt', [
		'get_callback' => static function ( $post ) {
			return vv_amtsblatt_daten( (int) $post['id'] );
		},
		'schema'       => [
			'description' => 'PDF-Adresse, Dateigröße, Veröffentlichungsdatum und Ausgabennummer',
			'type'        => 'object',
			'context'     => [ 'view', 'edit' ],
		],
	] );
} );

/**
 * Die Angaben zu einer Ausgabe aus den Post-Metas.
 *
 * @param int $id Post-ID im CPT amtsblatt_download.
 * @return array{pdfUrl:?string,groesse:int,veroeffentlicht:?string,ausgabeMonat:?int,ausgabeJahr:?int}
 */
function vv_amtsblatt_daten( int $id ): array {

	// Veröffentlichungsdatum: ACF-Feld (JJJJMMTT), sonst Post-Datum.
	$raw = (string) get_post_meta( $id, 'veroffentlichungsdatum', true );
	$veroeffentlicht = preg_match( '/^\d{8}$/', $raw )
		? substr( $raw, 0, 4 ) . '-' . substr( $raw, 4, 2 ) . '-' . substr( $raw, 6, 2 )
		: get_post_time( 'Y-m-d', false, $id );

	// PDF: direkte URL aus dem Meta, sonst über die Attachment-ID.
	$pdf = (string) get_post_meta( $id, 'datei_url', true );
	$att = (int) get_post_meta( $id, 'datei', true );
	if ( $pdf === '' && $att ) {
		$pdf = (string) wp_get_attachment_url( $att );
	}

	// Dateigröße nur, wenn die Datei über einen Anhang bekannt ist.
	$groesse = 0;
	if ( $att ) {
		$pfad = get_attached_file( $att );
		if ( $pfad && file_exists( $pfad ) ) {
			$groesse = (int) filesize( $pfad );
		}
	}

	/* Monat und Jahr der AUSGABE stehen nur im Titel („Amtsblatt 08/2026") —
	   ein eigenes Metafeld dafür gibt es nicht. Das ist auch die richtige
	   Quelle: Ausgabe 08/2026 erschien am 31. Juli, nach dem Erscheinungsdatum
	   stünde sie unter „Juli".
	   Bleibt null, wenn der Titel keine Nummer trägt — daran erkennen die
	   Frontends „Anzeigenpreise" und „Terminplan", die im selben Inhaltstyp
	   liegen, aber keine Ausgaben sind. */
	$monat = null;
	$jahr  = null;
	if ( preg_match( '#(\d{1,2})\s*/\s*(\d{4})#', (string) get_the_title( $id ), $m ) ) {
		$monat = (int) $m[1];
		$jahr  = (int) $m[2];
	}

	return [
		'pdfUrl'          => $pdf !== '' ? $pdf : null,
		'groesse'         => $groesse,
		'veroeffentlicht' => $veroeffentlicht ?: null,
		'ausgabeMonat'    => $monat,
		'ausgabeJahr'     => $jahr,
	];
}
