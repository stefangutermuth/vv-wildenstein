<?php
/**
 * Plugin Name: WuW – Veranstaltungen: Reiter Kommend/Abgelaufen
 * Description: Fügt der Veranstaltungs-Adminliste die Filter-Reiter "Kommend" und
 *              "Abgelaufen" (nach Startdatum) hinzu. Standardansicht = Kommend, damit
 *              die Liste kurz bleibt. "Alle" und die Status-Reiter bleiben vollständig
 *              (über explizite Links) erreichbar.
 * Author: gumu / Claude
 * Version: 1.0
 */

if ( ! defined( 'ABSPATH' ) ) exit;

class WuW_VW_Event_Time_Filter {

	const META = '_vw_event_start';

	public static function init() {
		add_action( 'pre_get_posts', [ __CLASS__, 'filter_query' ] );
		add_filter( 'views_edit-vw_event', [ __CLASS__, 'views' ] );
	}

	protected static function now() {
		return current_time( 'Y-m-d\TH:i' ); // lokale Zeit, gleiches Format wie _vw_event_start
	}

	/** Aktive Zeit-Auswahl: '' = keine (ein Status-Reiter ist aktiv), sonst upcoming|expired|all */
	protected static function current_when() {
		$status = isset( $_GET['post_status'] ) ? sanitize_key( $_GET['post_status'] ) : '';
		if ( $status !== '' && $status !== 'all' ) return '';           // Veröffentlicht/Entwürfe/Papierkorb/…
		if ( isset( $_GET['vw_time'] ) ) {
			$v = sanitize_key( $_GET['vw_time'] );
			if ( in_array( $v, [ 'upcoming', 'expired', 'all' ], true ) ) return $v;
		}
		return 'upcoming'; // Standard: kommende
	}

	public static function filter_query( $q ) {
		if ( ! is_admin() || ! $q->is_main_query() ) return;
		global $pagenow;
		if ( $pagenow !== 'edit.php' || $q->get( 'post_type' ) !== 'vw_event' ) return;
		if ( $q->get( 's' ) ) return; // Suche: alles durchsuchen

		$when = self::current_when();
		if ( $when === '' || $when === 'all' ) return;

		$mq = $q->get( 'meta_query' );
		if ( ! is_array( $mq ) ) $mq = [];
		$mq[] = [
			'key'     => self::META,
			'value'   => self::now(),
			'compare' => $when === 'expired' ? '<' : '>=',
			'type'    => 'CHAR',
		];
		$q->set( 'meta_query', $mq );
	}

	protected static function count( $when ) {
		static $cache = [];
		if ( isset( $cache[ $when ] ) ) return $cache[ $when ];
		$qq = new WP_Query( [
			'post_type'      => 'vw_event',
			'post_status'    => [ 'publish', 'draft', 'pending', 'future', 'private' ],
			'fields'         => 'ids',
			'posts_per_page' => 1,
			'no_found_rows'  => false,
			'meta_query'     => [ [
				'key'     => self::META,
				'value'   => self::now(),
				'compare' => $when === 'expired' ? '<' : '>=',
				'type'    => 'CHAR',
			] ],
		] );
		return $cache[ $when ] = (int) $qq->found_posts;
	}

	protected static function link( $vw_time ) {
		return admin_url( 'edit.php?post_type=vw_event&vw_time=' . $vw_time );
	}

	public static function views( $views ) {
		$when = self::current_when();

		// "Alle" auf expliziten vw_time=all umbiegen (sonst würde der Standard = Kommend greifen)
		if ( isset( $views['all'] ) ) {
			$views['all'] = preg_replace( "/href='[^']*'/", "href='" . esc_url( self::link( 'all' ) ) . "'", $views['all'] );
			$views['all'] = str_replace( [ ' class="current"', ' aria-current="page"' ], '', $views['all'] );
			if ( $when === 'all' ) {
				$views['all'] = str_replace( '<a ', '<a class="current" aria-current="page" ', $views['all'] );
			}
		}

		$mk = function ( $vw, $label, $count ) use ( $when ) {
			$cur = ( $when === $vw ) ? ' class="current" aria-current="page"' : '';
			return sprintf(
				'<a href="%s"%s>%s <span class="count">(%s)</span></a>',
				esc_url( self::link( $vw ) ), $cur, esc_html( $label ), number_format_i18n( $count )
			);
		};

		$tabs = [
			'vw_upcoming' => $mk( 'upcoming',  __( 'Kommend', 'vw-events' ),    self::count( 'upcoming' ) ),
			'vw_expired'  => $mk( 'expired',   __( 'Abgelaufen', 'vw-events' ), self::count( 'expired' ) ),
		];

		// direkt nach "all" einsortieren
		$new = [];
		$inserted = false;
		foreach ( $views as $k => $v ) {
			$new[ $k ] = $v;
			if ( $k === 'all' ) { $new += $tabs; $inserted = true; }
		}
		if ( ! $inserted ) $new = $tabs + $new;
		return $new;
	}
}
WuW_VW_Event_Time_Filter::init();
