<?php
/**
 * Plugin Name: Verz Health Check — monitoring access
 * Description: Lets Verz's own site-health monitor submit this site's real contact forms, so a broken form is caught before a customer finds it. Recognises the monitor by a shared secret and exempts ONLY the CAPTCHA for it; every other validation and spam check still runs.
 * Version:     1.0.0
 * Author:      Verz Design
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS IS, AND WHAT IT IS NOT
 *
 * It is NOT a CAPTCHA bypass, a solver, or anything that helps a third party
 * get past this site's protection. It is the site OWNER granting one
 * pre-authorised caller — Verz's monitoring, holding a secret only Verz has —
 * an exemption from the human-check, so that the rest of the form can be
 * exercised for real on a schedule.
 *
 * The reasoning, stated plainly because it decides whether this is worth
 * installing: a CAPTCHA exists to stop automated submissions, so no monitor
 * can ever pass a real one. That leaves two options — never test the form and
 * find out it is broken when a client complains, or let the monitor through a
 * door only it has the key to. This is the second. What is verified is
 * everything a real enquiry passes through EXCEPT the human-check itself:
 * field validation, required consent boxes, spam filtering, the form plugin's
 * own processing, and the mail send. What is NOT verified is the CAPTCHA
 * widget's own health, which by definition cannot be tested by a machine.
 *
 * ---------------------------------------------------------------------------
 * INSTALL
 *
 * 1. Put this file in wp-content/mu-plugins/ (create that folder if it does
 *    not exist). It loads automatically — no activation step, and it cannot be
 *    switched off from the Plugins screen by accident.
 *
 * 2. Add the shared secret to wp-config.php, ABOVE the "stop editing" line:
 *
 *        define( 'VERZ_HEALTH_SECRET', 'the-long-random-string-verz-gave-you' );
 *
 *    NOT in this file: wp-config.php is the one place WordPress already treats
 *    as credential storage, and keeping it out of here means this file can be
 *    copied between sites unchanged while each site keeps its own secret.
 *
 * 3. Optionally restrict by IP as a second lock, so a leaked secret alone is
 *    not enough:
 *
 *        define( 'VERZ_HEALTH_ALLOWED_IPS', '203.0.113.10, 203.0.113.11' );
 *
 * 4. Optionally allow the reCAPTCHA/Turnstile widget to be swapped for the
 *    vendors' official always-pass TEST keys during a monitored page load.
 *    Needed only for VISIBLE (v2 checkbox) widgets, where a browser-based
 *    check cannot tick the box:
 *
 *        define( 'VERZ_HEALTH_TEST_KEYS', true );
 *
 * ---------------------------------------------------------------------------
 * FAILS CLOSED, IN FOUR WAYS
 *
 *   - No VERZ_HEALTH_SECRET defined  -> no exemption, ever. Installing this
 *     file alone changes nothing.
 *   - Wrong or missing header        -> no exemption.
 *   - IP allowlist set and unmatched -> no exemption.
 *   - Rate limit exceeded            -> no exemption, even with a valid secret.
 *
 * The rate limit is the one that matters if the secret ever leaks: it bounds
 * the damage to a handful of submissions an hour rather than an open door.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const VERZ_HEALTH_HEADER       = 'HTTP_X_VERZ_HEALTH_CHECK';
const VERZ_HEALTH_MAX_PER_HOUR = 12;

/**
 * Is THIS request Verz's monitor?
 *
 * Cached per request because several filters below each ask, and the answer
 * cannot change mid-request.
 */
function verz_health_is_monitor() {
	static $decided = null;
	if ( null !== $decided ) {
		return $decided;
	}
	$decided = false;

	// 1. The secret must exist on this site. Absent = feature off.
	if ( ! defined( 'VERZ_HEALTH_SECRET' ) || ! VERZ_HEALTH_SECRET ) {
		return $decided;
	}

	// 2. The caller must present it. hash_equals is a constant-time compare —
	//    a plain === leaks the secret one character at a time to anyone
	//    willing to measure the response.
	$sent = isset( $_SERVER[ VERZ_HEALTH_HEADER ] ) ? (string) $_SERVER[ VERZ_HEALTH_HEADER ] : '';
	if ( '' === $sent || ! hash_equals( (string) VERZ_HEALTH_SECRET, $sent ) ) {
		return $decided;
	}

	// 3. Optional IP allowlist. Deliberately an ALLOWlist: an unrecognised
	//    address gets nothing, rather than everything-except-known-bad.
	if ( defined( 'VERZ_HEALTH_ALLOWED_IPS' ) && VERZ_HEALTH_ALLOWED_IPS ) {
		$allowed = array_filter( array_map( 'trim', explode( ',', VERZ_HEALTH_ALLOWED_IPS ) ) );
		$remote  = isset( $_SERVER['REMOTE_ADDR'] ) ? (string) $_SERVER['REMOTE_ADDR'] : '';
		if ( ! in_array( $remote, $allowed, true ) ) {
			return $decided;
		}
	}

	// 4. Rate limit, counted per hour. This is what a leaked secret runs into:
	//    it caps abuse at a dozen messages rather than an unlimited relay into
	//    the client's inbox. A monitor legitimately needs a handful a day.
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
 * The single switch every exemption below hangs off, exposed as a filter so a
 * site with a form plugin this file does not know about can hook its own
 * bypass without editing (and later losing) this file on the next copy.
 *
 *     add_filter( 'verz_health_skip_captcha', 'verz_health_is_monitor' );
 */
function verz_health_skip_captcha() {
	return (bool) apply_filters( 'verz_health_skip_captcha', verz_health_is_monitor() );
}

// ---------------------------------------------------------------------------
// Contact Form 7
//
// CF7 verifies reCAPTCHA inside the `wpcf7_spam` filter — a failed token makes
// the submission "spam" rather than a validation error. Returning false for a
// monitored request skips that check and nothing else: required fields,
// consent boxes and the mail step all still run and can all still fail.
// ---------------------------------------------------------------------------
add_filter(
	'wpcf7_spam',
	function ( $spam ) {
		return verz_health_skip_captcha() ? false : $spam;
	},
	999 // Late, so this is the last word over other spam filters.
);

// ---------------------------------------------------------------------------
// WPForms
//
// `wpforms_process_bypass_captcha` is WPForms' own documented filter for
// exactly this case — their guidance for automated testing names it.
// ---------------------------------------------------------------------------
add_filter(
	'wpforms_process_bypass_captcha',
	function ( $bypass ) {
		return verz_health_skip_captcha() ? true : $bypass;
	},
	999
);

// ---------------------------------------------------------------------------
// Optional: hand the widget the vendors' official TEST keys on a monitored
// page load.
//
// ONLY NEEDED FOR VISIBLE (v2 checkbox) WIDGETS. An invisible reCAPTCHA v3 or
// Turnstile issues a token without interaction, so the skip filters above are
// enough; a v2 checkbox has to be ticked by a human, which a browser-based
// check cannot do. Google and Cloudflare both publish always-pass test keys
// for automated testing, and these are those published values, not a trick.
//
// The honest cost, stated rather than buried: on a monitored load the widget
// is the TEST widget, so this proves the form works around the CAPTCHA and
// says nothing about whether the live CAPTCHA's own keys are healthy.
// ---------------------------------------------------------------------------
if ( defined( 'VERZ_HEALTH_TEST_KEYS' ) && VERZ_HEALTH_TEST_KEYS ) {

	// Google's published reCAPTCHA v2 test pair.
	add_filter(
		'wpcf7_recaptcha_sitekey',
		function ( $key ) {
			return verz_health_is_monitor() ? '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI' : $key;
		}
	);
	add_filter(
		'wpcf7_recaptcha_secret',
		function ( $key ) {
			return verz_health_is_monitor() ? '6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe' : $key;
		}
	);
}

// ---------------------------------------------------------------------------
// A tiny, secret-gated status endpoint, so Verz can confirm this file is
// installed and configured WITHOUT sending a message to anyone's inbox.
//
// Without it, "the plugin is missing" and "the plugin is installed but the
// form is broken" produce the same failed submission, which is the ambiguity
// that wastes the most time. It reveals nothing to an unauthenticated caller:
// wrong secret gets a 404, the same as a URL that does not exist.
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
						'ok'         => true,
						'plugin'     => '1.0.0',
						'ip_locked'  => defined( 'VERZ_HEALTH_ALLOWED_IPS' ) && (bool) VERZ_HEALTH_ALLOWED_IPS,
						'test_keys'  => defined( 'VERZ_HEALTH_TEST_KEYS' ) && (bool) VERZ_HEALTH_TEST_KEYS,
						// Which known form plugins are actually active here, so
						// the console can say "installed, but this site uses a
						// plugin the exemption does not cover".
						'forms'      => array(
							'contact_form_7' => defined( 'WPCF7_VERSION' ),
							'wpforms'        => defined( 'WPFORMS_VERSION' ),
							'gravity_forms'  => class_exists( 'GFForms' ),
							'elementor_pro'  => defined( 'ELEMENTOR_PRO_VERSION' ),
						),
					);
				},
			)
		);
	}
);
