<?php
/**
 * Plugin Name: WuW – Broadcast US-Tile-Bild ummappen
 * Description: Sorgt dafür, dass ThreeWP Broadcast das Feld us_tile_additional_image
 *              (US/Impreza "Zusatzbild" in den erweiterten Einstellungen) wie das
 *              Beitragsbild behandelt: Die Attachment-ID wird auf die korrekte
 *              ID der Kind-Site umgemappt, statt sie wörtlich zu kopieren.
 * Author: gumu / Claude
 * Version: 1.0
 */

if ( ! defined( 'ABSPATH' ) ) exit;

define( 'WUW_TILE_FIELD', 'us_tile_additional_image' );

// 1) Beim Start des Broadcasts: Quell-Attachment zum Kopieren vormerken.
add_action( 'threewp_broadcast_broadcasting_started', function( $action ) {
	$bcd = $action->broadcasting_data;
	$id  = get_post_meta( $bcd->post->ID, WUW_TILE_FIELD, true );
	if ( $id && is_numeric( $id ) ) {
		$GLOBALS['wuw_tile_map'][ $bcd->post->ID ] = (int) $id;
		$bcd->try_add_attachment( (int) $id );
	}
} );

// 2) Auf der Kind-Site (nach Anhang-Kopie, vor restore_current_blog):
//    Feld auf die neue Attachment-ID setzen.
add_action( 'threewp_broadcast_broadcasting_before_restore_current_blog', function( $action ) {
	$bcd = $action->broadcasting_data;
	$src = $bcd->post->ID;
	if ( empty( $GLOBALS['wuw_tile_map'][ $src ] ) ) return;
	$old_id = $GLOBALS['wuw_tile_map'][ $src ];
	$new_id = $bcd->copied_attachments()->get( $old_id );
	if ( $new_id ) {
		update_post_meta( $bcd->new_post( 'ID' ), WUW_TILE_FIELD, $new_id );
	}
} );
