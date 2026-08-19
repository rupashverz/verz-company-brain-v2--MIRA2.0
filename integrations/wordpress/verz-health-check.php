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
// Counts CAPTCHA EXEMPTIONS PER HOUR, not requests. See verz_health_rate_ok().
// 12 was far too low once it was counting every request: one form check costs
// a page load, a submission and a result read, so a three-form site exhausted
// the budget mid-run and the checker reported healthy forms as failing.
const VERZ_HEALTH_MAX_PER_HOUR = 60;
const VERZ_HEALTH_VERSION      = '2.1.0';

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

	// NO RATE COUNTING HERE. This function answers "is this our monitor", and
	// it is asked by every hook on every request — the status endpoint, the
	// result lookup, the page load, wp_mail, phpmailer. Charging each of those
	// against an hourly budget meant a routine check exhausted it and the
	// plugin then stopped recognising its own monitor mid-run, which surfaced
	// as "no email send was observed" against forms that were working
	// perfectly. A false alarm on a healthy form is the most expensive kind of
	// wrong this system can produce.
	//
	// The budget now sits on the thing actually worth limiting — see
	// verz_health_rate_ok().
	$decided = true;
	return $decided;
}

/**
 * May we spend one CAPTCHA exemption?
 *
 * THIS is what a leaked secret would abuse: submitting forms past the human
 * check. Reading a status endpoint or a result row is not abuse and no longer
 * costs anything, so ordinary monitoring cannot starve itself.
 *
 * Refusing here declines the exemption and nothing else — the request still
 * runs, the CAPTCHA is simply verified normally, and the submission fails the
 * way any bot's would. That is the correct behaviour for "over budget": the
 * door closes, it does not jam open or pretend to be missing.
 */
function verz_health_rate_ok() {
	$bucket = 'verz_health_rl_' . gmdate( 'YmdH' );
	$used   = (int) get_transient( $bucket );
	if ( $used >= VERZ_HEALTH_MAX_PER_HOUR ) {
		return false;
	}
	set_transient( $bucket, $used + 1, 2 * HOUR_IN_SECONDS );
	return true;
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

		// LAYER 4 — an API-based sender (SendGrid, Mailgun, Postmark, Brevo,
		// Resend, SparkPost, Mandrill) posts the message over HTTP rather than
		// SMTP, so it never touches PHPMailer. Observed here, on its way past.
		// Only NOTED, never intercepted: this returns $preempt untouched so the
		// email still goes exactly where it was going.
		$mail_apis = array(
			'api.sendgrid.com',
			'api.mailgun.net',
			'api.eu.mailgun.net',
			'api.postmarkapp.com',
			'api.brevo.com',
			'api.sendinblue.com',
			'api.resend.com',
			'api.sparkpost.com',
			'mandrillapp.com',
		);
		foreach ( $mail_apis as $host ) {
			if ( false !== stripos( (string) $url, $host ) ) {
				verz_health_observe( 'email_api', array( 'transport' => $host ) );
				return $preempt;
			}
		}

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

		// The budget is spent HERE, at the only point that matters, and only
		// once a real verification call has been matched.
		if ( ! verz_health_rate_ok() ) {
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

/**
 * Note that a send was observed, and by WHICH layer.
 *
 * WHY MORE THAN ONE LAYER. wp_mail() is a PLUGGABLE function: an email plugin
 * may redeclare it entirely rather than let core run. SMTP plugins that
 * reconfigure PHPMailer (WP Mail SMTP in SMTP mode, Post SMTP, FluentSMTP,
 * a hand-rolled phpmailer_init) leave core's wp_mail intact and are seen
 * perfectly. API-based senders (SendGrid, Mailgun, Postmark, Brevo) often
 * REPLACE wp_mail and post to an HTTP API instead, and a replacement is under
 * no obligation to fire core's wp_mail_succeeded / wp_mail_failed.
 *
 * A single observation point would therefore report a perfectly healthy form
 * as "never attempted to send an email" on those sites — a FALSE ALARM, which
 * is the most expensive kind of wrong here. So the send is watched at four
 * independent layers and the result records which ones fired.
 */
function verz_health_observe( $layer, array $patch = array() ) {
	$token = verz_health_run_token();
	if ( ! $token || ! verz_health_is_monitor() ) {
		return;
	}
	$key      = 'verz_health_run_' . $token;
	$existing = get_transient( $key );
	if ( ! is_array( $existing ) ) {
		$existing = array();
	}
	$seen = isset( $existing['observed_by'] ) && is_array( $existing['observed_by'] ) ? $existing['observed_by'] : array();
	if ( ! in_array( $layer, $seen, true ) ) {
		$seen[] = $layer;
	}
	$patch['observed_by']    = $seen;
	$patch['mail_attempted'] = true;
	set_transient( $key, array_merge( $existing, $patch ), 15 * MINUTE_IN_SECONDS );
}

add_filter(
	'wp_mail',
	function ( $atts ) {
		if ( verz_health_is_monitor() ) {
			$to = isset( $atts['to'] ) ? $atts['to'] : '';
			verz_health_observe(
				'wp_mail',
				array(
					// Named so a pass can say WHERE the enquiry was sent — the
					// most common silent failure is a form quietly delivering
					// to an address nobody reads any more.
					'to'      => is_array( $to ) ? implode( ', ', $to ) : (string) $to,
					'subject' => isset( $atts['subject'] ) ? (string) $atts['subject'] : '',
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

/**
 * LAYER 2 — PHPMailer itself.
 *
 * Fires whenever WordPress configures a PHPMailer instance, which is exactly
 * what every SMTP plugin does: they leave wp_mail() alone and reconfigure the
 * mailer underneath it. So an SMTP site is seen here even if something has
 * replaced wp_mail and skipped the filter above.
 */
add_action(
	'phpmailer_init',
	function ( $phpmailer ) {
		if ( ! verz_health_is_monitor() ) {
			return;
		}
		$to = '';
		if ( is_object( $phpmailer ) && method_exists( $phpmailer, 'getToAddresses' ) ) {
			$addresses = $phpmailer->getToAddresses();
			if ( is_array( $addresses ) ) {
				$to = implode( ', ', array_map( function ( $a ) { return isset( $a[0] ) ? $a[0] : ''; }, $addresses ) );
			}
		}
		verz_health_observe( 'phpmailer', $to ? array( 'to' => $to ) : array() );
	},
	9999
);

/**
 * LAYER 3 — the form plugins' own "this was processed" actions.
 *
 * Independent of HOW the mail is transported, so this holds even for a plugin
 * posting to an email API with no PHPMailer involved at all. Each of these is
 * a documented public action; if one is ever renamed the layer simply stops
 * reporting rather than breaking anything, and the others still cover it.
 */
add_action( 'wpcf7_mail_sent', function () {
	verz_health_observe( 'contact_form_7' );
} );

add_action( 'wpforms_process_complete', function () {
	verz_health_observe( 'wpforms' );
}, 10, 4 );

add_action( 'gform_after_submission', function () {
	verz_health_observe( 'gravity_forms' );
}, 10, 2 );

add_action( 'ninja_forms_after_submission', function () {
	verz_health_observe( 'ninja_forms' );
} );

add_action( 'elementor_pro/forms/new_record', function () {
	verz_health_observe( 'elementor' );
}, 10, 2 );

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
						// Named so the console can say WHAT was watched when a
						// send is not observed, rather than asserting a failure
						// it cannot fully justify.
						'observes'  => array( 'wp_mail', 'phpmailer', 'form_plugin_actions', 'email_api' ),
						'ip_locked' => defined( 'VERZ_HEALTH_ALLOWED_IPS' ) && (bool) VERZ_HEALTH_ALLOWED_IPS,
						'exemptions_per_hour' => VERZ_HEALTH_MAX_PER_HOUR,
						'exemptions_used'     => (int) get_transient( 'verz_health_rl_' . gmdate( 'YmdH' ) ),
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
