<?php
/**
 * Plugin Name: Verz Health Check — monitoring access
 * Description: Lets Verz's own site-health monitor submit this site's real contact forms, so a broken form is caught before a customer finds it. Recognises the monitor by a shared secret, exempts ONLY the CAPTCHA for it, and reports whether the site actually tried to send the mail.
 * Version:     2.0.0
 * Author:      Verz Design
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS IS, AND WHAT IT IS NOT
 *
 * It is NOT a CAPTCHA bypass, a solver, or anything that helps a third party
 * get past this site's protection. It is the site OWNER granting one
 * pre-authorised caller — Verz's monitoring, holding a secret only Verz has —
 * an exemption from the human-check, so the rest of the form can be exercised
 * for real on a schedule.
 *
 * A CAPTCHA exists to stop automated submissions, so no monitor can ever pass
 * a real one. That leaves two options: never test the form and find out it is
 * broken when a client complains, or let the monitor through a door only it
 * has the key to. This is the second.
 *
 * ---------------------------------------------------------------------------
 * WHY v2 IS ONE HOOK INSTEAD OF ONE HOOK PER PLUGIN
 *
 * v1 hooked Contact Form 7 and WPForms individually, which meant Gravity
 * Forms, Elementor, Ninja Forms and anything written next were not covered —
 * and neither Gravity nor Elementor publishes a CAPTCHA-skip filter to hook
 * even if we wanted to.
 *
 * Every CAPTCHA integration, in every plugin, has to do the same one thing to
 * work at all: POST the token to its vendor's `siteverify` endpoint and read
 * `success` back. The widget alone protects nothing — that is the vendors'
 * own guidance, not an assumption. WordPress routes every outbound request
 * through `pre_http_request`, a core filter whose documented purpose is to
 * short-circuit exactly this.
 *
 * So this intercepts the verification call itself, one layer BELOW every form
 * plugin, and answers it the way the vendor would have for a valid token —
 * but only for a request already proven to be Verz's monitor. One hook,
 * every plugin, including ones that do not exist yet.
 *
 * The per-plugin filters for CF7 and WPForms are kept underneath as a second
 * layer, because they are verified and cost nothing.
 *
 * ---------------------------------------------------------------------------
 * INSTALL
 *
 * 1. Put this file in wp-content/mu-plugins/ (create the folder if needed).
 *    It loads automatically and cannot be deactivated from the Plugins screen.
 *
 * 2. Add the shared secret to wp-config.php, above the "stop editing" line:
 *
 *        define( 'VERZ_HEALTH_SECRET', 'the-long-random-string-verz-gave-you' );
 *
 * 3. Optional second lock, once the monitor has a fixed IP:
 *
 *        define( 'VERZ_HEALTH_ALLOWED_IPS', '203.0.113.10, 203.0.113.11' );
 *
 * ---------------------------------------------------------------------------
 * FAILS CLOSED, IN FOUR WAYS
 *
 *   - No VERZ_HEALTH_SECRET defined  -> no exemption, ever. Installing this
 *     file alone changes nothing.
 *   - Wrong or missing header        -> no exemption.
 *   - IP allowlist set and unmatched -> no exemption.
 *   - Rate limit exceeded            -> no exemption, even with a valid secret.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const VERZ_HEALTH_HEADER       = 'HTTP_X_VERZ_HEALTH_CHECK';
const VERZ_HEALTH_RUN_HEADER   = 'HTTP_X_VERZ_HEALTH_RUN';
const VERZ_HEALTH_MAX_PER_HOUR = 12;
const VERZ_HEALTH_VERSION      = '2.0.0';

/**
 * Is THIS request Verz's monitor?
 *
 * Cached per request: several hooks below each ask, and the answer cannot
 * change mid-request.
 */
function verz_health_is_monitor() {
	static $decided = null;
	if ( null !== $decided ) {
		return $decided;
	}
	$decided = false;

	if ( ! defined( 'VERZ_HEALTH_SECRET' ) || ! VERZ_HEALTH_SECRET ) {
		return $decided;
	}

	// hash_equals is a constant-time compare. A plain === leaks the secret one
	// character at a time to anyone willing to measure the response.
	$sent = isset( $_SERVER[ VERZ_HEALTH_HEADER ] ) ? (string) $_SERVER[ VERZ_HEALTH_HEADER ] : '';
	if ( '' === $sent || ! hash_equals( (string) VERZ_HEALTH_SECRET, $sent ) ) {
		return $decided;
	}

	// An ALLOWlist, deliberately: an unrecognised address gets nothing, rather
	// than everything-except-known-bad.
	if ( defined( 'VERZ_HEALTH_ALLOWED_IPS' ) && VERZ_HEALTH_ALLOWED_IPS ) {
		$allowed = array_filter( array_map( 'trim', explode( ',', VERZ_HEALTH_ALLOWED_IPS ) ) );
		$remote  = isset( $_SERVER['REMOTE_ADDR'] ) ? (string) $_SERVER['REMOTE_ADDR'] : '';
		if ( ! in_array( $remote, $allowed, true ) ) {
			return $decided;
		}
	}

	// What a leaked secret runs into: a dozen messages an hour, not an open
	// relay into the client's inbox.
	$bucket = 'verz_health_rl_' . gmdate( 'YmdH' );
	$used   = (int) get_transient( $bucket );
	if ( $used >= VERZ_HEALTH_MAX_PER_HOUR ) {
		return $decided;
	}
	set_transient( $bucket, $used + 1, 2 * HOUR_IN_SECONDS );

	$decided = true;
	return $decided;
}

/**
 * The single switch every exemption hangs off, exposed as a filter so a site
 * with something unusual can hook its own bypass without editing (and later
 * losing) this file on the next copy.
 */
function verz_health_skip_captcha() {
	return (bool) apply_filters( 'verz_health_skip_captcha', verz_health_is_monitor() );
}

// ---------------------------------------------------------------------------
// THE UNIVERSAL EXEMPTION
//
// Answer the CAPTCHA vendor's verification call the way the vendor would have,
// for monitor requests only. This is what makes every form plugin work rather
// than the two that happen to publish a filter.
// ---------------------------------------------------------------------------
add_filter(
	'pre_http_request',
	function ( $preempt, $args, $url ) {
		if ( ! verz_health_skip_captcha() ) {
			return $preempt;
		}

		$verify_endpoints = array(
			'google.com/recaptcha/api/siteverify',
			'recaptcha.net/recaptcha/api/siteverify',
			'hcaptcha.com/siteverify',
			'challenges.cloudflare.com/turnstile/v0/siteverify',
		);

		$matched = false;
		foreach ( $verify_endpoints as $needle ) {
			if ( false !== stripos( (string) $url, $needle ) ) {
				$matched = true;
				break;
			}
		}
		if ( ! $matched ) {
			return $preempt;
		}

		// One body shape satisfies all three vendors: each keys on `success`,
		// and reCAPTCHA v3 additionally reads `score`, which is returned above
		// every sane threshold.
		$body = wp_json_encode(
			array(
				'success'      => true,
				'score'        => 0.9,
				'action'       => 'verz_health_check',
				'challenge_ts' => gmdate( 'c' ),
				'hostname'     => wp_parse_url( home_url(), PHP_URL_HOST ),
				'error-codes'  => array(),
			)
		);

		return array(
			'headers'  => array( 'content-type' => 'application/json' ),
			'body'     => $body,
			'response' => array( 'code' => 200, 'message' => 'OK' ),
			'cookies'  => array(),
			'filename' => null,
		);
	},
	10,
	3
);

// ---------------------------------------------------------------------------
// Second layer: the two plugins that DO publish a verified filter. Redundant
// with the interception above by design — if a plugin ever verifies a token
// without an HTTP call, these still hold.
// ---------------------------------------------------------------------------
add_filter( 'wpcf7_spam', function ( $spam ) {
	return verz_health_skip_captcha() ? false : $spam;
}, 999 );

add_filter( 'wpforms_process_bypass_captcha', function ( $bypass ) {
	return verz_health_skip_captcha() ? true : $bypass;
}, 999 );

// ---------------------------------------------------------------------------
// DID THE SITE ACTUALLY TRY TO SEND THE MAIL?
//
// The old answer was "the handler returned 200 and the page said thank you",
// which is a guess read off HTML and is wrong whenever a theme prints
// "thank you" unconditionally. Every WordPress form plugin — and almost every
// hand-written PHP form — ultimately calls wp_mail(). Watching that one
// function reports the step that actually matters, for every plugin at once,
// and can name the recipient and subject the site chose.
//
// Recorded against a run token in a transient rather than a response header:
// a full-page POST has usually begun output by the time mail is sent, so a
// header cannot be added reliably. The checker reads the result back after.
// ---------------------------------------------------------------------------
function verz_health_run_token() {
	$t = isset( $_SERVER[ VERZ_HEALTH_RUN_HEADER ] ) ? (string) $_SERVER[ VERZ_HEALTH_RUN_HEADER ] : '';
	$t = preg_replace( '/[^A-Za-z0-9_-]/', '', $t );
	return $t ? substr( $t, 0, 64 ) : '';
}

function verz_health_record( array $patch ) {
	$token = verz_health_run_token();
	if ( ! $token || ! verz_health_is_monitor() ) {
		return;
	}
	$key      = 'verz_health_run_' . $token;
	$existing = get_transient( $key );
	if ( ! is_array( $existing ) ) {
		$existing = array();
	}
	set_transient( $key, array_merge( $existing, $patch ), 15 * MINUTE_IN_SECONDS );
}

add_filter(
	'wp_mail',
	function ( $atts ) {
		if ( verz_health_is_monitor() ) {
			$to = isset( $atts['to'] ) ? $atts['to'] : '';
			verz_health_record(
				array(
					'mail_attempted' => true,
					// Named so a pass can say WHERE the enquiry was sent — the
					// most common silent failure is a form quietly delivering
					// to an address nobody reads any more.
					'to'             => is_array( $to ) ? implode( ', ', $to ) : (string) $to,
					'subject'        => isset( $atts['subject'] ) ? (string) $atts['subject'] : '',
				)
			);
		}
		return $atts;
	},
	9999
);

add_action(
	'wp_mail_succeeded',
	function () {
		verz_health_record( array( 'mail_ok' => true ) );
	}
);

add_action(
	'wp_mail_failed',
	function ( $error ) {
		verz_health_record(
			array(
				'mail_ok'    => false,
				'mail_error' => is_wp_error( $error ) ? $error->get_error_message() : 'unknown error',
			)
		);
	}
);

// ---------------------------------------------------------------------------
// Secret-gated endpoints. A wrong secret gets a 404 — the same answer a URL
// that does not exist gets — so this reveals nothing to an unauthenticated
// caller.
// ---------------------------------------------------------------------------
add_action(
	'rest_api_init',
	function () {
		register_rest_route(
			'verz-health/v1',
			'/status',
			array(
				'methods'             => 'GET',
				'permission_callback' => '__return_true',
				'callback'            => function () {
					if ( ! verz_health_is_monitor() ) {
						return new WP_Error( 'not_found', 'Not found', array( 'status' => 404 ) );
					}
					return array(
						'ok'        => true,
						'plugin'    => VERZ_HEALTH_VERSION,
						// v2 exempts at the verification layer, so coverage is
						// no longer a per-plugin question. Reported so the
						// console can stop warning about Gravity/Elementor.
						'universal' => true,
						'ip_locked' => defined( 'VERZ_HEALTH_ALLOWED_IPS' ) && (bool) VERZ_HEALTH_ALLOWED_IPS,
						'forms'     => array(
							'contact_form_7' => defined( 'WPCF7_VERSION' ),
							'wpforms'        => defined( 'WPFORMS_VERSION' ),
							'gravity_forms'  => class_exists( 'GFForms' ),
							'elementor_pro'  => defined( 'ELEMENTOR_PRO_VERSION' ),
							'ninja_forms'    => class_exists( 'Ninja_Forms' ),
							'fluent_forms'   => defined( 'FLUENTFORM_VERSION' ),
							'formidable'     => class_exists( 'FrmHooksController' ),
						),
					);
				},
			)
		);

		register_rest_route(
			'verz-health/v1',
			'/result',
			array(
				'methods'             => 'GET',
				'permission_callback' => '__return_true',
				'callback'            => function ( $request ) {
					if ( ! verz_health_is_monitor() ) {
						return new WP_Error( 'not_found', 'Not found', array( 'status' => 404 ) );
					}
					$token = preg_replace( '/[^A-Za-z0-9_-]/', '', (string) $request->get_param( 'run' ) );
					if ( ! $token ) {
						return new WP_Error( 'bad_request', 'run is required', array( 'status' => 400 ) );
					}
					$record = get_transient( 'verz_health_run_' . substr( $token, 0, 64 ) );
					return array(
						'ok'     => true,
						// null means "this site never called wp_mail for that
						// submission", which is a REAL finding and must not be
						// confused with a failure to record.
						'result' => is_array( $record ) ? $record : null,
					);
				},
			)
		);
	}
);
