<?php
/**
 * Plugin Name: WuW – Veranstaltungen: Gemeinde & Kategorien als Auswahl
 * Description: Stellt die Taxonomien der Veranstaltungen von Freitext-Schlagwörtern auf
 *              feste Auswahl mit Häkchen um (hierarchical). "Standorte" wird zu "Gemeinde"
 *              (steuert, auf welcher Website das Event erscheint) inkl. Hinweistext.
 * Author: gumu / Claude
 * Version: 1.0
 */

if ( ! defined( 'ABSPATH' ) ) exit;

/**
 * Registrierungs-Argumente der beiden Event-Taxonomien anpassen.
 */
add_filter( 'register_taxonomy_args', function ( $args, $taxonomy ) {

	// Gemeinde (ehem. Standorte) – Häkchen-Auswahl + Umbenennung + Hinweis
	if ( $taxonomy === 'vw_standort' ) {
		$args['hierarchical'] = true;                 // -> Checkbox-Metabox statt Freitext
		$args['meta_box_cb']  = 'wuw_gemeinde_meta_box';
		$args['labels'] = array_merge( (array) ( $args['labels'] ?? [] ), [
			'name'              => 'Gemeinde',
			'singular_name'     => 'Gemeinde',
			'menu_name'         => 'Gemeinden',
			'all_items'         => 'Alle Gemeinden',
			'edit_item'         => 'Gemeinde bearbeiten',
			'update_item'       => 'Gemeinde aktualisieren',
			'add_new_item'      => 'Neue Gemeinde hinzufügen',
			'new_item_name'     => 'Name der neuen Gemeinde',
			'search_items'      => 'Gemeinden suchen',
			'not_found'         => 'Keine Gemeinden gefunden',
		] );
	}

	// Event-Kategorien – ebenfalls feste Auswahl mit Häkchen
	if ( $taxonomy === 'vw_event_category' ) {
		$args['hierarchical'] = true;
	}

	return $args;
}, 20, 2 );

/**
 * Metabox "Gemeinde": Hinweistext + normale Checkbox-Liste (Kern-Funktion).
 */
function wuw_gemeinde_meta_box( $post, $box ) {
	if ( ! function_exists( 'post_categories_meta_box' ) ) {
		require_once ABSPATH . 'wp-admin/includes/meta-boxes.php';
	}
	echo '<p class="description" style="margin:0 0 10px;padding:8px;background:#fff8e5;border-left:4px solid #dba617;">'
		. esc_html__( 'Bitte gib an, auf welcher Website das Event erscheinen soll – Mehrfachauswahl möglich!', 'vw-events' )
		. '</p>';
	post_categories_meta_box( $post, $box );
}

/**
 * Spaltenüberschrift in der Liste ebenfalls "Gemeinde" nennen (Plugin setzt "Standort").
 */
add_filter( 'manage_vw_event_posts_columns', function ( $cols ) {
	if ( isset( $cols['vw_standort'] ) ) {
		$cols['vw_standort'] = __( 'Gemeinde', 'vw-events' );
	}
	return $cols;
}, 20 );
