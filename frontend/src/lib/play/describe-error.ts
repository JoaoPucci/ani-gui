/**
 * `describeError`: the user-facing sentence for any failure, chosen
 * from the AniError envelope and never from its `detail`, which the
 * backend documents as free text for logs.
 *
 * Three lookups, in order:
 *
 *   1. A field that says more than any one sentence per key could: an
 *      upstream's 404/410 (not found), 429 (busy) or 5xx (the service
 *      is down), and a rate limit's advertised wait.
 *   2. The envelope's `key` — the backend's stable name for exactly
 *      what failed (`error.metadata.source`). Each key has one message
 *      per locale in `messages/<locale>/backend.json`, and the message
 *      may interpolate the envelope's structured fields (an HTTP
 *      status, the binary a spawn failed on, the host a lookup failed
 *      for). `tests/arch/error_keys.sh`
 *      holds those catalogues to the backend's published key list.
 *   3. The envelope's `kind` — the variant's coarser grouping, for an
 *      envelope with no key, a key this build has no message for, or
 *      a keyed message whose field the envelope does not carry.
 *
 * Kinds not listed either, and thrown values that are not an envelope,
 * get the generic sentence. Re-exported from ./error-copy beside the
 * surface-specific mappers.
 */

import { m } from '$lib/paraglide/messages';

type Envelope = Record<string, unknown>;

/** The message for a key, or null when the envelope lacks a field
 *  the message needs — the kind's sentence is better than "undefined"
 *  or an empty name in the middle of one. */
type KeyedMessage = (e: Envelope) => string | null;

const withStatus =
	(message: (i: { status: number }) => string): KeyedMessage =>
	(e) =>
		typeof e.status === 'number' ? message({ status: e.status }) : null;

/** A message that names something — the binary a spawn failed on,
 *  the host a lookup failed for — from the envelope's field of that
 *  name, which must be a non-empty string. */
const withName =
	<F extends string>(field: F, message: (i: Record<F, string>) => string): KeyedMessage =>
	(e) => {
		const value = e[field];
		return typeof value === 'string' && value.length > 0
			? message({ [field]: value } as Record<F, string>)
			: null;
	};

/** One entry per backend error key. `describe-error.test.ts` holds
 *  this table to `backend/error-keys.json`, so a key the backend adds
 *  fails there until it has an entry here and a message per locale. */
const MESSAGE_BY_KEY: Readonly<Record<string, KeyedMessage>> = {
	'error.account.refresh_rejected': m.backend_error_account_refresh_rejected,
	'error.account.tracker_rejected': withStatus(m.backend_error_account_tracker_rejected),
	'error.account.unsupported_pkce': m.backend_error_account_unsupported_pkce,
	'error.cache.generic': m.backend_error_cache_generic,
	'error.config.parse': m.backend_error_config_parse,
	'error.download.ffmpeg_missing': m.backend_error_download_ffmpeg_missing,
	'error.download.tool_failed': m.backend_error_download_tool_failed,
	'error.download.tool_lost': m.backend_error_download_tool_lost,
	'error.download.tool_spawn_failed': m.backend_error_download_tool_spawn_failed,
	'error.download.transfer_timeout': m.backend_error_download_transfer_timeout,
	'error.io.generic': m.backend_error_io_generic,
	'error.metadata.source': m.backend_error_metadata_source,
	'error.network.dns_failed': withName('host', m.backend_error_network_dns_failed),
	'error.network.rate_limited': m.backend_error_network_rate_limited,
	'error.network.unreachable': m.backend_error_network_unreachable,
	'error.network.upstream': withStatus(m.backend_error_network_upstream),
	'error.play.episode_unavailable': m.backend_error_play_episode_unavailable,
	'error.play.no_dub': m.backend_error_play_no_dub,
	'error.play.not_playable_now': m.backend_error_play_not_playable_now,
	'error.play.stream_server_failed': m.backend_error_play_stream_server_failed,
	'error.player.spawn_failed': withName('binary', m.backend_error_player_spawn_failed),
	'error.request.invalid_body': m.backend_error_request_invalid_body,
	'error.request.invalid_kitsu_id': m.backend_error_request_invalid_kitsu_id,
	'error.request.invalid_search_offset': m.backend_error_request_invalid_search_offset,
	'error.scraper.parse_failed': m.backend_error_scraper_parse_failed,
	'error.scraper.timeout': m.backend_error_scraper_timeout,
	'error.search.no_results': m.backend_error_search_no_results,
	'error.settings.sources_all_off': m.backend_error_settings_sources_all_off,
	'error.stream.invalid_token': m.backend_error_stream_invalid_token,
	'error.syncplay.spawn_failed': withName('binary', m.backend_error_syncplay_spawn_failed)
};

const REASON_BY_KIND: Readonly<Record<string, () => string>> = {
	network: m.errors_reason_network,
	dns_failed: m.errors_reason_network,
	gate_refused: m.errors_reason_network,
	upstream: m.errors_reason_answered_error,
	tracker_rejected: m.errors_reason_answered_error,
	http: m.errors_reason_answered_error,
	no_results: m.errors_reason_not_found,
	timeout: m.errors_reason_timeout,
	rate_limited: m.errors_reason_busy,
	parse_failed: m.errors_reason_bad_response,
	metadata: m.errors_reason_bad_response,
	cache: m.errors_reason_local,
	io: m.errors_reason_local,
	config: m.errors_reason_local
};

/** The AniError envelope, or null for anything that is not an object. */
function envelopeOf(e: unknown): Envelope | null {
	return typeof e === 'object' && e !== null ? (e as Envelope) : null;
}

/** The reading of a field that says more than the key: an upstream
 *  status of 404/410, 429 or 5xx, a rate limit's wait. Null for every
 *  other envelope, including an upstream status none of those claim. */
function fromFields(env: Envelope): string | null {
	if (env.kind === 'rate_limited') {
		const secs = env.retry_after_secs;
		return typeof secs === 'number' ? m.errors_reason_busy_wait({ seconds: secs }) : null;
	}
	if (env.kind !== 'upstream' || typeof env.status !== 'number') return null;
	const status = env.status;
	if (status === 404 || status === 410) return m.errors_reason_not_found();
	if (status === 429) return m.errors_reason_busy();
	if (status >= 500) return m.errors_reason_service_down();
	return null;
}

/** The key's message, or null when the envelope has no key this build
 *  has a message for — or has one and lacks a field it needs. */
function byKey(env: Envelope): string | null {
	const key = env.key;
	if (typeof key !== 'string' || !Object.hasOwn(MESSAGE_BY_KEY, key)) return null;
	return MESSAGE_BY_KEY[key](env);
}

/** The kind's sentence, or null for a kind without one. */
function byKind(env: Envelope): string | null {
	const kind = env.kind;
	if (typeof kind !== 'string' || !Object.hasOwn(REASON_BY_KIND, kind)) return null;
	return REASON_BY_KIND[kind]();
}

/** User-facing copy for any failure: a field's more specific reading,
 *  else the key's localized message, else the kind's sentence, else
 *  the generic one — never the detail. */
/** What `describeError` may be told of the show a failure is about. */
export interface DescribeErrorContext {
	/** The show is one video (`$lib/detail/play-label` `isSingleVideo`):
	 *  a key whose sentence names the episode reads its sentence for a
	 *  show of one video. */
	single?: boolean;
}

/** A key's sentence for a show of one video, where its own names the
 *  episode. Read before the key's own, so a film is never told of an
 *  episode. */
const SINGLE_BY_KEY: Readonly<Record<string, () => string>> = {
	'error.play.no_dub': m.play_play_failure_no_dub_single,
	'error.play.not_playable_now': m.play_play_failure_not_playable_now_single,
	'error.play.stream_server_failed': m.play_play_failure_stream_server_failed_single,
	'error.stream.invalid_token': m.play_play_failure_invalid_token_single
};

export function describeError(e: unknown, ctx: DescribeErrorContext = {}): string {
	const env = envelopeOf(e);
	if (env === null) return m.errors_reason_generic();
	return (
		fromFields(env) ??
		(ctx.single === true ? bySingleKey(env) : null) ??
		byKey(env) ??
		byKind(env) ??
		m.errors_reason_generic()
	);
}

/** The key's sentence for a show of one video, or null when its own
 *  names no episode. */
function bySingleKey(env: Envelope): string | null {
	const key = env.key;
	if (typeof key !== 'string' || !Object.hasOwn(SINGLE_BY_KEY, key)) return null;
	return SINGLE_BY_KEY[key]();
}
