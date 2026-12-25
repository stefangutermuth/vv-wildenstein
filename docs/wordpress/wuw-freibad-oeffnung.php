<?php
/**
 * Plugin Name: WuW – Freibad-Öffnungszeiten
 * Description: Beitragstyp "Freibad-Öffnung" zur einfachen Pflege der (begrenzten)
 *              Öffnungstermine des Freibads Borstendorf. Zeigt automatisch eine
 *              farbige Status-Box auf der Freibad-Profilseite und per Shortcode
 *              [freibad_status] überall – auch auf den Kind-Seiten (liest die
 *              Termine von der Hauptseite). Vergangene Termine laufen automatisch aus.
 * Author: gumu / Claude
 * Version: 1.0
 */

if ( ! defined( 'ABSPATH' ) ) exit;

final class WuW_Freibad_Oeffnung {

	const CPT       = 'freibad_oeffnung';
	const PROFILE   = 'freibad-borstendorf'; // Slug der tourismus-Profilseite
	const NONCE     = 'wuw_fb_save';

	public static function statuses() {
		return [
			'geoeffnet'       => [ 'label' => 'Geöffnet',                 'bg' => '#e6f4ea', 'border' => '#1e7e34', 'fg' => '#14532d', 'icon' => '✅' ],
			'voraussichtlich' => [ 'label' => 'Voraussichtlich geöffnet', 'bg' => '#fff8e5', 'border' => '#dba617', 'fg' => '#7a5b00', 'icon' => '🌤️' ],
			'geschlossen'     => [ 'label' => 'Geschlossen',              'bg' => '#fdecea', 'border' => '#b32d2e', 'fg' => '#7a1f1f', 'icon' => '⛔' ],
			'abgesagt'        => [ 'label' => 'Öffnung abgesagt',         'bg' => '#fdecea', 'border' => '#b32d2e', 'fg' => '#7a1f1f', 'icon' => '⛔' ],
		];
	}

	public static function init() {
		add_action( 'init', [ __CLASS__, 'register_cpt' ] );
		add_action( 'admin_menu', [ __CLASS__, 'settings_menu' ] );
		add_action( 'add_meta_boxes', [ __CLASS__, 'meta_box' ] );
		add_action( 'save_post_' . self::CPT, [ __CLASS__, 'save' ], 10, 2 );
		add_filter( 'manage_' . self::CPT . '_posts_columns', [ __CLASS__, 'columns' ] );
		add_action( 'manage_' . self::CPT . '_posts_custom_column', [ __CLASS__, 'column' ], 10, 2 );
		add_shortcode( 'freibad_status', [ __CLASS__, 'shortcode' ] );
		add_filter( 'the_content', [ __CLASS__, 'inject_profile' ], 20 );
		// WPBakery für diesen Beitragstyp komplett deaktivieren (Editor + „Klassischer Modus")
		add_filter( 'vc_check_post_type_validation', [ __CLASS__, 'disable_wpbakery' ], 10, 2 );
		// Titelfeld ausblenden – Titel wird automatisch aus dem Zeitraum erzeugt
		add_action( 'admin_head', [ __CLASS__, 'hide_title_field' ] );
		// Dashboard-Widget mit Status-Schnellumschaltung
		add_action( 'wp_dashboard_setup', [ __CLASS__, 'dashboard_setup' ] );
		add_action( 'wp_ajax_wuw_fb_set_status', [ __CLASS__, 'ajax_set_status' ] );
	}

	/* ---------- Dashboard-Widget ---------- */

	public static function primary_opening() {
		$items = self::get_openings();
		if ( empty( $items ) ) return null;
		$today = current_time( 'Y-m-d' );
		foreach ( $items as $it ) {
			$bis = $it['bis'] ?: $it['von'];
			if ( $it['von'] <= $today && $today <= $bis ) return $it;
		}
		return $items[0];
	}

	public static function dashboard_setup() {
		if ( is_multisite() && ! is_main_site() ) return;
		if ( ! current_user_can( 'edit_posts' ) ) return;
		wp_add_dashboard_widget( 'wuw_fb_dash', '🏊 Freibad Borstendorf', [ __CLASS__, 'dashboard_render' ] );
	}

	public static function dashboard_render() {
		$p = self::primary_opening();
		$add_url = admin_url( 'post-new.php?post_type=' . self::CPT );

		if ( ! $p ) {
			echo '<p>Aktuell ist kein Öffnungstermin angelegt.</p>';
			echo '<p><a class="button button-primary" href="' . esc_url( $add_url ) . '">Öffnung anlegen</a></p>';
			return;
		}

		$sts    = self::statuses();
		$cur    = $sts[ $p['status'] ] ?? $sts['voraussichtlich'];
		$range  = self::format_range( $p['von'], $p['bis'] );
		$time   = self::format_time( $p['zv'], $p['zb'] );
		$nonce  = wp_create_nonce( 'wuw_fb_status' );
		$span_style = 'background:' . $cur['bg'] . ';border:1px solid ' . $cur['border'] . ';color:' . $cur['fg'] . ';padding:2px 10px;border-radius:12px;font-weight:600;';

		echo '<div id="wuw-fb-dash" data-id="' . (int) $p['id'] . '" data-nonce="' . esc_attr( $nonce ) . '">';
		echo '<p style="margin:.2em 0;"><strong>Nächste Öffnung:</strong> ' . esc_html( $range ) . ( $time ? ', ' . esc_html( $time ) : '' ) . '</p>';
		echo '<p style="margin:.2em 0 1em;">Status: <span class="wuw-fb-cur" style="' . esc_attr( $span_style ) . '">' . esc_html( $cur['icon'] . ' ' . $cur['label'] ) . '</span></p>';
		echo '<p style="margin:.2em 0;font-weight:600;">Schnell umschalten:</p>';
		echo '<div class="wuw-fb-btns" style="display:flex;flex-wrap:wrap;gap:8px;">';
		foreach ( $sts as $key => $s ) {
			$active = ( $key === $p['status'] ) ? 'box-shadow:0 0 0 3px ' . $s['border'] . ';' : '';
			echo '<button type="button" class="wuw-fb-btn button" data-status="' . esc_attr( $key ) . '" '
				. 'style="background:' . $s['bg'] . ';border-color:' . $s['border'] . ';color:' . $s['fg'] . ';height:auto;padding:6px 12px;' . $active . '">'
				. esc_html( $s['icon'] . ' ' . $s['label'] ) . '</button>';
		}
		echo '</div>';
		echo '<p class="wuw-fb-msg" style="min-height:1.4em;margin:.8em 0 0;color:#1e7e34;"></p>';
		echo '<p style="margin:.4em 0 0;"><a href="' . esc_url( $add_url ) . '">+ Weitere Öffnung anlegen</a> · <a href="' . esc_url( admin_url( 'edit.php?post_type=' . self::CPT ) ) . '">Alle Öffnungen</a></p>';
		echo '</div>';
		?>
		<script>
		jQuery(function($){
			var $w = $('#wuw-fb-dash'); if(!$w.length) return;
			$w.on('click','.wuw-fb-btn',function(){
				var $b=$(this), st=$b.data('status');
				$w.find('.wuw-fb-msg').css('color','#666').text('Speichere…');
				$.post(ajaxurl,{action:'wuw_fb_set_status',id:$w.data('id'),status:st,nonce:$w.data('nonce')},function(r){
					if(r&&r.success){
						$w.find('.wuw-fb-cur').html(r.data.icon+' '+r.data.label).attr('style',r.data.style);
						$w.find('.wuw-fb-btn').css('box-shadow','none');
						$b.css('box-shadow','0 0 0 3px '+r.data.border);
						$w.find('.wuw-fb-msg').css('color','#1e7e34').text('Gespeichert ✓ – sofort auf der Website sichtbar.');
					} else {
						$w.find('.wuw-fb-msg').css('color','#b32d2e').text('Fehler beim Speichern.');
					}
				}).fail(function(){ $w.find('.wuw-fb-msg').css('color','#b32d2e').text('Fehler beim Speichern.'); });
			});
		});
		</script>
		<?php
	}

	public static function ajax_set_status() {
		check_ajax_referer( 'wuw_fb_status', 'nonce' );
		$id     = isset( $_POST['id'] ) ? absint( $_POST['id'] ) : 0;
		$status = isset( $_POST['status'] ) ? sanitize_key( $_POST['status'] ) : '';
		$sts    = self::statuses();
		if ( ! $id || ! isset( $sts[ $status ] ) ) wp_send_json_error();
		if ( get_post_type( $id ) !== self::CPT || ! current_user_can( 'edit_post', $id ) ) wp_send_json_error();
		update_post_meta( $id, '_fb_status', $status );
		// Reine Meta-Änderung löst den Webhook nicht aus, die Seiten zeigten den alten Stand.
		if ( function_exists( 'vv_deploy_trigger' ) ) vv_deploy_trigger( "freibad:status#{$id}" );
		$s = $sts[ $status ];
		wp_send_json_success( [
			'label'  => $s['label'],
			'icon'   => $s['icon'],
			'border' => $s['border'],
			'style'  => 'background:' . $s['bg'] . ';border:1px solid ' . $s['border'] . ';color:' . $s['fg'] . ';padding:2px 10px;border-radius:12px;font-weight:600;',
		] );
	}

	public static function disable_wpbakery( $valid, $type ) {
		return $type === self::CPT ? false : $valid;
	}

	public static function hide_title_field() {
		$s = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
		if ( $s && $s->post_type === self::CPT && in_array( $s->base, [ 'post', 'post-new' ], true ) ) {
			echo '<style>#titlediv{display:none;}</style>';
		}
	}

	public static function register_cpt() {
		$main = ! is_multisite() || is_main_site();
		register_post_type( self::CPT, [
			'labels' => [
				'name'          => 'Freibad-Öffnung',
				'singular_name' => 'Freibad-Öffnung',
				'menu_name'     => 'Freibad-Öffnung',
				'add_new'       => 'Öffnung hinzufügen',
				'add_new_item'  => 'Neue Öffnung',
				'edit_item'     => 'Öffnung bearbeiten',
				'all_items'     => 'Alle Öffnungen',
			],
			'public'             => false,
			'show_ui'            => $main,
			'show_in_menu'       => $main,
			'publicly_queryable' => false,
			'exclude_from_search'=> true,
			'has_archive'        => false,
			'rewrite'            => false,
			'menu_icon'          => 'dashicons-calendar-alt',
			'menu_position'      => 23,
			'supports'           => [ 'title' ],
			'capability_type'    => 'post',
		] );
	}

	/* ---------- Admin: Einstellung / Shortcode ---------- */

	public static function settings_menu() {
		if ( is_multisite() && ! is_main_site() ) return;
		add_submenu_page(
			'edit.php?post_type=' . self::CPT,
			'Einstellung & Shortcode',
			'Einstellung',
			'edit_posts',
			'freibad_einstellung',
			[ __CLASS__, 'settings_render' ]
		);
	}

	public static function settings_render() {
		$sc = '[freibad_status]';
		?>
		<div class="wrap">
			<h1>Freibad-Öffnung – Einstellung</h1>

			<h2>Shortcode</h2>
			<p>Mit diesem Shortcode kannst du die Öffnungs-Status-Box auf jeder Seite oder in jedem Beitrag einfügen (z. B. auf der Startseite):</p>
			<p>
				<input type="text" id="wuw-fb-sc" readonly value="<?php echo esc_attr( $sc ); ?>"
					style="font-family:monospace;font-size:16px;font-weight:600;padding:8px 12px;width:260px;max-width:100%;"
					onclick="this.select();">
				<button type="button" class="button button-primary" onclick="var i=document.getElementById('wuw-fb-sc');i.select();document.execCommand('copy');this.textContent='Kopiert ✓';">In Zwischenablage kopieren</button>
			</p>

			<h2>Wo die Box automatisch erscheint</h2>
			<ul style="list-style:disc;padding-left:20px;max-width:760px;">
				<li>Automatisch oben auf der <strong>Freibad-Profilseite</strong> (<code>/tourismus/freibad-borstendorf/</code>) – dort ist <em>kein</em> Shortcode nötig.</li>
				<li>Überall sonst per Shortcode <code><?php echo esc_html( $sc ); ?></code> (Seiten, Beiträge, Textblöcke).</li>
				<li>Auch auf <strong>gruenhainichen.com</strong> – zeigt automatisch dieselben Termine (hier auf der Hauptseite gepflegt).</li>
			</ul>

			<h2>So funktioniert's</h2>
			<ul style="list-style:disc;padding-left:20px;max-width:760px;">
				<li>Neue Öffnung: links unter <strong>„Freibad-Öffnung → Öffnung hinzufügen"</strong> anlegen (Datum, Uhrzeit, Status, Hinweis).</li>
				<li>Farben: 🟢 Geöffnet · 🟡 Voraussichtlich · 🔴 Geschlossen/Abgesagt.</li>
				<li><strong>Vergangene Termine verschwinden automatisch</strong> – du musst nichts löschen.</li>
			</ul>

			<h2>Aktuelle Vorschau</h2>
			<div style="max-width:640px;border:1px dashed #ccc;padding:16px;border-radius:8px;background:#fff;">
				<?php echo self::render_box(); ?>
			</div>
		</div>
		<?php
	}

	/* ---------- Admin: Metabox ---------- */

	public static function meta_box() {
		add_meta_box( 'wuw_fb', 'Öffnungs-Details', [ __CLASS__, 'render_meta_box' ], self::CPT, 'normal', 'high' );
	}

	public static function render_meta_box( $post ) {
		wp_nonce_field( self::NONCE, self::NONCE );
		$g = fn( $k ) => esc_attr( (string) get_post_meta( $post->ID, $k, true ) );
		$status = get_post_meta( $post->ID, '_fb_status', true ) ?: 'voraussichtlich';
		echo '<style>.wuw-fb td{padding:6px 10px 6px 0;vertical-align:top}.wuw-fb label{font-weight:600}</style>';
		echo '<table class="wuw-fb"><tbody>';
		echo '<tr><td><label>Datum von *</label></td><td><input type="date" name="_fb_von" value="' . $g( '_fb_von' ) . '" required></td>';
		echo '<td><label>Datum bis</label></td><td><input type="date" name="_fb_bis" value="' . $g( '_fb_bis' ) . '"> <span class="description">leer = eintägig</span></td></tr>';
		echo '<tr><td><label>Uhrzeit von</label></td><td><input type="time" name="_fb_zeit_von" value="' . $g( '_fb_zeit_von' ) . '"></td>';
		echo '<td><label>Uhrzeit bis</label></td><td><input type="time" name="_fb_zeit_bis" value="' . $g( '_fb_zeit_bis' ) . '"></td></tr>';
		echo '<tr><td><label>Status</label></td><td colspan="3"><select name="_fb_status">';
		foreach ( self::statuses() as $key => $s ) {
			printf( '<option value="%s"%s>%s</option>', esc_attr( $key ), selected( $status, $key, false ), esc_html( $s['label'] ) );
		}
		echo '</select></td></tr>';
		echo '<tr><td><label>Hinweis</label></td><td colspan="3"><input type="text" class="large-text" name="_fb_hinweis" value="' . $g( '_fb_hinweis' ) . '" placeholder="z. B. nur bei beständiger Wetterlage"></td></tr>';
		echo '</tbody></table>';
		echo '<p class="description">Der Titel wird beim Speichern automatisch aus dem Zeitraum gesetzt. Vergangene Öffnungen werden auf der Website automatisch ausgeblendet.</p>';
	}

	public static function save( $post_id, $post ) {
		if ( ! isset( $_POST[ self::NONCE ] ) || ! wp_verify_nonce( $_POST[ self::NONCE ], self::NONCE ) ) return;
		if ( defined( 'DOING_AUTOSAVE' ) && DOING_AUTOSAVE ) return;
		if ( ! current_user_can( 'edit_post', $post_id ) ) return;

		$von  = isset( $_POST['_fb_von'] ) ? preg_replace( '/[^0-9-]/', '', $_POST['_fb_von'] ) : '';
		$bis  = isset( $_POST['_fb_bis'] ) ? preg_replace( '/[^0-9-]/', '', $_POST['_fb_bis'] ) : '';
		if ( $bis === '' ) $bis = $von;
		update_post_meta( $post_id, '_fb_von', $von );
		update_post_meta( $post_id, '_fb_bis', $bis );
		update_post_meta( $post_id, '_fb_zeit_von', isset( $_POST['_fb_zeit_von'] ) ? preg_replace( '/[^0-9:]/', '', $_POST['_fb_zeit_von'] ) : '' );
		update_post_meta( $post_id, '_fb_zeit_bis', isset( $_POST['_fb_zeit_bis'] ) ? preg_replace( '/[^0-9:]/', '', $_POST['_fb_zeit_bis'] ) : '' );
		$status = isset( $_POST['_fb_status'] ) ? sanitize_key( $_POST['_fb_status'] ) : 'voraussichtlich';
		if ( ! array_key_exists( $status, self::statuses() ) ) $status = 'voraussichtlich';
		update_post_meta( $post_id, '_fb_status', $status );
		update_post_meta( $post_id, '_fb_hinweis', isset( $_POST['_fb_hinweis'] ) ? sanitize_text_field( $_POST['_fb_hinweis'] ) : '' );

		// Titel automatisch aus Zeitraum
		$title = self::format_range( $von, $bis );
		if ( $title ) {
			remove_action( 'save_post_' . self::CPT, [ __CLASS__, 'save' ], 10 );
			wp_update_post( [ 'ID' => $post_id, 'post_title' => $title ] );
			add_action( 'save_post_' . self::CPT, [ __CLASS__, 'save' ], 10, 2 );
		}
	}

	public static function columns( $cols ) {
		$new = [ 'cb' => $cols['cb'] ?? '', 'title' => 'Zeitraum' ];
		$new['fb_zeit']   = 'Uhrzeit';
		$new['fb_status'] = 'Status';
		return $new;
	}

	public static function column( $col, $post_id ) {
		if ( $col === 'fb_zeit' )   echo esc_html( self::format_time( get_post_meta( $post_id, '_fb_zeit_von', true ), get_post_meta( $post_id, '_fb_zeit_bis', true ) ) );
		if ( $col === 'fb_status' ) {
			$s = self::statuses()[ get_post_meta( $post_id, '_fb_status', true ) ] ?? null;
			if ( $s ) printf( '<span style="background:%s;border:1px solid %s;color:%s;padding:2px 8px;border-radius:10px;font-size:12px;">%s %s</span>', esc_attr( $s['bg'] ), esc_attr( $s['border'] ), esc_attr( $s['fg'] ), esc_html( $s['icon'] ), esc_html( $s['label'] ) );
		}
	}

	/* ---------- Formatierung ---------- */

	public static function format_range( $von, $bis ) {
		if ( ! $von ) return '';
		$tv = strtotime( $von );
		$tb = $bis ? strtotime( $bis ) : $tv;
		if ( ! $tv ) return '';
		if ( ! $tb || $tb === $tv ) return wp_date( 'l, d.m.Y', $tv );
		return wp_date( 'D d.m.', $tv ) . ' – ' . wp_date( 'D d.m.Y', $tb );
	}

	public static function format_time( $von, $bis ) {
		$f = function ( $t ) { $t = trim( (string) $t ); if ( $t === '' ) return ''; return preg_replace( '/:00$/', '', $t ); };
		$v = $f( $von ); $b = $f( $bis );
		if ( $v && $b ) return $v . '–' . $b . ' Uhr';
		if ( $v ) return 'ab ' . $v . ' Uhr';
		return '';
	}

	/* ---------- Daten von der Hauptseite lesen ---------- */

	public static function get_openings() {
		$read = function () {
			$today = current_time( 'Y-m-d' );
			$q = new WP_Query( [
				'post_type'      => self::CPT,
				'post_status'    => 'publish',
				'posts_per_page' => 20,
				'meta_key'       => '_fb_von',
				'orderby'        => 'meta_value',
				'order'          => 'ASC',
				'no_found_rows'  => true,
				'meta_query'     => [ [ 'key' => '_fb_bis', 'value' => $today, 'compare' => '>=', 'type' => 'CHAR' ] ],
			] );
			$out = [];
			foreach ( $q->posts as $p ) {
				$out[] = [
					'id'     => $p->ID,
					'von'    => get_post_meta( $p->ID, '_fb_von', true ),
					'bis'    => get_post_meta( $p->ID, '_fb_bis', true ),
					'zv'     => get_post_meta( $p->ID, '_fb_zeit_von', true ),
					'zb'     => get_post_meta( $p->ID, '_fb_zeit_bis', true ),
					'status' => get_post_meta( $p->ID, '_fb_status', true ) ?: 'voraussichtlich',
					'hinweis'=> get_post_meta( $p->ID, '_fb_hinweis', true ),
				];
			}
			return $out;
		};
		// Immer von der Hauptseite lesen (Kind-Seiten zeigen dieselben Termine)
		if ( is_multisite() && ! is_main_site() ) {
			switch_to_blog( get_main_site_id() );
			$r = $read();
			restore_current_blog();
			return $r;
		}
		return $read();
	}

	/* ---------- Ausgabe ---------- */

	public static function render_box() {
		$items = self::get_openings();
		$today = current_time( 'Y-m-d' );
		$css_box = 'margin:0 0 24px;border-radius:10px;padding:16px 20px;font-size:16px;line-height:1.5;';

		if ( empty( $items ) ) {
			return '<div style="' . $css_box . 'background:#f1f1f1;border-left:5px solid #b0b0b0;color:#444;">'
				. '<strong>Freibad Borstendorf</strong><br>Aktuell sind keine Öffnungstermine bekannt.</div>';
		}

		// Aktiver (heute laufender) Termin, sonst der nächste
		$active = null;
		foreach ( $items as $it ) {
			$bis = $it['bis'] ?: $it['von'];
			if ( $it['von'] <= $today && $today <= $bis ) { $active = $it; break; }
		}
		$primary = $active ?: $items[0];
		$s = self::statuses()[ $primary['status'] ] ?? self::statuses()['voraussichtlich'];

		$time = self::format_time( $primary['zv'], $primary['zb'] );
		$range = self::format_range( $primary['von'], $primary['bis'] );
		$lead  = $active ? 'Aktuell:' : 'Nächste Öffnung:';

		$h  = '<div style="' . $css_box . 'background:' . $s['bg'] . ';border-left:5px solid ' . $s['border'] . ';color:' . $s['fg'] . ';">';
		$h .= '<div style="font-weight:700;font-size:18px;margin-bottom:2px;">' . $s['icon'] . ' Freibad Borstendorf – ' . esc_html( $s['label'] ) . '</div>';
		$h .= '<div><strong>' . esc_html( $lead ) . '</strong> ' . esc_html( $range );
		if ( $time ) $h .= ', ' . esc_html( $time );
		$h .= '</div>';
		if ( ! empty( $primary['hinweis'] ) ) $h .= '<div style="margin-top:4px;font-size:14px;">Hinweis: ' . esc_html( $primary['hinweis'] ) . '</div>';

		// Weitere kommende Termine (ohne den primären)
		$more = array_values( array_filter( $items, fn( $it ) => $it !== $primary ) );
		if ( $more ) {
			$h .= '<div style="margin-top:10px;font-size:14px;"><strong>Weitere Termine:</strong><ul style="margin:4px 0 0;padding-left:18px;">';
			foreach ( array_slice( $more, 0, 5 ) as $it ) {
				$t = self::format_time( $it['zv'], $it['zb'] );
				$sl = self::statuses()[ $it['status'] ]['label'] ?? '';
				$h .= '<li>' . esc_html( self::format_range( $it['von'], $it['bis'] ) ) . ( $t ? ', ' . esc_html( $t ) : '' ) . ' <em>(' . esc_html( $sl ) . ')</em></li>';
			}
			$h .= '</ul></div>';
		}
		$h .= '</div>';
		return $h;
	}

	public static function shortcode() {
		return self::render_box();
	}

	public static function inject_profile( $content ) {
		if ( is_admin() || ! in_the_loop() || ! is_main_query() ) return $content;
		if ( ! is_singular( 'tourismus' ) ) return $content;
		if ( get_post_field( 'post_name', get_queried_object_id() ) !== self::PROFILE ) return $content;
		return self::render_box() . $content;
	}
}
WuW_Freibad_Oeffnung::init();
