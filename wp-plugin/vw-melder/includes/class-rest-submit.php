<?php
if ( ! defined( 'ABSPATH' ) ) { exit; }

/**
 * Öffentlicher Submission-Endpoint für das Astro-Frontend.
 * Legt Bürger-Meldungen als `pending` (Moderation) an — sie erscheinen
 * erst nach Freigabe im Admin auf der Karte.
 */
final class VW_Melder_REST_Submit {

    public const NS = 'vw-melder/v1';

    public static function init(): void {
        add_action( 'rest_api_init', [ __CLASS__, 'register' ] );
        add_action( 'before_delete_post', [ __CLASS__, 'fotos_loeschen' ] );
    }

    /** Endgültig gelöschte Meldung (auch Papierkorb nach 30 Tagen): ihre Fotos sind sonst weiter öffentlich abrufbar. */
    public static function fotos_loeschen( $post_id ): void {
        if ( get_post_type( $post_id ) !== 'vw_meldung' ) { return; }
        foreach ( get_children( [ 'post_parent' => $post_id, 'post_type' => 'attachment', 'fields' => 'ids' ] ) as $att_id ) {
            wp_delete_attachment( (int) $att_id, true );
        }
    }

    public static function register(): void {
        register_rest_route( self::NS, '/submit', [
            'methods'             => 'POST',
            'permission_callback' => '__return_true',
            'callback'            => [ __CLASS__, 'handle' ],
        ] );
    }

    public const RATE_LIMIT  = 5;
    public const RATE_WINDOW = HOUR_IN_SECONDS;

    /**
     * Zählt den Versuch atomar in der Datenbank und gibt den neuen Stand zurück.
     * Ein Transient wird erst gelesen und dann geschrieben: 20 parallele Anfragen
     * lasen alle 0 und kamen durch. Ein Schlüssel je Stunde, alte werden mitgelöscht.
     */
    // shortcut: ein Zähler je voller Stunde, an der Grenze sind kurz 10 statt 5 möglich; reicht gegen Fluten.
    private static function zaehle( string $key ): int {
        global $wpdb;
        $stunde = (int) floor( time() / self::RATE_WINDOW );
        $name   = $key . '_' . $stunde;
        self::$zaehler = $name;
        $wpdb->query( $wpdb->prepare(
            "INSERT INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, '1', 'no')
             ON DUPLICATE KEY UPDATE option_value = option_value + 1",
            $name
        ) );
        $wpdb->query( $wpdb->prepare(
            "DELETE FROM {$wpdb->options} WHERE option_name LIKE %s AND option_name NOT LIKE %s",
            $wpdb->esc_like( 'vw_melder_rl_' ) . '%',
            '%' . $wpdb->esc_like( '_' . $stunde )
        ) );
        return (int) $wpdb->get_var( $wpdb->prepare( "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $name ) );
    }

    private static string $zaehler = '';

    /** @return WP_REST_Response|WP_Error */
    public static function handle( WP_REST_Request $req ) {
        self::$zaehler = '';
        $antwort = self::verarbeite( $req );
        $status  = is_wp_error( $antwort ) ? (int) ( $antwort->get_error_data()['status'] ?? 400 ) : $antwort->get_status();
        // Abgelehnte Versuche (Foto zu groß, Titel fehlt …) geben ihren Platz zurück, sonst sperrt man Bürger aus.
        if ( $status >= 400 && $status !== 429 && self::$zaehler !== '' ) {
            global $wpdb;
            $wpdb->query( $wpdb->prepare(
                "UPDATE {$wpdb->options} SET option_value = GREATEST( CAST( option_value AS SIGNED ) - 1, 0 ) WHERE option_name = %s",
                self::$zaehler
            ) );
        }
        return $antwort;
    }

    /** @return WP_REST_Response|WP_Error */
    private static function verarbeite( WP_REST_Request $req ) {
        // Honeypot: echte Nutzer lassen das Feld leer.
        if ( (string) $req->get_param( 'website' ) !== '' ) {
            // Bot: vorgeben, dass alles ok ist, aber nichts anlegen.
            return new WP_REST_Response( [ 'ok' => true ], 200 );
        }

        $ip      = VW_Melder_Helpers::client_ip();
        $ip_hash = VW_Melder_Helpers::hash_ip( $ip );
        // IPv6: ein Anschluss hat ein ganzes /64-Netz, also je Netz zählen statt je Adresse.
        $bin     = (string) @inet_pton( $ip );
        $rate_k  = 'vw_melder_rl_' . ( strlen( $bin ) === 16 ? VW_Melder_Helpers::hash_ip( bin2hex( substr( $bin, 0, 8 ) ) ) : $ip_hash );
        if ( self::zaehle( $rate_k ) > self::RATE_LIMIT ) {
            return new WP_Error( 'vw_melder_rate_limit', 'Zu viele Meldungen. Bitte versuchen Sie es später erneut.', [ 'status' => 429 ] );
        }

        $title    = sanitize_text_field( (string) $req->get_param( 'title' ) );
        $anliegen = sanitize_key( (string) $req->get_param( 'anliegen' ) );
        $desc     = sanitize_textarea_field( (string) $req->get_param( 'description' ) );
        $r_name   = sanitize_text_field( (string) $req->get_param( 'reporter_name' ) );
        $r_email  = sanitize_email( (string) $req->get_param( 'reporter_email' ) );
        $notify   = (string) $req->get_param( 'notify' ) !== '' ? 1 : 0;
        $address  = sanitize_text_field( (string) $req->get_param( 'address' ) );
        $lat      = str_replace( ',', '.', (string) $req->get_param( 'lat' ) );
        $lng      = str_replace( ',', '.', (string) $req->get_param( 'lng' ) );

        // Pflichtfelder
        if ( $title === '' ) {
            return new WP_REST_Response( [ 'ok' => false, 'message' => 'Titel fehlt.' ], 400 );
        }
        if ( ! array_key_exists( $anliegen, VW_Melder_Helpers::ANLIEGEN_DEFAULTS ) ) {
            return new WP_REST_Response( [ 'ok' => false, 'message' => 'Unbekannte Kategorie.' ], 400 );
        }
        if ( ! is_numeric( $lat ) || ! is_numeric( $lng ) ) {
            return new WP_REST_Response( [ 'ok' => false, 'message' => 'Standort fehlt.' ], 400 );
        }
        // Grob das Verbandsgebiet; schließt auch INF und 0/0 aus.
        if ( (float) $lat < 50.0 || (float) $lat > 51.5 || (float) $lng < 12.0 || (float) $lng > 14.5 ) {
            return new WP_REST_Response( [ 'ok' => false, 'message' => 'Der Standort liegt außerhalb des Verbandsgebiets.' ], 400 );
        }

        $has_photo = ! empty( $_FILES['photo'] ) && ! empty( $_FILES['photo']['name'] );
        if ( $has_photo && ( (int) $_FILES['photo']['error'] !== UPLOAD_ERR_OK || (int) $_FILES['photo']['size'] > 8 * MB_IN_BYTES ) ) {
            return new WP_Error( 'vw_melder_photo', 'Das Foto ist zu groß (höchstens 8 MB) oder kam nicht vollständig an. Bitte ein kleineres Bild wählen oder ohne Foto senden.', [ 'status' => 400 ] );
        }

        $post_id = wp_insert_post( [
            'post_type'    => 'vw_meldung',
            'post_status'  => 'pending', // Moderation
            'post_title'   => $title,
            'post_content' => $desc,
        ], true );

        if ( is_wp_error( $post_id ) ) {
            return new WP_REST_Response( [ 'ok' => false, 'message' => 'Speichern fehlgeschlagen.' ], 500 );
        }

        update_post_meta( $post_id, '_vw_meldung_lat', (string) (float) $lat );
        update_post_meta( $post_id, '_vw_meldung_lng', (string) (float) $lng );
        update_post_meta( $post_id, '_vw_meldung_address', $address );
        update_post_meta( $post_id, '_vw_meldung_reporter_name', $r_name );
        update_post_meta( $post_id, '_vw_meldung_reporter_email', $r_email );
        update_post_meta( $post_id, '_vw_meldung_notify', $notify );
        update_post_meta( $post_id, '_vw_meldung_source', 'frontend_form' );
        update_post_meta( $post_id, '_vw_meldung_submission_ip', $ip_hash );

        wp_set_post_terms( $post_id, [ $anliegen ], 'vw_anliegen', false );
        wp_set_post_terms( $post_id, [ 'neu' ], 'vw_meldung_status', false );

        // Foto
        if ( $has_photo ) {
            require_once ABSPATH . 'wp-admin/includes/file.php';
            require_once ABSPATH . 'wp-admin/includes/media.php';
            require_once ABSPATH . 'wp-admin/includes/image.php';
            $att_id = media_handle_upload( 'photo', $post_id, [], [
                'test_form' => false,
                'mimes'     => [
                    'jpg|jpeg|jpe' => 'image/jpeg',
                    'png'          => 'image/png',
                    'webp'         => 'image/webp',
                ],
            ] );
            if ( is_wp_error( $att_id ) ) {
                // Ohne Foto keine halbe Meldung zurücklassen; der Bürger bekommt den Fehler zu sehen.
                wp_delete_post( $post_id, true );
                return new WP_Error( 'vw_melder_photo', 'Das Foto konnte nicht gespeichert werden. Bitte nutzen Sie ein JPG-, PNG- oder WebP-Bild oder senden Sie die Meldung ohne Foto.', [ 'status' => 400 ] );
            }
            set_post_thumbnail( $post_id, (int) $att_id );
            self::strip_metadata( (int) $att_id );
        }

        self::notify_admin( $post_id, $title, $r_name, $r_email );

        return new WP_REST_Response( [ 'ok' => true, 'id' => $post_id ], 201 );
    }

    /**
     * GPS, Gerät und Aufnahmezeit entfernen, falls der Browser das Bild nicht verkleinern konnte.
     * Betrifft die Hauptdatei und das unveränderte Original daneben (WordPress behält es bei
     * großen Bildern als Datei ohne „-scaled“); die Zwischengrößen ohne Metadaten erzeugt WordPress selbst.
     * shortcut: das Original verliert auch die Drehung aus EXIF; angezeigt wird nur die gedrehte Kopie.
     */
    private static function strip_metadata( int $att_id ): void {
        if ( ! class_exists( 'Imagick' ) ) {
            return;
        }
        $dateien = array_unique( array_filter( [ get_attached_file( $att_id ), wp_get_original_image_path( $att_id ) ] ) );
        foreach ( $dateien as $datei ) {
            try {
                $im = new Imagick( $datei );
                $im->stripImage();
                $im->writeImage( $datei );
                $im->clear();
            } catch ( Exception $e ) {
                error_log( '[vw-melder] Metadaten nicht entfernt: ' . $e->getMessage() );
            }
        }
    }

    private static function notify_admin( int $post_id, string $title, string $name, string $email ): void {
        $to      = VW_Melder_Settings::notify_recipients();
        $edit    = admin_url( 'post.php?post=' . $post_id . '&action=edit' );
        $subject = '[Mängelmelder] Neue Meldung zur Freigabe: ' . $title;
        $body    = "Eine neue Meldung wurde eingereicht und wartet auf Freigabe.\n\n"
            . "Titel: {$title}\n"
            . 'Melder: ' . ( $name !== '' ? $name : '—' ) . "\n"
            . 'E-Mail: ' . ( $email !== '' ? $email : '—' ) . "\n\n"
            . "Prüfen und freigeben:\n{$edit}\n";
        wp_mail( $to, $subject, $body );
    }
}
