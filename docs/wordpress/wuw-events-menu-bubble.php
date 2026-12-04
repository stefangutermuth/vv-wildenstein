<?php
/**
 * Plugin Name: WuW – Veranstaltungen: offene als Menü-Zahl
 * Description: Zeigt am Admin-Menü "Veranstaltungen" eine Benachrichtigungs-Zahl
 *              mit der Anzahl offener (pending) Einreichungen – wie bei den
 *              ausstehenden Kommentaren.
 * Author: gumu / Claude
 * Version: 1.0
 */

if ( ! defined( 'ABSPATH' ) ) exit;

add_action( 'admin_menu', function () {
	if ( ! post_type_exists( 'vw_event' ) ) return;

	$counts = wp_count_posts( 'vw_event' );
	$pending = isset( $counts->pending ) ? (int) $counts->pending : 0;
	if ( $pending < 1 ) return;

	global $menu;
	if ( empty( $menu ) || ! is_array( $menu ) ) return;

	$slug   = 'edit.php?post_type=vw_event';
	$bubble = sprintf(
		' <span class="awaiting-mod count-%1$d"><span class="pending-count" aria-hidden="true">%2$s</span><span class="screen-reader-text">%3$s</span></span>',
		$pending,
		number_format_i18n( $pending ),
		esc_html( sprintf( _n( '%s offene Veranstaltung', '%s offene Veranstaltungen', $pending, 'vw-events' ), number_format_i18n( $pending ) ) )
	);

	foreach ( $menu as $i => $item ) {
		if ( isset( $item[2] ) && $item[2] === $slug ) {
			$menu[ $i ][0] .= $bubble;
			break;
		}
	}
}, 999 );
