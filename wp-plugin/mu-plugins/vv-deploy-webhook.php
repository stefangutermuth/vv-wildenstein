<?php
/**
 * Plugin Name: VV → GitHub Deploy-Webhook
 * Description: Stößt einen Rebuild der statischen Astro-Seiten (Grünhainichen,
 *              Börnichen …) an, sobald auf vv-wildenstein.com ein Beitrag oder
 *              Termin angelegt, geändert oder gelöscht wird.
 * Author:      GUMU
 * Version:     1.3.0
 *
 * 1.3.0 — Neuer Weg: Ist VV_DEPLOY_GH_ACTIONS_TOKEN gesetzt (Fine-grained-Token
 *         NUR mit „Actions: Read and write“), startet das Plugin die Workflows
 *         direkt (workflow_dispatch). Der alte Token braucht „Contents: write“
 *         und dürfte damit Code auf main schieben. Ohne neuen Token bleibt alles
 *         beim Alten.
 *
 * 1.2.1 — Inhaltstyp „projekt“ und seine Kategorien lösen einen Neubau aus
 *         (Projekte sind seit 16.11.2026 keine Seiten mehr).
 *
 * INSTALLATION (auf vv-wildenstein.com):
 *   1. Diese Datei nach  wp-content/mu-plugins/vv-deploy-webhook.php  kopieren.
 *      (Ordner mu-plugins ggf. anlegen — "mu" = must-use, lädt automatisch,
 *       lässt sich nicht versehentlich deaktivieren.)
 *   2. In wp-config.php (oberhalb von "That's all, stop editing") eintragen:
 *
 *        define( 'VV_DEPLOY_GH_TOKEN', 'ghp_xxxxxxxxxxxxxxxxxxxx' );
 *
 *      → Fine-grained GitHub-Token mit Zugriff NUR auf das Repo
 *        stefangutermuth/vv-wildenstein und Berechtigung
 *        "Contents: Read and write"  (das deckt repository_dispatch ab).
 *        Token NICHT in diese Datei schreiben — nur in wp-config.php.
 *
 *   Fertig. Ab jetzt löst jedes Veröffentlichen/Bearbeiten/Löschen einen
 *   Deploy aus (gebündelt, max. 1× pro 90 Sekunden).
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const VV_DEPLOY_REPO       = 'stefangutermuth/vv-wildenstein';
const VV_DEPLOY_EVENT_TYPE = 'vv-content-updated';
/* 15 statt 90 Sekunden (28.09.2026). Die Sperre verwarf jeden Speichervorgang
   im Fenster nach dem ersten. Mit 90 s konnte eine schnelle Korrektur nach dem
   Datenabruf des Baus landen und erst am nächsten Morgen erscheinen. 15 s
   fangen nur das doppelte save_post eines einzelnen Speicherns ab; der Bau
   holt seine Daten frühestens nach Checkout und npm ci, also deutlich später.
   Bündeln übernimmt GitHub: pro Workflow wartet höchstens ein Lauf, ein
   neuer Auftrag ersetzt den wartenden. */
const VV_DEPLOY_THROTTLE   = 15;

/**
 * Post-Typen, die einen Rebuild auslösen. Beiträge (News) + alle Event-artigen
 * Custom-Post-Types. Interne Typen (Revisionen, Menüeinträge, Medien …) lösen
 * bewusst KEINEN Build aus.
 */
function vv_deploy_is_relevant_post_type( $post_type ) {
	$ignore = array( 'revision', 'nav_menu_item', 'custom_css', 'customize_changeset', 'oembed_cache', 'user_request', 'wp_block', 'attachment', 'acf-field', 'acf-field-group' );
	if ( in_array( $post_type, $ignore, true ) ) {
		return false;
	}
	/* Inhaltstypen, die eines der Frontends liest. Diese Liste MUSS mit dem
	   übereinstimmen, was die Astro-Apps abrufen — sonst erscheint eine
	   Änderung erst mit dem nächtlichen Lauf, also bis zu einen Tag später,
	   und niemand bekommt eine Meldung darüber.

	   Am 11.09.2026 fehlten vier: amter, personen, vvw_stelle und vvw_room.
	   Die Liste stammte aus der Zeit, als nur Börnichen bestand; die vier
	   Typen kamen später mit den Verbands- und Grünhainichen-Seiten dazu.
	   Wer ein Amt bearbeitete, sah die Änderung nicht — das Frontend
	   aktualisierte sich erst am nächsten Morgen. */
	$relevant = array(
		'post',                // Neuigkeiten
		'page',
		'amtsblatt_download',  // Amtsblatt-Ausgaben
		'profile',             // Vereine, Leben, Gewerbe
		'tourismus',           // Unterkünfte, Ausflugsziele
		'gemeinderatssitzung',
		'ausschreibungen',
		'verein',
		'amter',               // Ämter: /verwaltung und /amter/<slug>
		'personen',            // Gremien, Verbandsversammlung
		'vvw_stelle',          // Stellenanzeigen (rest_base: stellenanzeigen)
		'vvw_room',            // Raumvermietung
		'projekt',             // Projekte: /projekte und /projekte/<slug> (rest_base: projekte)
		'wpdmpro',             // Downloads (WordPress Download Manager)
		'freibad_oeffnung',    // Freibad-Status im Verband-Kopf (Bauzeit-Stand)
	);
	if ( in_array( $post_type, $relevant, true ) ) {
		return true;
	}
	// Alles, was nach "event" aussieht (vw-events-CPT).
	if ( false !== stripos( $post_type, 'event' ) ) {
		return true;
	}
	/**
	 * Filter: weitere Post-Typen freischalten/sperren.
	 *   add_filter( 'vv_deploy_relevant_post_type', fn($ok,$pt) => $ok || $pt === 'mein_cpt', 10, 2 );
	 */
	return (bool) apply_filters( 'vv_deploy_relevant_post_type', false, $post_type );
}

/**
 * Veröffentlichen, Ändern, Zurückziehen: nur wenn der Inhalt vorher oder
 * nachher öffentlich ist. transition_post_status feuert bei jedem Speichern,
 * auch publish → publish, und deckt damit Bearbeitungen ab.
 */
add_action( 'transition_post_status', function ( $new_status, $old_status, $post ) {
	if ( wp_is_post_autosave( $post ) || wp_is_post_revision( $post ) ) {
		return;
	}
	if ( ! vv_deploy_is_relevant_post_type( $post->post_type ) ) {
		return;
	}
	if ( 'publish' !== $new_status && 'publish' !== $old_status ) {
		return;
	}
	vv_deploy_trigger( "status:{$old_status}>{$new_status}:{$post->post_type}#{$post->ID}" );
}, 10, 3 );

/** Papierkorb, Wiederherstellen, endgültiges Löschen: nur bei zuvor veröffentlichten Inhalten. */
foreach ( array( 'trashed_post', 'untrashed_post', 'before_delete_post' ) as $hook ) {
	add_action( $hook, function ( $post_id, $previous_status = '' ) use ( $hook ) {
		$post = get_post( $post_id );
		if ( ! $post || ! vv_deploy_is_relevant_post_type( $post->post_type ) ) {
			return;
		}
		// untrashed_post reicht den Status vor dem Papierkorb mit, die Trash-Meta ist dann schon weg.
		$war = array(
			$post->post_status,
			is_string( $previous_status ) ? $previous_status : '',
			get_post_meta( $post_id, '_wp_trash_meta_status', true ),
		);
		if ( ! in_array( 'publish', $war, true ) ) {
			return;
		}
		vv_deploy_trigger( "{$hook}#{$post_id}" );
	}, 10, 2 );
}

/**
 * Mediathek: Titel, Bildunterschrift, Alternativtext oder Zuschnitt eines
 * Bildes ändern die Website (Bildnachweis, Alt-Text, Bild selbst), speichern
 * aber keinen Beitrag. Bis 1.1.0 löste das keinen Neubau aus.
 */
add_action( 'edit_attachment', function ( $post_id ) {
	if ( wp_attachment_is_image( $post_id ) ) {
		vv_deploy_trigger( "media:edit#{$post_id}" );
	}
} );
add_filter( 'wp_save_image_editor_file', function ( $override, $filename, $image, $mime_type, $post_id ) {
	vv_deploy_trigger( "media:bearbeitet#{$post_id}" );
	return $override;
}, 10, 5 );

/**
 * Kategorien und Ortsteile: Umbenennen, neue Beschreibung (etwa die Gruppen
 * unter „Einkaufen“), Anlegen und Löschen ändern Überschriften und Listen.
 */
foreach ( array( 'created_term', 'edited_term', 'delete_term' ) as $vv_hook ) {
	add_action( $vv_hook, function ( $term_id, $tt_id, $taxonomy ) use ( $vv_hook ) {
		$relevant = array( 'profilkategorie', 'gemeindeteil', 'tourismus_kat', 'category', 'gremien', 'downloadkategorie', 'vw_event_category', 'vw_standort', 'vvw_stelle_ort', 'vvw_stelle_art', 'projektkategorie', 'wpdmcategory' );
		if ( in_array( $taxonomy, $relevant, true ) ) {
			vv_deploy_trigger( "term:{$vv_hook}:{$taxonomy}#{$term_id}" );
		}
	}, 10, 3 );
}

/**
 * Schickt das repository_dispatch an GitHub — gedrosselt über ein Transient,
 * damit ein Schwung Speichervorgänge nur einen Build erzeugt.
 */
/**
 * Startet Workflows per workflow_dispatch mit dem Actions-Token.
 * Gibt 204 zurück, wenn alle angenommen wurden, sonst den ersten Fehlercode (0 = Netzfehler).
 * Auch vom Mängelmelder-Plugin genutzt.
 */
function vv_deploy_actions_dispatch( array $dateien, bool $blocking = true ): int {
	$ergebnis = 204;
	foreach ( $dateien as $datei ) {
		$r = wp_remote_post(
			'https://api.github.com/repos/' . VV_DEPLOY_REPO . '/actions/workflows/' . $datei . '/dispatches',
			array(
				'timeout'  => 5,
				'blocking' => $blocking,
				'headers'  => array(
					'Accept'        => 'application/vnd.github+json',
					'Authorization' => 'Bearer ' . VV_DEPLOY_GH_ACTIONS_TOKEN,
					'User-Agent'    => 'vv-deploy-webhook',
					'Content-Type'  => 'application/json',
				),
				'body'     => wp_json_encode( array( 'ref' => 'main' ) ),
			)
		);
		if ( ! $blocking ) {
			continue;
		}
		$code = is_wp_error( $r ) ? 0 : (int) wp_remote_retrieve_response_code( $r );
		if ( 204 !== $code && 204 === $ergebnis ) {
			$ergebnis = $code; // trotzdem die übrigen Workflows anstoßen
		}
	}
	return $ergebnis;
}

function vv_deploy_actions_token_da(): bool {
	return defined( 'VV_DEPLOY_GH_ACTIONS_TOKEN' ) && VV_DEPLOY_GH_ACTIONS_TOKEN;
}

function vv_deploy_trigger( $reason ) {
	if ( ! vv_deploy_actions_token_da() && ( ! defined( 'VV_DEPLOY_GH_TOKEN' ) || ! VV_DEPLOY_GH_TOKEN ) ) {
		return; // Token fehlt → still nichts tun (Seite funktioniert normal weiter).
	}
	/* Sammelmodus (seit 1.2.0): Bei einer großen einmaligen Pflegerunde viele
	   Änderungen am Stück machen, ohne dass jede einen Neubau anstößt.
	   Einschalten:  wp option update vv_deploy_pause 1
	   Ausschalten:  wp option delete vv_deploy_pause
	   Danach einmal irgendeinen Eintrag speichern (oder den Workflow von Hand
	   starten), dann baut alles einmal frisch. Vergessenes Ausschalten fängt der
	   Morgenlauf ab, der unabhängig davon jeden Tag baut. */
	if ( get_site_option( 'vv_deploy_pause' ) ) {
		update_site_option( 'vv_deploy_pause_verpasst', (string) $reason );
		return;
	}
	// Netzwerkweite Drossel (Multisite): Änderungen auf verschiedenen Subsites
	// innerhalb des Fensters bündeln sich zu einem Build.
	if ( get_site_transient( 'vv_deploy_pending' ) ) {
		return; // Innerhalb des Drossel-Fensters bereits ausgelöst.
	}
	set_site_transient( 'vv_deploy_pending', 1, VV_DEPLOY_THROTTLE );

	if ( vv_deploy_actions_token_da() ) {
		$code = vv_deploy_actions_dispatch( array( 'deploy-allinkl.yml', 'deploy-verband.yml' ) );
		if ( 204 === $code ) {
			delete_site_transient( 'vv_deploy_fehler' );
			return;
		}
		$grund = 'GitHub-Antwort ' . $code . ' (Actions-Token)';
		error_log( '[vv-deploy] Fehler: ' . $grund );
		set_site_transient( 'vv_deploy_fehler', wp_date( 'd.m.Y H:i' ) . ', ' . $grund, DAY_IN_SECONDS );
		delete_site_transient( 'vv_deploy_pending' );
		return;
	}

	$response = wp_remote_post(
		'https://api.github.com/repos/' . VV_DEPLOY_REPO . '/dispatches',
		array(
			'timeout' => 8,
			'headers' => array(
				'Accept'        => 'application/vnd.github+json',
				'Authorization' => 'Bearer ' . VV_DEPLOY_GH_TOKEN,
				'User-Agent'    => 'vv-deploy-webhook',
				'Content-Type'  => 'application/json',
			),
			'body'    => wp_json_encode(
				array(
					'event_type'     => VV_DEPLOY_EVENT_TYPE,
					'client_payload' => array(
						'reason' => (string) $reason,
						'site'   => home_url(),
					),
				)
			),
		)
	);

	$code = is_wp_error( $response ) ? 0 : (int) wp_remote_retrieve_response_code( $response );
	if ( 204 === $code ) {
		delete_site_transient( 'vv_deploy_fehler' );
		return;
	}
	$grund = is_wp_error( $response ) ? $response->get_error_message() : 'GitHub-Antwort ' . $code;
	error_log( '[vv-deploy] Fehler: ' . $grund . ' ' . ( is_wp_error( $response ) ? '' : wp_remote_retrieve_body( $response ) ) );
	// Sichtbar machen (Statusleiste) und Drossel lösen, damit das nächste Speichern es erneut versucht.
	// Häufigste Ursache: abgelaufener GitHub-Token (VV_DEPLOY_GH_TOKEN in wp-config.php).
	// Ein Tag reicht: bis dahin hat der Morgenlauf ohnehin alles neu gebaut.
	set_site_transient( 'vv_deploy_fehler', wp_date( 'd.m.Y H:i' ) . ', ' . $grund, DAY_IN_SECONDS );
	delete_site_transient( 'vv_deploy_pending' );
}
