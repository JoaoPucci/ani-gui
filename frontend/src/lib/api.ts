/**
 * Typed wrappers around the Rust backend's HTTP API.
 *
 * The Electron renderer talks to the Rust sidecar via `fetch()`
 * against its localhost axum server. Every backend command surfaces
 * here as a Promise-returning function.
 *
 * Field names mirror the Rust types byte-for-byte (snake_case)
 * because `AniError` and the DTOs serialize that way; changing
 * casing here would break round-tripping. The TypeScript style guide
 * accepts snake_case in API DTO interfaces only.
 */

import { notePlayed } from '$lib/history/guess-plays';
import { watchesReplaced } from '$lib/history/watch-supersede';
import { noteGuessSettle } from '$lib/play/guess-session';
import { sourcesAsked } from '$lib/availability/steps-kept';
import { FACTS_HEADER, factsSeen } from '$lib/availability/steps-facts';
import type { RetiredSweepReport } from '$lib/diagnostics/retired-sweep';
import type { CacheReclaimReport } from '$lib/diagnostics/cache-reclaim';
import { clearAllPositions } from '$lib/play/watch-position';
import { laneBase, laneIsOwn, type Lane } from '$lib/backend/lanes';
import { withSecretHeader } from '$lib/backend/secret';
import { getLocale } from '$lib/paraglide/runtime';
import { probeLimiter } from '$lib/availability/probe-limiter';
import { probeScope } from '$lib/availability/probe-scope';
import { checkOffered } from '$lib/availability/offered-check';
import type { PageAvailability, ShowOffer } from '$lib/availability/offer';
import type {
	OtherAudio,
	OtherAudioAsk,
	Steps,
	StepsAnswers,
	StepsAsk,
	StepsAsks
} from '$lib/availability/steps';
import {
	REFILL_HEADER,
	RefillWaiter,
	parseRefills,
	refetchOnRefill,
	shareRefetch,
	type RefillEnded,
	type Served
} from '$lib/refill/refill';

let apiBaseCache: string | null = null;

declare global {
	interface Window {
		aniGui?: {
			apiBase?: string;
			/** The backend's other loopback origins, one per class of
			 *  traffic, by lane name (`$lib/backend/lanes`). Absent in
			 *  browser-only dev, where every lane falls back to
			 *  `apiBase`. */
			lanes?: Partial<Record<string, string>>;
			/** Per-process random secret printed by the Rust backend at
			 *  startup and threaded through Electron's preload. Every
			 *  request to the backend's API carries it, which the backend
			 *  answers no request without (`$lib/backend/secret`). Absent
			 *  in browser-only dev. */
			internalSecret?: string;
			/** Node's `process.platform` value forwarded from the Electron
			 *  main process — 'win32' | 'linux' | 'darwin' | 'freebsd' |
			 *  etc. Used by surfaces whose copy or recovery hints differ
			 *  per OS (e.g. the FfmpegMissing modal). Absent in browser-
			 *  only dev. */
			platform?: string;
			/** The launch's remote flags, decided by the backend before
			 *  the window opened and fixed for the session
			 *  (`$lib/flags`). Absent in browser-only dev. */
			flags?: Readonly<Record<string, boolean>>;
			/** Where those flags came from: `file`, `cache`,
			 *  `defaults` or `test`; null in a window opened without
			 *  them, which the app's boot never opens
			 *  (electron/lib/launch-flags.cjs). */
			flagsOrigin?: string | null;
			/** Tell the main process the app's first page has mounted,
			 *  before it has drawn a frame (`$lib/app-ready`). Absent in
			 *  browser-only dev. */
			appMounted?: () => void;
			/** Tell the main process the app's first page has rendered,
			 *  which the window's reveal waits for (`$lib/app-ready`).
			 *  Absent in browser-only dev. */
			appReady?: () => void;
			/** Open a native folder picker dialog. Returns the chosen
			 *  absolute path or null on cancel. */
			pickDirectory?: (options?: {
				title?: string;
				defaultPath?: string;
			}) => Promise<string | null>;
			/** Open a native file picker dialog. Used by the settings
			 *  page to let the user point at the external player's or
			 *  Syncplay's program when the lookup can't find it.
			 *  Returns the chosen absolute path or null on cancel. `filters` follows the
			 *  Electron OpenDialog shape:
			 *    [{ name: 'Executables', extensions: ['exe'] }] */
			pickFile?: (options?: {
				title?: string;
				defaultPath?: string;
				filters?: Array<{ name: string; extensions: string[] }>;
			}) => Promise<string | null>;
			/** Open the OS file manager at `dirPath`. Returns true on
			 *  success. */
			revealInFolder?: (dirPath: string) => Promise<boolean>;
			/** Push the renderer's current active-download count to
			 *  Electron main so the close handler can decide whether
			 *  to prompt the user before quitting. Fire-and-forget. */
			notifyActiveDownloads?: (count: number) => void;
			/** The Settings writes still to send: told to Electron main,
			 *  which holds the window's close while the renderer flushes
			 *  them ($lib/settings/pending-writes). */
			settings?: {
				pending: (pending: boolean) => void;
				onFlush: (flush: () => Promise<void>) => void;
			};
			/** Open an https URL in the OS browser. Used by the
			 *  /account page's Privacy Policy link. */
			openExternal?: (url: string) => Promise<boolean>;
			/** Account integration surface — present only in Electron
			 *  builds. Shape mirrors electron/preload.js. */
			account?: import('./account/types').AniGuiAccountBridge;
			/** Custom titlebar window controls — present only in the
			 *  frameless Electron shell (absent in browser-only dev, where
			 *  the WindowControls component renders nothing). Shape mirrors
			 *  electron/preload.js. */
			windowControls?: {
				minimize: () => void;
				toggleMaximize: () => void;
				close: () => void;
				isMaximized: () => boolean;
				/** Subscribe to WM-driven maximize/restore; returns an
				 *  unsubscribe fn. */
				onMaximizeChange: (cb: (isMaximized: boolean) => void) => () => void;
			};
		};
	}
}

/**
 * Resolve the base URL of the local backend (e.g.
 * `http://127.0.0.1:42337`). Cached after the first call.
 *
 * Detection order:
 *   1. `window.aniGui.apiBase` — Electron preload script injection.
 *   2. `import.meta.env.VITE_ANI_GUI_API_BASE` — browser-only dev
 *      (run `cargo run --bin ani-gui-backend` and `pnpm dev` with
 *      the env var set to the printed URL). Such a tab has no
 *      launch secret ($lib/backend/secret), so the backend refuses
 *      its API requests.
 *
 * Throws if neither is available — the renderer can't function
 * without a backend address.
 */
async function apiBase(): Promise<string> {
	if (apiBaseCache !== null) return apiBaseCache;
	if (typeof window !== 'undefined' && window.aniGui?.apiBase) {
		apiBaseCache = window.aniGui.apiBase;
		return apiBaseCache;
	}
	const envBase =
		typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ANI_GUI_API_BASE : undefined;
	if (typeof envBase === 'string' && envBase.length > 0) {
		apiBaseCache = envBase;
		return apiBaseCache;
	}
	throw new Error(
		'ani-gui apiBase is not configured — Electron preload should set window.aniGui.apiBase, ' +
			// i18n-ignore: developer-facing error, part of the message above
			'or set VITE_ANI_GUI_API_BASE for browser-only dev.'
	);
}

/**
 * Test seam: reset the cached base URL so unit tests can rebind it.
 * Not exported in production paths — only used by `api.test.ts`.
 */
export function __resetApiBaseForTests(next: string | null = null): void {
	apiBaseCache = next;
}

/**
 * Internal: build a URL by joining the cached base with a path. Path
 * is taken verbatim, so callers control any query-string encoding.
 */
async function url(path: string, lane: Lane = 'api'): Promise<string> {
	return laneBase(windowLanes(), lane, await apiBase()) + path;
}

/** The lanes the preload bridge carries, if any. */
function windowLanes(): Partial<Record<string, string>> | undefined {
	return typeof window === 'undefined' ? undefined : window.aniGui?.lanes;
}

/**
 * The origin `lane` is reached at, read synchronously off the preload
 * bridge — for URLs a component renders eagerly (an `<img src>`, the
 * player's media URL). `null` when the bridge carries no API origin.
 */
export function windowLaneBase(lane: Lane): string | null {
	if (typeof window === 'undefined' || !window.aniGui?.apiBase) return null;
	return laneBase(window.aniGui.lanes, lane, window.aniGui.apiBase);
}

/**
 * Whether `lane` has an origin of its own on the preload bridge, so its
 * requests do not take the API origin's connections. False with no
 * bridge (browser-only dev), where every lane falls back to the API.
 */
export function windowLaneIsOwn(lane: Lane): boolean {
	return laneIsOwn(windowLanes(), lane, windowApiBase());
}

/** The API origin the preload bridge carries, or '' without one. */
function windowApiBase(): string {
	return typeof window === 'undefined' ? '' : (window.aniGui?.apiBase ?? '');
}

/**
 * Read the JSON body or throw the parsed error payload. The backend
 * sends its error envelope as the error response's body — `kind`, the
 * variant's own fields and the stable `key` (see AniErrorPayload) —
 * and that object is what callers catch; a body that is not JSON
 * becomes `{ kind: 'http', status }`.
 */
async function expect2xx<T>(resp: Response): Promise<T> {
	// A response built without headers (a test's stand-in) has none.
	factsSeen((resp.headers as Headers | undefined)?.get(FACTS_HEADER));
	if (!resp.ok) {
		let detail: unknown;
		try {
			detail = await resp.json();
		} catch {
			detail = { kind: 'http', status: resp.status };
		}
		throw detail;
	}
	// Tolerate any 2xx with an empty body (a 202 Accepted with no
	// JSON to parse, say). `.json()`
	// throws "Unexpected end of JSON input" on an empty body, which
	// surfaced as a confusing toast even though the action succeeded.
	if (resp.status === 204) return undefined as T;
	const text = await resp.text();
	if (text.length === 0) return undefined as T;
	return JSON.parse(text) as T;
}

async function getJson<T>(path: string, opts: RequestOptions = {}): Promise<T> {
	const at = await url(path, opts.lane);
	const init = withSecretHeader(opts.signal ? { signal: opts.signal } : undefined);
	const resp = await (init ? fetch(at, init) : fetch(at));
	return expect2xx<T>(resp);
}

/** A GET's JSON body, with the tickets of the refills it was served
 *  without (`$lib/refill/refill`). `signal` cancels the request. */
async function getJsonServed<T>(path: string, signal?: AbortSignal): Promise<Served<T>> {
	const at = await url(path);
	const init = withSecretHeader(signal ? { signal } : undefined);
	const resp = await (init ? fetch(at, init) : fetch(at));
	const data = await expect2xx<T>(resp);
	// A response built without headers (a test's stand-in) has none.
	const headers = resp.headers as Headers | undefined;
	return { data, refills: parseRefills(headers?.get(REFILL_HEADER)) };
}

/** Body of `/api/refills/wait` and `/api/refills/release`. */
export interface RefillsBody {
	tickets: number[];
}

/** Wait until one of `tickets` has ended; `[]` past the backend's own
 *  limit. */
export function refillsWait(tickets: number[], signal: AbortSignal): Promise<RefillEnded[]> {
	const body: RefillsBody = { tickets };
	return postJson<RefillEnded[]>('/api/refills/wait', body, { signal });
}

/** The page showing these tickets' fills has gone. Best effort: a
 *  release that fails leaves the retry ranked as on screen a moment
 *  longer. */
export function refillsRelease(tickets: number[]): void {
	const body: RefillsBody = { tickets };
	void postJson<void>('/api/refills/release', body).catch(() => {});
}

/** The renderer's one waiter on refills. */
const refillWaiter = new RefillWaiter(refillsWait, undefined, refillsRelease);

/** Resolves true once one of `tickets` landed, false once they all
 *  ended unlanded, the waiter gave up, or `signal` aborted: a page
 *  waiting on work a read was answered ahead of, through the one wait
 *  every page shares. */
export function refillLanded(tickets: number[], signal?: AbortSignal): Promise<boolean> {
	return refillWaiter.landed(tickets, signal);
}

/** What a read the page waits on a refill for takes: what to do with
 *  the read fetched once more after the refill landed, and what says
 *  the page has gone — which cancels the read itself too. */
export interface RefillOptions<T> {
	onRefill?: (data: T) => void;
	signal?: AbortSignal;
}

/** GET `path`, and when it was served without a fill a retry will
 *  bring, fetch it once more after the retry lands and hand that to
 *  `opts.onRefill`. */
async function getJsonRefilled<T>(
	path: string,
	refetchPath: string,
	opts: RefillOptions<T>
): Promise<T> {
	const served = await getJsonServed<T>(path, opts.signal);
	const apply = opts.onRefill;
	if (apply) {
		void refetchOnRefill(served, {
			waiter: refillWaiter,
			// Every read of this page waiting on the same refill fetches
			// it once between them.
			refetch: () =>
				shareRefetch(`${refetchPath}#${served.refills.join(',')}`, () =>
					getJsonLettingGo<T>(refetchPath)
				),
			apply,
			signal: opts.signal
		});
	} else {
		refillWaiter.letGo(served.refills);
	}
	return served.data;
}

/** GET `path` for a read that waits on no refill: the tickets it is
 *  served with are let go, so their retries rank after every fill a
 *  page on screen waits for. */
async function getJsonLettingGo<T>(path: string): Promise<T> {
	const served = await getJsonServed<T>(path);
	refillWaiter.letGo(served.refills);
	return served.data;
}

/** Where a request goes and what can cancel it. */
interface RequestOptions {
	lane?: Lane;
	signal?: AbortSignal;
}

/**
 * What a read takes: the signal of the visit that asked for it. A read
 * holds one of the API lane's six connections until it answers, so the
 * page that started it passes the signal and aborts it when the viewer
 * leaves ($lib/navigation/visit); the read then rejects with the abort.
 */
export interface ReadOptions {
	signal?: AbortSignal;
}

async function postFor(path: string, body: unknown, opts: RequestOptions): Promise<Response> {
	const init: RequestInit = {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	};
	if (opts.signal) init.signal = opts.signal;
	return fetch(await url(path, opts.lane), withSecretHeader(init));
}

async function postJson<T>(path: string, body: unknown, opts: RequestOptions = {}): Promise<T> {
	return expect2xx<T>(await postFor(path, body, opts));
}

/** A POST's JSON body, with the tickets of the work it was answered
 *  ahead of (`$lib/refill/refill`). */
async function postJsonServed<T>(
	path: string,
	body: unknown,
	opts: RequestOptions
): Promise<Served<T>> {
	const resp = await postFor(path, body, opts);
	const data = await expect2xx<T>(resp);
	// A response built without headers (a test's stand-in) has none.
	const headers = resp.headers as Headers | undefined;
	return { data, refills: parseRefills(headers?.get(REFILL_HEADER)) };
}

async function putJson<T>(path: string, body: unknown): Promise<T> {
	const resp = await fetch(
		await url(path),
		withSecretHeader({
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		})
	);
	return expect2xx<T>(resp);
}

async function deleteJson<T>(path: string): Promise<T> {
	const resp = await fetch(await url(path), withSecretHeader({ method: 'DELETE' }));
	return expect2xx<T>(resp);
}

/** Output of `cmd_app_info`. */
export interface AppInfo {
	version: string;
	history_path: string;
	proxy_base_url: string;
	/** Paths the backend's boot sweep deleted of the script copy
	 *  versions before 0.12 kept current. Empty on all but the first
	 *  launch after upgrading; the diagnostics page decides what to
	 *  show via `$lib/diagnostics/legacy-sweep`. */
	removed_legacy_paths: string[];
	/** What the boot sweep over a retired streaming provider's rows
	 *  changed; empty on every launch that found none. The page decides
	 *  what to show via `$lib/diagnostics/retired-sweep`. */
	retired_provider_sweep: RetiredSweepReport;
	/** What the launch's cache reclaim deleted; zero on every launch
	 *  that found nothing to reclaim. The page decides what to show via
	 *  `$lib/diagnostics/cache-reclaim`. */
	cache_reclaim: CacheReclaimReport;
}

/** One row from the watch-history file, as `/api/history` lists it. */
export interface HistoryEntry {
	ep_no: string;
	id: string;
	title: string;
	/** The moment of the watch that wrote the row, in milliseconds since
	 *  the epoch. Absent on a row no watch wrote and on rows from before
	 *  the column. Continue Watching ranks by `/api/watched-at`
	 *  ({@link watchedAtAll}), which already takes the later of this and
	 *  the stamp kept beside the history. */
	watched_at?: number;
	/** Kitsu id of the show the user played, recorded with the watch.
	 *  Absent on rows written before history recorded it. */
	kitsu_id?: string;
	/** The release year the row's show key names among its slug's words
	 *  (a walked source's `<label>:jojos-bizarre-adventure-2000-5182`
	 *  names 2000), read by the backend; absent when it names none. */
	key_year?: number;
	/** The Continue card whose play wrote this row on another listing —
	 *  JoJo's 2000 card for the 2012 listing's row its play wrote. Home's
	 *  card stands for that line while it is a guess of the same show, or
	 *  named for it, as the backend answers (`historyCardLines`). */
	guessed_from?: string;
	/** The row records a show the user named for it (a pick in the
	 *  picker, or Yes): every surface offers to change it again. */
	named?: boolean;
}

/** A history row as `/api/history/by-kitsu/:id` answers it: the row
 *  alone, without what `/api/history` reads beside it (the year its
 *  show key names, the card whose play wrote it, and whether
 *  the user named its show). */
export type HistoryRowByKitsu = Omit<HistoryEntry, 'key_year' | 'guessed_from' | 'named'>;

/** What kind of media the resolved upstream serves. The renderer uses
 *  this to pick hls.js vs. a plain `<video src>` for direct MP4 streams
 *  (wixmp / sharepoint / fast4speed) that don't have an HLS manifest. */
export const MEDIA_KINDS = ['hls', 'mp4'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** One sidecar subtitle track a session offers, behind the proxy. */
export interface SessionSubtitle {
	lang: string;
	label: string;
	default: boolean;
	/** `…/s/<id>/sub/<n>.vtt` — never an upstream URL. */
	url: string;
}

/** A play's session — proxy URLs the player should fetch. */
export interface CreateSessionResponse {
	session_id: string;
	/** Full proxy URL the player should fetch. For HLS sessions this
	 *  points at `…/s/<id>/master.m3u8`; for MP4 sessions at
	 *  `…/s/<id>/file.mp4`. A page that carries only the session id
	 *  composes the same URL with `$lib/play/media-url`. */
	media_url: string;
	/** Tells the renderer which player to mount around `media_url`. */
	media_kind: MediaKind;
	/** True when this play resolution came from the long-term cache
	 *  (no fresh resolve). The play page uses it to decide
	 *  whether a player error is silently retryable: cache hits can
	 *  be evicted + re-resolved; fresh fetches already exhausted the
	 *  resolve path so the user should see the error. */
	cache_hit: boolean;
	/** Sidecar subtitle tracks the resolve listed; empty when the
	 *  stream carries none outside its playlist. */
	subtitles: SessionSubtitle[];
	/** The episode the session plays, as the app numbers it — the
	 *  request, unless the request named it by a number it no longer
	 *  carries ("24.5" for the recap that is "12.5" now). Absent from
	 *  older backends and from replays of rows from before the field. */
	episode?: string;
	/** The number an earlier version gave the same episode, when it gave
	 *  another: what a position kept from then is keyed by. */
	former_episode?: string;
	/** Whether `episode` is a row the provider lists past Kitsu's count
	 *  whose reading could not be read: an extra it appended or a whole
	 *  episode, unknown which. Absent (false) otherwise and from older
	 *  backends. */
	episode_unverified?: boolean;
	/** The played show's versions when its pick has several (see
	 *  {@link VersionInfo}); absent when it has one. */
	versions?: VersionInfo[];
	/** The version that played, when there are several. */
	version?: VersionKind;
	/** Whether a play that named a guessed card's row (`guess_row`)
	 *  landed on that row's own listing. Absent (false) otherwise and
	 *  from older backends. */
	own_listing?: boolean;
	/** A card's play no guess opened that the backend kept off its
	 *  line, which records another show: record no id, and write no
	 *  tracker for it. */
	line_kept?: boolean;
	/** The last episode the played file holds, when the play can say.
	 *  Past the one played, the player plays the file as one, naming
	 *  them all ($lib/play/playing-unit): Next steps past them and
	 *  finishing the file marks the last watched; the one played itself,
	 *  for a file found holding it alone, Next goes on to the next
	 *  whatever another source's file holds. Only the video sources'
	 *  mode says it. */
	covers_to?: number;
	/** Where in the played file its last episode begins, in seconds,
	 *  when it holds more than the one played. */
	covers_split?: number;
	/** Whether the dub self-check may check this play: the page asks
	 *  what it found by the session (`GET /api/play/dub-check`,
	 *  `dubCheckNow`), which answers `checking` until the player has
	 *  been served the session and the check, if one runs (the sampler
	 *  took the play, or its source has come under the full check since
	 *  it was answered),
	 *  has finished; then `caught`, or `clean` otherwise. Absent for
	 *  every other play. */
	dub_check?: boolean;
	/** Where the quiet settle of a guessed card's play stands, with the
	 *  video sources switched on ($lib/play/guess-hold.ts). Absent for
	 *  every other play, and with the switch off. */
	guess_settle?: GuessSettle;
}

/** Where a guessed card's quiet settle stands as its play answers:
 *  still reading, settled (the guess stands for the card's row), or
 *  nothing settles it and the viewer is asked. */
export const GUESS_SETTLE_STATES = ['settling', 'settled', 'ask'] as const;
export type GuessSettleState = (typeof GUESS_SETTLE_STATES)[number];

/** What the player asks of a guessed card's settle once the read it
 *  followed ended, landed or not: the card's history row, and the Kitsu
 *  entry its session streams. */
export interface GuessSettleAsk {
	guess_row: string;
	kitsu_id: string;
}

/** Whether what is known now, with no request to any source, settles
 *  the guess `ask` names. */
export function guessSettleNow(ask: GuessSettleAsk): Promise<GuessSettle> {
	return postJson<GuessSettle>('/api/play/guess-settle', ask);
}

/** A guessed card's quiet settle: its state, and while it reads, the
 *  ticket that lands when the guess settles and ends unlanded when it
 *  does not. */
export interface GuessSettle {
	state: GuessSettleState;
	ticket?: number;
}

/** The answer of `POST /api/play/finished`: the episode finishing a
 *  file that holds several recorded as watched, the last of them, or
 *  `null` when it recorded nothing. */
export interface PlayFinished {
	marked: number | null;
}

/** Where a play's dub self-check stands: still checking, nothing to
 *  tell (a real dub, a check that could not say, or no check), or the
 *  dub caught as the original audio. */
export const DUB_CHECK_STATES = ['checking', 'clean', 'caught'] as const;
export type DubCheckState = (typeof DUB_CHECK_STATES)[number];

/** What `GET /api/play/dub-check` answers. */
export interface DubCheck {
	state: DubCheckState;
}

/** Which copy of a season a version is: the provider lists some
 *  seasons twice, once tagged "(Uncensored)" and once without the
 *  tag. The backend names a version; the renderer labels it. */
export const VERSION_KINDS = ['uncensored', 'standard'] as const;
export type VersionKind = (typeof VERSION_KINDS)[number];

/** One version of a pick, as availability and play name it: its kind
 *  and the provider show key it plays under. */
export interface VersionInfo {
	kind: VersionKind;
	show_key: string;
	/** Whether the copy carries the audio mode an availability answer
	 *  was asked about; absent where nobody asked or nobody answered. */
	has_mode?: boolean;
}

/** Player flag-syntax flavor — controls the argv shape `build_argv`
 *  emits on the backend. Snake_case to match the Rust serde tag. */
export type ExternalPlayerKind = 'mpv' | 'vlc' | 'iina' | 'custom';

/** What a blank External player command runs for a type on this
 *  computer: the standard program's name (none for Custom), and where
 *  it is installed (none when it wasn't found). */
export interface StandardProgram {
	name: string | null;
	path: string | null;
	/** False where the program does not exist (IINA off macOS). */
	supported: boolean;
}

/** How long Settings waits to hear what a type change leaves the
 *  command, before it gives the change up. The answer is local and
 *  pure, so anything near this long is a backend that is not there. */
const KIND_CHANGE_TIMEOUT_MS = 5000;

/** Ask the backend what the External player command becomes when the
 *  player's type changes from `from` to `to`. */
export function externalPlayerCommandAfterKindChange(
	command: string,
	from: ExternalPlayerKind,
	to: ExternalPlayerKind
): Promise<string> {
	const q = new URLSearchParams({ command, from, to });
	return getJson<string>(`/api/external-player/after-kind-change?${q}`, {
		signal: AbortSignal.timeout(KIND_CHANGE_TIMEOUT_MS)
	});
}

/** Ask the backend where a type's standard program is installed. */
export function externalPlayerStandard(kind: ExternalPlayerKind): Promise<StandardProgram> {
	return getJson<StandardProgram>(`/api/external-player/standard?kind=${encodeURIComponent(kind)}`);
}

/**
 * The backend's error envelope, as every error the app raises carries
 * it — an HTTP error body or an SSE error event — and so what api.ts
 * calls reject with. The envelope always has `kind` and `key`; the rest
 * are the variant's own fields. An answer the router or the HTTP layer
 * gives before a handler runs, or the image route's refusal, carries no
 * envelope. The fallback expect2xx builds for a body that is not JSON
 * has a `kind` and a `status` only. User-facing copy comes from `key`,
 * which has a message per locale, with `kind` as the fallback for a key
 * the renderer has no message for — and from the fields that change
 * what the user should do: `status` on an upstream, `retry_after_secs`
 * on a rate limit, `binary` on a spawn failure, `host` on a lookup
 * failure (see `describeError` in
 * $lib/play/describe-error and the mappers beside it). `detail` is
 * free text for logs and is never shown.
 */
export interface AniErrorPayload {
	kind: string;
	key?: string;
	detail?: string;
	status?: number;
	retry_after_secs?: number | null;
	/** The tracker that refused, on a rate limit an account write met. */
	refused_by?: string;
	binary?: string;
	/** Where a stream server failed (`embed`, …) and which host, on a
	 *  stream server failure — for logs, like `detail` — or the host
	 *  whose name did not resolve, on a lookup failure, which the copy
	 *  names. */
	stage?: string;
	host?: string | null;
	/** Whether a source was seen serving the episode's sub, on an
	 *  episode with no dub. `false` says the sub was not seen, not that
	 *  it is missing. */
	sub_served?: boolean;
}

/** Portrait poster URLs (5:7) at Kitsu's pre-rendered sizes. */
export interface KitsuPosterImage {
	tiny: string | null;
	small: string | null;
	medium: string | null;
	large: string | null;
	original: string | null;
}

/** Banner cover URLs (21:5). No `medium` key — Kitsu doesn't expose one. */
export interface KitsuCoverImage {
	tiny: string | null;
	small: string | null;
	large: string | null;
	original: string | null;
}

/** User-editable settings persisted to ~/.config/ani-gui/config.toml. */
export interface Config {
	locale: string;
	mode: string; // "sub" | "dub"
	/** The quality downloads take: "best" | "worst" | a height such as
	 *  "720". Downloads only — the player always starts on Auto, and the
	 *  external players and Syncplay get the master. */
	download_quality: string;
	external_player: string;
	external_player_kind: ExternalPlayerKind;
	external_player_custom_args: string;
	syncplay_binary: string;
	image_cache_cap_mb: number;
	auto_play_next: boolean;
	cache_resolutions: boolean;
	download_bottom_bar_enabled: boolean;
	auto_skip_op: boolean;
	auto_skip_ed: boolean;
	use_custom_player_controls: boolean;
	update_include_prereleases: boolean;
	/** Chosen lead tracker (`"anilist"` | `"mal"`); empty = no choice
	 *  (UI falls back to AniList-first). Drives the topbar chip + the
	 *  Watch Later rail order, not write-back (which fans to all). */
	primary_account: string;
	/** The order franchise surfaces show a run in: the order Kitsu's
	 *  prequel and sequel links give (the default) or start dates. The
	 *  backend reads an unknown stored value as `'linked'`. */
	watch_order: 'linked' | 'released';
	/** The video sources switched off, by label. Sent only when one
	 *  is; a write that leaves it out switches none off, so a copy of
	 *  the settings read and written back carries it through. Read by
	 *  the backend only with the video sources' rollout switch on. */
	sources_off?: string[];
}

/** The video sources as the Settings list draws them
 *  (`GET /api/sources`): one row per source, in the order they are
 *  asked in. Empty with the video sources' rollout switch off. */
export interface SourcesList {
	sources: SourceRow[];
}

/** What "Check now" answers: the list as it then stands, and whether
 *  what the source's site said was recorded. A source this build
 *  cannot make is asked nothing, and a request the app itself held
 *  back, or an answer that says nothing of the site, records nothing.
 *  Either way the rows are the ones before the check. */
export interface SourceCheckAnswer {
	sources: SourceRow[];
	checked: boolean;
}

/** A source's row in the Streaming sources list. Every word that
 *  tells one source from another is data: its name, its sites, the
 *  key of its line and the names it speaks of. The renderer names no
 *  source. */
export interface SourceRow {
	/** The stable label the settings list it by when switched off,
	 *  and "Check now" names it by. */
	id: string;
	/** Its name, a brand, never translated. */
	name: string;
	/** Switched on, kept on by the rule that some source stays on
	 *  included. */
	on: boolean;
	/** Its switch cannot be turned off. */
	locked: boolean;
	/** This build can use it. */
	usable_here: boolean;
	/** It answers, as its health has it. */
	reachable: boolean;
	/** Down: since when; up: since it came back, absent when never
	 *  down. Seconds since 1970-01-01. */
	since?: number;
	/** Down: its failures since it went down. Up: zero. */
	strikes: number;
	/** Down: when it may be tried again, seconds since 1970-01-01. */
	next_trial_at?: number;
	/** The stamp of the reading its health was taken from: of two rows
	 *  of one source, the one with the later stamp was read after every
	 *  record the other carries. */
	health_stamp: number;
	/** The sites its own requests start at. */
	sites: string[];
	/** The names of the sources whose video servers its list points at. */
	servers_of: string[];
	/** The line saying what it brings. */
	line: SourceLine;
	/** Switched off: the names of the sources switched on that still
	 *  play video kept on its servers. */
	still_served_by: string[];
}

/** A source's line, as a message key and the name it speaks of. */
export interface SourceLine {
	key: string;
	about?: string;
}

/** What "Check now" sends: the source's label. */
export interface SourceCheckBody {
	source: string;
}

/** Why a play could not ask the sources asked by number for a show. */
export const UNASKED_WHY = ['no_number', 'unexplained', 'outside_share'] as const;
export type UnaskedWhy = (typeof UNASKED_WHY)[number];

/** What Diagnostics is told of the video sources
 *  (`GET /api/sources/diagnostics`). Empty with the rollout switch
 *  off. */
export interface SourcesDiagnostics {
	sources: SourceDiagnostics[];
	/** The trusts the order itself rests on. */
	order: TrustRow[];
	/** Whether the dub self-check's record could be read. While it
	 *  cannot, every source is under the full check since a moment
	 *  unknown, and no source's entry is told. */
	self_check_readable: boolean;
	/** The clean checks a rechecked source needs. */
	recheck_of: number;
	/** Shows a play could not ask by number, newest first. */
	unasked: Unasked[];
}

/** One source in Diagnostics. */
export interface SourceDiagnostics {
	id: string;
	name: string;
	on: boolean;
	/** This build can make it. One it cannot is never asked, and its
	 *  health says nothing. */
	usable_here: boolean;
	reachable: boolean;
	since?: number;
	strikes: number;
	next_trial_at?: number;
	/** It is asked by MyAnimeList number. */
	by_number: boolean;
	trusts: TrustRow[];
	dub: DubCounts;
	length: LengthCounts;
	cards: CardCounts;
	/** Its entry in the dub self-check's record, where it has one. */
	self_check?: SelfCheckRow;
}

/** One trust, with how long its evidence holds. A checked line has
 *  no gate, and so no expiry. */
export interface TrustRow {
	check: string;
	standing: string;
	study: string;
	sample: string;
	measured_on: string;
	good_through?: string;
	days_left?: number;
	expired: boolean;
}

/** A source's entry in the dub self-check's record. */
export interface SelfCheckRow {
	seen: number;
	sampled: number;
	clean: number;
	unknown: number;
	hits: SelfCheckHit[];
	/** Under the full check since, seconds since 1970-01-01; 0 when
	 *  the moment is unknown. */
	full_check_since?: number;
	/** Rechecking: the clean checks so far. */
	rechecking?: number;
}

/** A check that found the sub served as a dub. */
export interface SelfCheckHit {
	at: number;
	kitsu_id: string;
	title: string;
	episode: string;
}

/** A show a play could not ask by number, and why. */
export interface Unasked {
	kitsu_id: string;
	title: string;
	why: UnaskedWhy;
	/** The episode, where the reason is the episode's. */
	episode?: number;
	at: number;
}

/** What the dub check found of a source's files. */
export interface DubCounts {
	tracks_with_dub: number;
	tracks_no_dub: number;
	real: number;
	same_as_sub: number;
	unknown: number;
	on_trust: number;
}

/** What the length check found of a source's files. */
export interface LengthCounts {
	near: number;
	far_confirmed: number;
	far_lost: number;
	far_alone: number;
	no_kitsu_length: number;
}

/** What card checks heard from a source. */
export interface CardCounts {
	yes: number;
	no: number;
	not_known: number;
}

/** Single-size thumbnail Kitsu exposes for episodes (no tiny/small variants). */
export interface KitsuEpisodeThumbnail {
	original: string | null;
}

/** One episode in a Kitsu anime's episode list. */
export interface KitsuEpisode {
	id: string;
	canonical_title: string | null;
	season_number: number | null;
	number: number | null;
	relative_number: number | null;
	length: number | null;
	synopsis: string | null;
	airdate: string | null;
	thumbnail: KitsuEpisodeThumbnail | null;
}

/** Public Kitsu anime view returned by `cmd_kitsu_search` / `_anime_detail`. */
export interface KitsuAnimeRef {
	id: string;
	canonical_title: string;
	/** Localized title variants Kitsu serves under `attributes.titles`.
	 *  Common keys: `en`, `en_jp` (romanized JP), `en_us`, `ja_jp`
	 *  (kana). Missing keys are absent from the map entirely. The play
	 *  flow uses these to retry provider lookups when the canonical
	 *  title (often English) doesn't match the provider's index — see
	 *  {@link altTitlesFromKitsu}. */
	titles: Record<string, string>;
	/** Romanized mashup aliases Kitsu serves under
	 *  `attributes.abbreviatedTitles` (e.g. `"Yuu Gi Ou: Duel Monsters
	 *  5DS"`). Distinct from {@link KitsuAnimeRef.titles}; for some shows
	 *  (Yu-Gi-Oh! 5D's) one of these is the only string that resolves to
	 *  the right series on the provider, so {@link altTitlesFromKitsu} appends
	 *  them as last-resort fallback queries. */
	abbreviated_titles: string[];
	slug: string | null;
	synopsis: string | null;
	start_date: string | null;
	end_date: string | null;
	episode_count: number | null;
	average_rating: number | null;
	subtype: string | null;
	status: string | null;
	age_rating: string | null;
	popularity_rank: number | null;
	poster_image: KitsuPosterImage | null;
	cover_image: KitsuCoverImage | null;
	/** AniList's `bannerImage` for the same show, when the backend has
	 *  it: from the trending feed, which carries every entry's, or from
	 *  the null-cover backfill, which asks AniList for it. Absent
	 *  otherwise. */
	anilist_banner?: string;
}

/**
 * Build the fallback-title list for a play call from a Kitsu ref.
 * Returns the localized variants (`en_jp`, `ja_jp`, `en`, `en_us`)
 * that aren't already the canonical, in priority order: romanized
 * Japanese first because the provider indexes shows under that form, then
 * raw kana, then English alternates. The romanized mashup aliases
 * Kitsu carries under `abbreviated_titles` come LAST: they're noisier,
 * but for some shows (Yu-Gi-Oh! 5D's) one of them is the only string
 * the provider resolves to the right series, so they're a genuine
 * last-resort recovery path. Ordering them after the official titles
 * means the resolver only reaches them when the clean names produced
 * no accepted candidate — so a clean canonical hit is never displaced.
 *
 * Empty / null-ish titles are dropped. The output is deduped so the
 * backend never makes redundant provider queries.
 */
export function altTitlesFromKitsu(ref: KitsuAnimeRef | null | undefined): string[] {
	if (!ref) return [];
	const seen = new Set<string>([ref.canonical_title]);
	const out: string[] = [];
	const consider = (v: unknown): void => {
		if (typeof v === 'string' && v.length > 0 && !seen.has(v)) {
			seen.add(v);
			out.push(v);
		}
	};
	if (ref.titles) {
		for (const key of ['en_jp', 'ja_jp', 'en', 'en_us']) consider(ref.titles[key]);
	}
	if (ref.abbreviated_titles) {
		for (const v of ref.abbreviated_titles) consider(v);
	}
	return out;
}

/**
 * Pull the start year out of a Kitsu `start_date` string
 * (ISO 8601 `"YYYY-MM-DD"`). Returns `null` when the ref or its
 * `start_date` is missing or the prefix can't parse — callers feed
 * the result straight to PlayArgs/DownloadArgs/AvailabilityArgs, all
 * of which accept `null` and degrade to ep-count-only disambiguation.
 *
 * Why this matters: The provider's `airedStart.year` is much more
 * discriminative than ep-count for franchise overlap (Mobile Suit
 * Gundam 1979 vs Gundam Wing 1995). The backend's
 * `pick_by_ep_count_v2` uses the year as a primary filter — but only
 * when we send it.
 */
export function yearFromKitsuRef(ref: KitsuAnimeRef | null | undefined): number | null {
	const s = ref?.start_date;
	if (typeof s !== 'string' || s.length < 4) return null;
	const n = Number(s.slice(0, 4));
	return Number.isFinite(n) && n > 0 ? n : null;
}

export function appInfo(opts: ReadOptions = {}): Promise<AppInfo> {
	return getJson<AppInfo>('/api/app-info', opts);
}

export function proxyBaseUrl(): Promise<string> {
	return getJson<string>('/api/proxy-base-url');
}

export function historyList(opts: ReadOptions = {}): Promise<HistoryEntry[]> {
	return getJson<HistoryEntry[]>('/api/history', opts);
}

/** Clears the history, and with it where each episode was left. */
export function historyClear(): Promise<void> {
	return deleteJson<void>('/api/history').then(() => {
		clearAllPositions();
		// A watch still being sent would write a row back.
		watchesReplaced(null);
	});
}

/** Remove one history row by its `show_id`. Backend rewrites
 *  the history file atomically without that row; idempotent on unknown / empty
 *  ids (always 204), so client retries during transient errors are
 *  safe. The Continue Watching rail uses this for per-card delete. */
export function historyDelete(id: string): Promise<void> {
	return deleteJson<void>(`/api/history/${encodeURIComponent(id)}`);
}

/** A history row as a link left it, and the Kitsu id it had before. */
export interface LinkedRow {
	row: string;
	previous: string | null;
	ep_no: string;
	watched_at: number | null;
}

/** What a link wrote: the id asked for, which the rows in `linked`
 *  record, and every row. */
export interface LinkOutcome {
	kitsu_id: string;
	linked: LinkedRow[];
	/** A correction asked after this one saved the line first: this one
	 *  saved nothing, and the line keeps the later answer. */
	overtaken?: boolean;
}

/** Body of `/api/history/link`: the card the link is made from, the
 *  rows to link, and the show the user named. */
export interface LinkBody {
	card: string;
	rows: string[];
	kitsu_id: string;
}

/** Link history rows to the show the user named for them, from the
 *  card whose row is `card`: only the rows of that card's listing among
 *  `rows` are written. The card is named even when no row is left to
 *  link. Rejects with Kitsu's 404/410 for an entry Kitsu deleted. */
export function historyLink(card: string, rows: string[], kitsuId: string): Promise<LinkOutcome> {
	const body: LinkBody = { card, rows, kitsu_id: kitsuId };
	return postJson<LinkOutcome>('/api/history/link', body);
}

/** A history row with Continue Watching's match for it: the show's
 *  Kitsu id (null when it matches none or could not be read), and
 *  whether the match is one a play may record. */
export interface RowMatch {
	id: string;
	show: string | null;
	trusted: boolean;
}

/** A request for the rows a link from the card whose row is `card`
 *  would write: the card shows `show`, `saved` is the show the user
 *  named for its line when they did, and `rows` are the history's other
 *  rows with their matches. */
export interface LinkGroupRequest {
	card: string;
	show: string;
	saved: string | null;
	rows: RowMatch[];
}

/** The rows a link from the card would write: the card's own, and
 *  every row the backend finds it stands for on the card's listing. */
export function historyLinkGroup(request: LinkGroupRequest): Promise<string[]> {
	return postJson<string[]>('/api/history/link-group', request);
}

/** What a link to a show would be worth a second look for: the
 *  backend's stable key, which the picker words. */
export type LinkWarning = 'season' | 'episode';

/** A show offered for a guessed row, whether the card shows it now,
 *  and what a link to it would be worth a second look for. */
export interface LinkCandidate {
	ref: KitsuAnimeRef;
	current: boolean;
	warnings: LinkWarning[];
}

/** A request for a guessed row's candidates: the row, its saved title
 *  as Continue Watching searches it, the show the card shows, the
 *  episode the picker names for the line, and the words
 *  the user typed (null for the picker's own searches). */
export interface CandidatesRequest {
	row: string;
	title: string;
	current: KitsuAnimeRef | null;
	query: string | null;
	episode: number;
}

/** The candidates for a guessed row, in the order the picker lists
 *  them, each with its warnings. The picker's own searches never fail
 *  the answer; a typed search's failure rejects. */
export function historyLinkCandidates(
	request: CandidatesRequest,
	opts: ReadOptions = {}
): Promise<LinkCandidate[]> {
	return postJson<LinkCandidate[]>('/api/history/link-candidates', request, {
		signal: opts.signal
	});
}

/** A row as Continue Watching shows it, for the line its card stands
 *  for: its match's show, whether that is a guess, and whether the user
 *  named it. */
export interface CardLineRow {
	id: string;
	guessed_from: string | null;
	show: string | null;
	guess: boolean;
	named: boolean;
}

/** The line a card stands for, and whether it can be corrected. */
export interface CardLine {
	line: string;
	correctable: boolean;
}

/** Body of `/api/history/card-lines`: the rows Continue Watching
 *  shows, as it matches them. */
export interface CardLinesBody {
	rows: CardLineRow[];
}

/** The line each card stands for, by row id. */
export function historyCardLines(
	rows: CardLineRow[],
	opts: ReadOptions = {}
): Promise<Record<string, CardLine>> {
	const body: CardLinesBody = { rows };
	return postJson<Record<string, CardLine>>('/api/history/card-lines', body, opts);
}

/** What a surface knows of a card's line, for its question. */
export interface VerdictRequest {
	page: string;
	show: string | null;
	trusted: boolean;
	named: boolean;
	asks_guess: boolean;
	carried: boolean;
	picked: boolean;
	in_player: boolean;
}

/** What the surface offers for the line, and whether the line keeps a
 *  pick of another show. */
export interface LinkVerdict {
	offer: 'guess' | 'again' | null;
	kept: boolean;
}

/** Whether a surface asks about a card's line. */
export function historyLinkVerdict(
	request: VerdictRequest,
	opts: ReadOptions = {}
): Promise<LinkVerdict> {
	return postJson<LinkVerdict>('/api/history/link-verdict', request, { signal: opts.signal });
}

/** What "Switch to it now" asks of the show picked for a card: the
 *  card's row, the episode playing, the pick's count, its episodes
 *  with a kept position (left part-way), and the audio and copy its
 *  play names. */
export interface SwitchEpisodeRequest {
	pick: string;
	card: string;
	episode: number;
	episode_count: number | null;
	part_way: number[];
	/** `dub`, or anything else for the sub. */
	mode?: string;
	/** The copy the pick's play names; absent for none named. */
	version?: string;
}

/** A file that holds the episode a switch opens after an earlier one:
 *  the file's first episode, which its play asks for, and where in it
 *  the episode opened begins, in seconds. */
export interface SwitchOpens {
	episode: number;
	at: number;
}

/** Where the switch opens the pick: its own episode, further than the
 *  card's, or null for the card's episode and point; and, with the
 *  video sources on, the file that place opens in when a source keeps
 *  it inside a file of an earlier episode. */
export interface SwitchEpisode {
	episode: number | null;
	opens?: SwitchOpens;
	/** The last episode of the video the switch's play asks for, when a
	 *  source keeps it as holding the ones after its own too: the player
	 *  names it for all of them. Only the video sources' mode says it. */
	holds_to?: number;
}

/** Where a switch opens the show picked for a card, as the backend
 *  decides it (`commands/switch_episode.rs`). */
export function historySwitchEpisode(request: SwitchEpisodeRequest): Promise<SwitchEpisode> {
	return postJson<SwitchEpisode>('/api/history/switch-episode', request);
}

/** Find the most-recent history entry whose show id maps to this Kitsu
 *  id, via the (show id → kitsu_id) reverse cache the play path stamps
 *  on each successful resolve. Used by the detail page to swap "Play
 *  episode 1" for "Continue · Episode N+1" when the user has watched
 *  this show before. Returns `null` when there's no such mapped entry,
 *  which includes a row the cache has never been stamped for — a play
 *  made without a Kitsu id, or a row older than the mapping. */
export function historyByKitsu(
	kitsuId: string,
	opts: ReadOptions = {}
): Promise<HistoryRowByKitsu | null> {
	return getJson<HistoryRowByKitsu | null>(
		`/api/history/by-kitsu/${encodeURIComponent(kitsuId)}`,
		opts
	);
}

/** `POST /api/history/by-kitsu`'s body (backend
 *  `commands::history::ByKitsuEachArgs`). */
export interface HistoryByKitsuBody {
	ids: readonly string[];
}

/** The episode one history row reads as now, and the number it read as
 *  before its show's numbering was put right. */
export interface HistoryNumber {
	ep_no: string;
	former_ep_no?: string;
}

/** What the history row of show `id` reads as now — a Continue card
 *  asks before it resumes, since the row may have been put right since
 *  the page read it. `null` when no row is the show's. */
export function historyNumber(id: string, opts: ReadOptions = {}): Promise<HistoryNumber | null> {
	return getJson<HistoryNumber | null>(`/api/history/${encodeURIComponent(id)}/number`, opts);
}

/** Body for the play endpoints — same shape on both `/api/play` and
 *  `/api/play/external`. The backend takes the canonical title (from
 *  Kitsu metadata), resolves it through the provider, and either wraps the
 *  result in a session or hands it to the OS player. */
export interface PlayArgs {
	title: string;
	episode: string;
	mode: 'sub' | 'dub';
	/** Kitsu's authoritative episode count. The backend uses this to
	 *  disambiguate the provider candidates that share a title — e.g.
	 *  picking the 500-ep "Naruto: Shippuden" main show over the
	 *  1-ep side story. Optional: if missing, the backend falls back
	 *  to the provider's first match. */
	episode_count?: number | null;
	/** Kitsu's start year (parsed from `start_date`, e.g.
	 *  `"1995-04-07"` → `1995`). The backend uses it as a stronger
	 *  tie-break than ep-count for franchise-overlap cases (Mobile
	 *  Suit Gundam Wing 1995 vs Mobile Suit Gundam 1979). */
	year?: number | null;
	/** Fallback titles to try when the canonical title returns no
	 *  the provider hits. Build with {@link altTitlesFromKitsu}. The
	 *  backend walks them in order and stops at the first non-empty
	 *  search result. Used to recover Stone Ocean Part 6 and similar
	 *  shows whose Kitsu canonical disagrees with the provider's index. */
	alt_titles?: string[];
	/** `true` when the call is a background prefetch (warming the
	 *  cache for an episode the user hasn't clicked yet). The backend
	 *  uses it to skip Continue Watching updates — prefetches resolve
	 *  in arbitrary order, so the last one to finish would otherwise
	 *  overwrite the user's actual click. Click handlers leave this
	 *  unset (defaults to false on the wire). */
	prefetch?: boolean;
	/** `true` when the caller records the watch itself once its player
	 *  opened on the stream (mark-watched): the resolve writes no
	 *  history row, while still running at a click's priority, which a
	 *  prefetch does not. Every play the viewer starts in the app's
	 *  player sets it — a Continue card, the show page's Play and tiles,
	 *  the player's episode switch and its switch to a picked show — so
	 *  a viewer who leaves, or a player that cannot open, leaves the
	 *  history as it was. */
	record_later?: boolean;
	/** Kitsu id of the anime the user is playing. Frontend passes the
	 *  id from `/anime/[kitsu_id]`'s URL so the backend can persist
	 *  an `(provider show_id → kitsu_id)` reverse mapping. The home
	 *  page's Continue Watching strip then looks Kitsu up by show_id
	 *  instead of fuzzy-text-searching the (sometimes typo'd)
	 *  provider title. Optional; missing on legacy click sites that
	 *  haven't been updated yet. */
	kitsu_id?: string;
	/** Kitsu's subtype (`TV`, `movie`, `special`, `OVA`, `ONA`).
	 *  The backend keys its play-resolution cache on it — a
	 *  franchise's movie and TV entry can share every other axis —
	 *  and the native picker uses it as format disproof against the
	 *  provider's browse-card badges. Kitsu can return null. */
	subtype?: string | null;
	/** Which version of the show to play when its pick has several.
	 *  Absent plays the backend's default: the uncensored one, except
	 *  that with the video sources switched on a play they take plays
	 *  the copy the episode's number plays, the standard one where a
	 *  show has both, a guessed Continue card's included. A play naming
	 *  no Kitsu entry takes the released path even then
	 *  (`$lib/versions/version-choice.ts`). A version the pick lacks
	 *  plays the pick. The backend keys its
	 *  resolution cache on it, so a stamp or an eviction names the
	 *  version its play named. */
	version?: VersionKind;
	/** The history row a Continue card whose show was only a guess
	 *  opened the play from. The session answers whether the play
	 *  landed on that row's own listing (`own_listing`). */
	guess_row?: string;
	/** The history row of a Continue card that opened the play with no
	 *  guess: the backend keeps the show that line records against it. */
	card_row?: string;
	/** The Kitsu id the guessed card guessed, sent with `guess_row` in
	 *  place of `kitsu_id`: the backend records it on the row the
	 *  resolve writes only when the play landed on that row's own
	 *  listing, and reads it for nothing else. */
	guess_id?: string;
	/** The Kitsu id of the show a guessed card's session plays, sent
	 *  with `guess_row` once another show was picked for the card from
	 *  that session while what plays stays the show before: `guess_id`
	 *  then names the pick. The video sources stream this show. */
	shown_id?: string;
	/** The captions choice remembered for the show in the play's audio
	 *  (`$lib/play/caption-choice.ts`): a BCP 47 tag, or `off` — which a
	 *  dub play names until the viewer turns captions on in one. The
	 *  backend orders the subtitle tracks it hands an external player,
	 *  and cuts a listing past its cap, by it. Absent when none is. */
	caption?: string;
}

/** `args` naming the locale the renderer runs in. The backend orders
 *  the subtitle tracks it hands a player, a download or a cut listing
 *  by it, so they follow the locale the built-in player starts by
 *  rather than `config.toml`'s, which the renderer adopts only when it
 *  is one of the app's own (`$lib/settings/boot-locale.ts`). */
function withUiLocale<T extends object>(args: T): T & { locale: string } {
	return { ...args, locale: uiLocale() };
}

/** The locale the renderer runs in, or an empty one when Paraglide
 *  can resolve none (it throws then, as `boot-locale.ts` also allows
 *  for). The play page reads the same empty locale for the built-in
 *  player, and the backend reads it as no language, as the player
 *  does — so both orders still agree, and the play does not fail. */
function uiLocale(): string {
	try {
		return getLocale();
	} catch {
		return '';
	}
}

/** Play an episode in the embedded player. Returns the session URLs
 *  the renderer feeds to hls.js after navigating to /play. */
export function play(args: PlayArgs): Promise<CreateSessionResponse> {
	// Answered or failed, the sources may keep something new
	// ($lib/availability/steps-kept).
	return postJson<CreateSessionResponse>('/api/play', withUiLocale(args), { lane: 'resolve' })
		.finally(() => sourcesAsked())
		.then((resp) => {
			noteGuessSettle(resp);
			return resp;
		});
}

/** Where the dub self-check of a play's `session` stands
 *  (`GET /api/play/dub-check`). The backend holds the request up to
 *  twenty seconds while the check runs, so it goes on the resolve
 *  lane, beside the play it checks; `signal` cancels it. */
export function dubCheckNow(session: string, opts: ReadOptions = {}): Promise<DubCheck> {
	return getJson<DubCheck>(`/api/play/dub-check?session=${encodeURIComponent(session)}`, {
		...opts,
		lane: 'resolve'
	});
}

/** What a handoff whose program started answers: the token of its
 *  watch when the history refused it, for the renderer to send back
 *  (`recordHandoffWatch` in $lib/history/watch-save). Absent once the
 *  watch is on the history, or nothing needed to be: a removal, a clear
 *  or a newer watch of its row stood over it. */
export interface HandedOff {
	unsaved_watch?: string;
}

/** A handoff of `args` that started, as it `answer`ed: noted played.
 *  The handoff that names the show lets go of its older watches once
 *  this one is recorded ($lib/history/handoff-watch). */
function handedOff(args: PlayArgs, answer: HandedOff | undefined): HandedOff {
	notePlayed(args);
	return answer ?? {};
}

/** Try again a handoff's watch the history refused, by the token the
 *  handoff answered: the watch as its handoff was asked for. Rejects as
 *  mark-watched does: send it through `recordHandoffWatch`
 *  ($lib/history/watch-save), never on its own. */
export function saveUnsavedWatch(token: string): Promise<void> {
	return postJson<void>(`/api/play/unsaved-watch/${encodeURIComponent(token)}`, {});
}

/** Play an episode in the user's external media player (default mpv).
 *  No session is registered — the player streams from the upstream
 *  directly with the resolved Referer. Answers what the handoff did
 *  with its watch ({@link HandedOff}). */
export function playExternal(args: PlayArgs): Promise<HandedOff> {
	// Noted once its player started: a handoff that failed played nothing.
	// Answered or failed, the sources may keep something new
	// ($lib/availability/steps-kept).
	return postJson<HandedOff | undefined>('/api/play/external', withUiLocale(args), {
		lane: 'resolve'
	})
		.finally(() => sourcesAsked())
		.then((answer) => handedOff(args, answer));
}

/** Launch the resolved episode in the user's Syncplay binary. Same
 *  resolution chain as `playExternal`; the only difference is the
 *  spawn target. Answers, on its 202, what the handoff did with its
 *  watch ({@link HandedOff}). Rejects with
 *  `AniError::SyncplaySpawnFailed { binary }` when the configured
 *  Syncplay binary can't be spawned — caller surfaces the failure
 *  via the play page's `ErrorOverlay` with a syncplay.pl link. */
export function playSyncplay(args: PlayArgs): Promise<HandedOff> {
	// Noted once its player started: a handoff that failed played nothing.
	// Answered or failed, the sources may keep something new
	// ($lib/availability/steps-kept).
	return postJson<HandedOff | undefined>('/api/play/syncplay', withUiLocale(args), {
		lane: 'resolve'
	})
		.finally(() => sourcesAsked())
		.then((answer) => handedOff(args, answer));
}

/** Drop the cached play resolution for `args` so the next play call
 *  cache-misses and resolves afresh. Used by the player error path:
 *  if the cached upstream URL 4xx'd (rotated *after* our HEAD said
 *  it was alive), the renderer evicts and silently retries. */
export function evictPlayCache(args: PlayArgs): Promise<void> {
	return postJson<void>('/api/play/cache/evict', args);
}

/** Tell the backend the file `args` played was watched to its end. When
 *  it holds several episodes, the backend records the watch at the
 *  last of them and answers it; otherwise it records nothing. */
export function playFinished(
	args: PlayArgs & { covers?: number },
	askedAt: number | null = null
): Promise<PlayFinished> {
	return postJson<PlayFinished>('/api/play/finished', withAskedAt(args, askedAt));
}

/** `args` as a watch sends them: with `asked_at`, the moment the viewer
 *  asked for it, the same on every try ($lib/history/watch-save). The
 *  history records it, and orders the show's watches by it. With none,
 *  the backend takes the moment the request arrives. */
function withAskedAt<A extends object>(args: A, askedAt: number | null): A {
	return askedAt === null ? args : { ...args, asked_at: askedAt };
}

/** Record the watch of a play the player opened on: its history row,
 *  its Continue Watching stamp and, when the backend accepts it, its
 *  Kitsu id. A play the app's own player opens resolves with
 *  `record_later` (or reuses a warm, which records nothing), so this is
 *  the one write of its watch, sent once the navigation landed on the
 *  player of that play's session. `args.episode` names the episode the
 *  resolution was kept under ($lib/play/marked-episode). Rejects when
 *  the watch did not reach the history: send it through
 *  `recordWatch` ($lib/history/watch-save), which tries it again and
 *  tells the viewer, never on its own. `askedAt` is the moment the
 *  viewer asked for the watch, sent on every try; only the first try,
 *  `firstTry`, notes the play. */
export function markWatched(
	args: PlayArgs,
	askedAt: number | null = null,
	firstTry = true
): Promise<void> {
	if (firstTry) notePlayed(args);
	return postJson<void>('/api/play/mark-watched', withAskedAt(args, askedAt));
}

/** One incremental progress event surfaced by `playStream`. Mirrors the
 *  Rust `ProgressLine` enum's tagged JSON shape. Every variant names a
 *  provider or a title rather than carrying prose — the copy is ours. */
export type PlayProgress =
	| { kind: 'searching'; provider: string }
	| { kind: 'matched'; title: string }
	| { kind: 'links_fetched'; provider: string }
	| { kind: 'still_working' };

/** Streaming variant of {@link play}: opens an SSE connection so the
 *  caller hears resolution progress as it happens. `onProgress`
 *  receives every {@link PlayProgress} variant — `searching`,
 *  `matched`, `links_fetched` and the video sources' `still_working`
 *  — in whatever order the resolve emits them, so a caller that
 *  renders only some of them goes quiet for the stages it ignores. Resolves with the same
 *  `CreateSessionResponse` `play()` returns; rejects on server-side
 *  errors or when the stream closes without a `done` event.
 *
 *  Falls back to a plain `play()` POST when `EventSource` isn't
 *  available — e.g. server-side rendering or older webviews. The
 *  `onProgress` callback simply never fires in that case.
 *
 *  When `signal` is provided and aborted, the EventSource is closed
 *  and the promise rejects with an "aborted" error; aborted before
 *  the stream opens, nothing is sent at all. Used by play-cache's
 *  `clearForShow` to cancel a show's abandoned plays when the user
 *  navigates away from it. */
/** A play's stream request: the play, and the episode whose place
 *  Continue resumes when that is later than the one asked for, inside
 *  the file it expects that one's play to serve (`place`, read by the
 *  stream route apart from the play): the backend plays it instead
 *  when the file served holds the episode asked for alone. */
export type PlayStreamArgs = PlayArgs & { place?: number };

export function playStream(
	args: PlayStreamArgs,
	onProgress: (p: PlayProgress) => void,
	signal?: AbortSignal
): Promise<CreateSessionResponse> {
	// Cancelled before it began: nothing is sent. Opening a stream
	// and closing it at once still starts a resolve on the backend.
	if (signal?.aborted) {
		return Promise.reject(new Error('playStream: aborted'));
	}
	if (typeof EventSource === 'undefined') {
		return play(args);
	}
	const params = new URLSearchParams();
	params.set('title', args.title);
	params.set('episode', args.episode);
	params.set('mode', args.mode);
	if (typeof args.episode_count === 'number')
		params.set('episode_count', String(args.episode_count));
	if (typeof args.year === 'number') params.set('year', String(args.year));
	if (args.subtype) params.set('subtype', args.subtype);
	if (args.kitsu_id) params.set('kitsu_id', args.kitsu_id);
	// alt_titles is a Vec<String> on the backend. serde_urlencoded can't
	// decode that from repeated keys, so we join with `\n` and the
	// backend's custom deserializer splits on the same separator.
	// Newline is unlikely in any real title and survives URL encoding.
	if (args.alt_titles && args.alt_titles.length > 0)
		params.set('alt_titles', args.alt_titles.join('\n'));
	if (args.prefetch === true) params.set('prefetch', '1');
	if (typeof args.place === 'number') params.set('place', String(args.place));
	if (args.record_later === true) params.set('record_later', '1');
	if (args.version) params.set('version', args.version);
	if (args.guess_row) params.set('guess_row', args.guess_row);
	if (args.card_row) params.set('card_row', args.card_row);
	if (args.guess_id) params.set('guess_id', args.guess_id);
	if (args.shown_id) params.set('shown_id', args.shown_id);
	if (args.caption) params.set('caption', args.caption);
	params.set('locale', uiLocale());

	return url(`/api/play/stream?${params.toString()}`, 'resolve').then(
		(url) =>
			new Promise<CreateSessionResponse>((resolve, reject) => {
				// Aborted while the URL was being read: still nothing sent.
				if (signal?.aborted) {
					reject(new Error('playStream: aborted'));
					return;
				}
				// An EventSource cannot set a header: the main process adds
				// the launch's secret to its request ($lib/backend/secret).
				const es = new EventSource(url);
				let settled = false;
				const finish = (fn: () => void) => {
					if (settled) return;
					settled = true;
					es.close();
					// Served or not, the sources may keep something new
					// ($lib/availability/steps-kept).
					sourcesAsked();
					fn();
				};
				// Cancellation: abort during a streaming resolve closes
				// the EventSource and rejects. The signal is not aborted
				// yet here, so one listener covers it; `finish` is
				// idempotent.
				if (signal) {
					const onAbort = () => finish(() => reject(new Error('playStream: aborted')));
					signal.addEventListener('abort', onAbort, { once: true });
				}
				es.addEventListener('progress', (ev) => {
					try {
						onProgress(JSON.parse((ev as MessageEvent).data) as PlayProgress);
					} catch {
						// Ignore malformed progress payloads — overlay just
						// stops updating; the resolution still completes.
					}
				});
				es.addEventListener('done', (ev) => {
					try {
						const resp = JSON.parse((ev as MessageEvent).data) as CreateSessionResponse;
						// The player the session opens reads its guess's settle.
						noteGuessSettle(resp);
						finish(() => resolve(resp));
					} catch (e) {
						finish(() => reject(e));
					}
				});
				es.addEventListener('error', (ev) => {
					// Both `error` events emitted by the server (with data)
					// and EventSource transport errors land here. Carry the
					// parsed payload when present; otherwise surface a
					// generic error. Parsing happens outside `finish` so
					// a malformed payload doesn't strand the promise — the
					// throw used to fire after `settled = true` was set,
					// making the fall-through `finish()` a no-op.
					const data = (ev as MessageEvent).data;
					let payload: unknown;
					let parsed = false;
					if (typeof data === 'string' && data.length > 0) {
						try {
							payload = JSON.parse(data);
							parsed = true;
						} catch {
							/* fall through to generic error */
						}
					}
					finish(() => {
						if (parsed) reject(payload);
						else reject(new Error('Stream closed before resolution finished.'));
					});
				});
			})
	);
}

/** Wire payload for {@link downloadStream}. Mirrors PlayArgs but with
 *  an explicit `download_dir` chosen by the user via the folder picker.
 *  When omitted, the backend falls back to `paths::download_dir()`. */
export interface DownloadArgs {
	title: string;
	episode: string;
	mode: string;
	quality?: string;
	episode_count?: number;
	year?: number;
	/** Kitsu's subtype — same format-disproof signal
	 *  {@link PlayArgs.subtype} carries on the play path. */
	subtype?: string | null;
	alt_titles?: string[];
	kitsu_id?: string;
	download_dir?: string;
	/** Which version to download — {@link PlayArgs.version}. */
	version?: VersionKind;
	/** The captions choice remembered for the show in the download's
	 *  audio — {@link PlayArgs.caption} — which decides the subtitle
	 *  tracks a listing past the backend's cap keeps. */
	caption?: string;
}

/** SSE progress event body — one line of the download's progress
 *  stream. Not only tool output: the backend resolves the stream
 *  before either tool runs and reports that here too, and a range
 *  download adds a line per episode from the loop driving it. The
 *  renderer stores the latest line; the dock shows its translation when
 *  it is one of the backend's own reports, and nothing of a tool's
 *  output. */
export interface DownloadProgress {
	line: string;
}

/** SSE final event body — the directory the file landed in, suitable
 *  for the completion toast's "reveal in folder" intent. */
export interface DownloadResponse {
	dest_dir: string;
}

/** Streaming download. Same shape as {@link playStream}: opens an SSE
 *  connection to GET /api/download/stream, fires `onProgress` for every
 *  forwarded progress line, resolves with the destination dir on
 *  the `done` event, rejects on `error` or close-before-done. The
 *  `signal` lets callers cancel mid-download — closing the SSE drops
 *  the spawned downloader via Tokio's `kill_on_drop(true)`. */
export function downloadStream(
	args: DownloadArgs,
	onProgress: (p: DownloadProgress) => void,
	signal?: AbortSignal
): Promise<DownloadResponse> {
	if (typeof EventSource === 'undefined') {
		return Promise.reject(new Error('downloadStream: EventSource unavailable'));
	}
	const params = new URLSearchParams();
	params.set('title', args.title);
	params.set('episode', args.episode);
	params.set('mode', args.mode);
	if (args.quality) params.set('quality', args.quality);
	if (typeof args.episode_count === 'number')
		params.set('episode_count', String(args.episode_count));
	if (typeof args.year === 'number') params.set('year', String(args.year));
	if (args.subtype) params.set('subtype', args.subtype);
	if (args.alt_titles && args.alt_titles.length > 0)
		params.set('alt_titles', args.alt_titles.join('\n'));
	if (args.kitsu_id) params.set('kitsu_id', args.kitsu_id);
	if (args.download_dir) params.set('download_dir', args.download_dir);
	if (args.version) params.set('version', args.version);
	if (args.caption) params.set('caption', args.caption);
	params.set('locale', uiLocale());

	return url(`/api/download/stream?${params.toString()}`, 'download').then(
		(url) =>
			new Promise<DownloadResponse>((resolve, reject) => {
				// An EventSource cannot set a header: the main process adds
				// the launch's secret to its request ($lib/backend/secret).
				const es = new EventSource(url);
				let settled = false;
				const finish = (fn: () => void) => {
					if (settled) return;
					settled = true;
					es.close();
					// Served or not, the sources may keep something new
					// ($lib/availability/steps-kept).
					sourcesAsked();
					fn();
				};
				if (signal) {
					const onAbort = () => finish(() => reject(new Error('downloadStream: aborted')));
					if (signal.aborted) onAbort();
					else signal.addEventListener('abort', onAbort, { once: true });
				}
				es.addEventListener('progress', (ev) => {
					try {
						onProgress(JSON.parse((ev as MessageEvent).data) as DownloadProgress);
					} catch {
						// Malformed payloads only stall the dock, not the download.
					}
				});
				es.addEventListener('done', (ev) => {
					try {
						const resp = JSON.parse((ev as MessageEvent).data) as DownloadResponse;
						finish(() => resolve(resp));
					} catch (e) {
						finish(() => reject(e));
					}
				});
				es.addEventListener('error', (ev) => {
					const data = (ev as MessageEvent).data;
					let payload: unknown;
					let parsed = false;
					if (typeof data === 'string' && data.length > 0) {
						try {
							payload = JSON.parse(data);
							parsed = true;
						} catch {
							/* fall through */
						}
					}
					finish(() => {
						if (parsed) reject(payload);
						else reject(new Error('Download stream closed before completion.'));
					});
				});
			})
	);
}

/** Default destination directory the download confirm modal opens at.
 *  Returns null when neither $XDG_DOWNLOAD_DIR nor $HOME is available
 *  on the backend — the modal then asks the user to pick a path
 *  explicitly. */
export function downloadDefaultDir(opts: ReadOptions = {}): Promise<string | null> {
	return getJson<string | null>('/api/download/default-dir', opts);
}

/** Wire payload for {@link checkAvailability}. Same title/mode/alt
 *  shape PlayArgs uses so the detail page can pass through what it
 *  already gathered. `kitsu_id` keys the cache; `episode_count`
 *  feeds the picker's disambiguation. */
export interface AvailabilityArgs {
	title: string;
	mode: string;
	alt_titles?: string[];
	episode_count?: number;
	year?: number;
	kitsu_id?: string;
	/** Kitsu's subtype ("TV", "movie", "special", "OVA", "ONA") when
	 *  the surface has it. The probe applies the same format disproof
	 *  play and download use; without it a Movie/Special/OVA
	 *  collision caches the wrong candidate's availability and cap. */
	subtype?: string | null;
	/** Kitsu's airing status — one of "current", "finished",
	 *  "upcoming", "tba", "unreleased". Branches the positive cache
	 *  TTL: ongoing shows refresh in 24h, finished in 30d. Optional;
	 *  unknown status defaults to the short TTL. */
	status?: string;
	/** True for opportunistic probes nobody is waiting on (rail
	 *  fills, cache warms). The backend's scraper gate paces
	 *  background probes and skips them while its breaker is open;
	 *  interactive checks (detail-page CTA) omit it. */
	background?: boolean;
	/** Skip the cached count and ask the provider directly.
	 *
	 *  The stored count is a snapshot — 24h for an ongoing show — and
	 *  the provider catalogues episodes inside that window. A user clicking
	 *  a tile the stored count calls unavailable is asking something
	 *  the cache cannot answer, so replaying it back confirms the
	 *  tile's own claim without anyone having checked.
	 *
	 *  Only the read is skipped; the fresh result still replaces the
	 *  stale row for every other reader. Reserve for user-initiated
	 *  requests — it defeats the point of caching otherwise. */
	bypass_cache?: boolean;
}

/** Response from {@link checkAvailability}. `episode_count` is the
 *  highest INTEGER episode the provider has streamable in the requested
 *  mode — authoritative cap for the resume CTA, Download All, and
 *  episode-strip pagination. `extra_episodes` is the list of
 *  non-integer tags the provider lists (recap / special episodes —
 *  e.g. `["1061.5"]` for One Piece). The detail/play pages splice
 *  these into the episode strip at their numeric position so the
 *  user can navigate to them. */
export interface AvailabilityResponse {
	available: boolean;
	episode_count: number | null;
	extra_episodes: string[];
	/** True when `episode_count` came from the search hit rather than
	 *  the per-show detail fetch — the scraper gate refused the fetch,
	 *  or it failed. That number counts half episodes as whole ones, so
	 *  it can run high, and by an unbounded amount when a show carries
	 *  several. */
	episode_count_approximate: boolean;
	/** True when the scraper gate refused the detail fetch outright,
	 *  as opposed to the fetch being attempted and failing. Both leave
	 *  the count approximate; only this one means nobody asked, which
	 *  is why the cap retry does not spend an attempt on it. Absent
	 *  (false) otherwise. */
	gate_refused?: boolean;
	/** The source whose catalogue carries the show — the one that
	 *  answered `available` — as the backend names it. `null` on
	 *  negative rows and on rows from before the backend named it.
	 *  Read by nothing here: the renderer names no source. */
	provider: string | null;
	/** Present when the probe reached the provider and came back
	 *  without a settled verdict, naming why ({@link UnsettledReason}).
	 *  (A show found nowhere is the clean miss: settled, and kept.)
	 *  `available` is then false, the count is absent, and the backend
	 *  persisted nothing. For every reason but `'refused'` the false
	 *  means nothing; `'refused'` says the catalogue lists nothing
	 *  named for the show, and reads as it not being in the catalogue.
	 *  Read it through `$lib/availability/verdict`. Absent from every
	 *  settled answer. */
	unsettled?: UnsettledReason;
	/** The show's versions, in the provider's order, when its pick has
	 *  several; absent when it has one. */
	versions?: VersionInfo[];
}

/** Why an availability probe reached no verdict
 *  ({@link AvailabilityResponse.unsettled}). */
export type UnsettledReason =
	/** Every pool was refused on how its hits are named: the catalogue
	 *  lists nothing named for the show, and Play can only fail. */
	| 'refused'
	/** Dead listings, or a mode nobody answered for. */
	| 'unanswered'
	/** An absence answered past a provider a positive row remembers. */
	| 'past_affinity'
	/** A negative a positive row overtook while the probe was out. */
	| 'superseded';

/** "Is this title in the provider's catalog?" probe. The detail page hits
 *  this on mount so it can gate the Play + Download CTAs ahead of a
 *  click instead of letting the user discover the gap by clicking.
 *
 *  With the video sources switched on the backend answers an offer,
 *  which is read here as the answer the pages have always read, and
 *  may answer ahead of a source still being read: `opts.onRefill` is
 *  then handed the answer read once more when that reading lands
 *  (`$lib/availability/offered-check`). */
export function checkAvailability(
	args: AvailabilityArgs,
	opts: {
		signal?: AbortSignal;
		onRefill?: (answer: PageAvailability) => void;
		onRefillEnd?: () => void;
		/** Told when the request leaves the probes' limiter for the
		 *  backend, each time it does. */
		onSent?: () => void;
	} = {}
): Promise<PageAvailability> {
	const signal = opts.signal ?? probeScope.signal();
	return checkOffered(
		args,
		{ signal, onRefill: opts.onRefill, onRefillEnd: opts.onRefillEnd },
		{
			post: (a, s) => postAvailability(a, s, opts.onSent),
			waiter: refillWaiter,
			kinds: VERSION_KINDS
		}
	);
}

/** POST the check, in the probes' lane and under their limiter. */
function postAvailability(
	args: AvailabilityArgs,
	signal: AbortSignal,
	onSent?: () => void
): Promise<Served<AvailabilityResponse | ShowOffer>> {
	return probeLimiter.run(
		(s) => {
			onSent?.();
			return postJsonServed<AvailabilityResponse | ShowOffer>('/api/availability', args, {
				lane: 'probe',
				signal: s
			});
		},
		{ background: args.background === true, signal }
	);
}

/** Cached-only batch lookup. List views (home / search) call this
 *  before render to filter out cards whose availability is already
 *  cached as `false`. Missing entries in the `cached` map are titles
 *  whose availability is unknown — the caller renders them as-is.
 *
 *  `playable_episode_counts` carries the provider's truthful per-show
 *  episode cap (same value the detail page reads via inline
 *  checkAvailability). The home Continue Watching strip asks
 *  Continue's episode at that cap, so home and detail are answered the
 *  same "Continue" episode without home spawning its own probe per
 *  card.
 *  Absent for unavailable rows and pre-v2 legacy rows — call sites
 *  fall back to Kitsu's announced count in those cases. */
export interface AvailabilityBatchResponse {
	cached: Record<string, boolean>;
	playable_episode_counts: Record<string, number>;
}

/** Body of `/api/availability/batch`. */
export interface AvailabilityBatchBody {
	kitsu_ids: string[];
	mode: string;
}

export function availabilityBatch(
	kitsu_ids: string[],
	mode: string,
	opts: ReadOptions = {}
): Promise<AvailabilityBatchResponse> {
	const body: AvailabilityBatchBody = { kitsu_ids, mode };
	return postJson<AvailabilityBatchResponse>('/api/availability/batch', body, {
		signal: opts.signal
	});
}

/** Where each viewer asked about goes from where they stand, one
 *  answer per ask in order ($lib/availability/steps-book). The same in
 *  either way the app finds video, and it asks no provider. */
export function availabilitySteps(asks: StepsAsk[], opts: ReadOptions = {}): Promise<Steps[]> {
	const body: StepsAsks = { asks };
	return postJson<StepsAnswers>('/api/availability/steps', body, { signal: opts.signal }).then(
		(answers) => answers.steps
	);
}

/** What is known of the other audio of a show and an episode, read
 *  from what the check kept, asking no provider. */
export function availabilityOtherAudio(
	ask: OtherAudioAsk,
	opts: ReadOptions = {}
): Promise<OtherAudio> {
	return postJson<OtherAudio>('/api/availability/other-audio', ask, { signal: opts.signal });
}

/** Hands the backend a Continue strip's recorded Kitsu ids, in strip
 *  order, so it fills every card's stills and banner from AniList at
 *  once instead of card by card as each row becomes ready. Answers
 *  once the stills and banners are in; aborting `signal` (Home left)
 *  drops them, but with the video sources on not the shows' grouping
 *  reads once the backend has handed them on, which it does as soon as
 *  the shows' Kitsu mappings are read. */
export function continueWarm(
	kitsuIds: string[],
	opts: { signal?: AbortSignal } = {}
): Promise<void> {
	return postJson<unknown>('/api/continue/warm', { kitsu_ids: kitsuIds }, opts).then(
		() => undefined
	);
}

/** Hands the backend the Kitsu shows of the cards a page is about to
 *  check one at a time, so that, with the video sources on, it asks
 *  AniList together what each check reads on its own: which media
 *  record the show's MyAnimeList id. Answers once that is kept;
 *  aborting `signal` (the page left) drops it. The search page sends
 *  it for its cards, Home for its Continue rows matched by title. */
export function availabilitySeed(
	kitsuIds: string[],
	opts: { signal?: AbortSignal } = {}
): Promise<void> {
	return postJson<unknown>('/api/availability/seed', { kitsu_ids: kitsuIds }, opts).then(
		() => undefined
	);
}

/** Body of `/api/availability/warm`. */
export interface AvailabilityWarmBody {
	items: AvailabilityArgs[];
}

/** Fire-and-forget cache warmer. Hands the backend a list of titles
 *  to probe in the background; the cache is populated for the next
 *  list-view visit. List views never wait for the warm to finish. */
export function availabilityWarm(items: AvailabilityArgs[]): Promise<void> {
	const body: AvailabilityWarmBody = { items };
	return postJson<unknown>('/api/availability/warm', body).then(() => undefined);
}

/** Body of `/api/kitsu/search`. */
export interface KitsuSearchBody {
	query: string;
}

export function kitsuSearch(query: string, opts: ReadOptions = {}): Promise<KitsuAnimeRef[]> {
	const body: KitsuSearchBody = { query };
	return postJson<KitsuAnimeRef[]>('/api/kitsu/search', body, { signal: opts.signal });
}

/** One page of a Kitsu text search: its hits, and the offset the
 *  next page starts at (`null` on the last one). The offset counts
 *  Kitsu's own rows, so pass it back verbatim. */
export interface KitsuSearchPage {
	hits: KitsuAnimeRef[];
	next_offset: number | null;
}

/** The order a search's pages come in: Kitsu's ranking, newest
 *  first, or highest rated first. */
export type SearchOrder = 'relevance' | 'year' | 'rating';

export function kitsuSearchPage(
	query: string,
	offset: number,
	order: SearchOrder = 'relevance',
	opts: ReadOptions = {}
): Promise<KitsuSearchPage> {
	// Kitsu's ranking is the route's default, so a ranked request
	// carries no order.
	const body = order === 'relevance' ? { query, offset } : { query, offset, sort: order };
	return postJson<KitsuSearchPage>('/api/kitsu/search/page', body, { signal: opts.signal });
}

/** One show's detail. A page showing its banner passes `onRefill`: when
 *  AniList's banner was held back, the detail fetched once more after
 *  the retry lands is handed to it. */
export function kitsuAnimeDetail(
	id: string,
	opts: RefillOptions<KitsuAnimeRef> = {}
): Promise<KitsuAnimeRef> {
	const path = `/api/kitsu/anime/${encodeURIComponent(id)}`;
	return getJsonRefilled<KitsuAnimeRef>(path, path, opts);
}

/**
 * Look up an anime by its Kitsu slug. Returns `null` when no entry
 * matches. The picker uses this as a last-resort fallback when text
 * search misses a sequel — Kitsu's `filter[text]` drops Stone Ocean
 * Part 2 from its results entirely, but `filter[slug]` finds it.
 */
export function kitsuAnimeBySlug(
	slug: string,
	opts: ReadOptions = {}
): Promise<KitsuAnimeRef | null> {
	return getJson<KitsuAnimeRef | null>(
		`/api/kitsu/anime-by-slug/${encodeURIComponent(slug)}`,
		opts
	);
}

/** AniList-backed trending — recency-weighted (AniList's `trending`
 *  counts viewer activity over the past hour). Backend bridges each AniList entry to a Kitsu
 *  ref via /mappings, so the response shape matches Kitsu's own
 *  trending list. When AniList cannot answer, the backend serves
 *  the last list AniList gave, however stale, and Kitsu's own airing
 *  list only when it has none; the page still loads either way. */
export function kitsuTrendingAnilist(opts: ReadOptions = {}): Promise<KitsuAnimeRef[]> {
	return getJson<KitsuAnimeRef[]>('/api/kitsu/trending-anilist', opts);
}

/** What art of its own a trending show has for the home hero
 *  (backend/src/hero): AniList's banner, a slot of Kitsu's cover, or
 *  neither. */
export const HERO_ARTS = ['banner', 'cover', 'none'] as const;
export type HeroArt = (typeof HERO_ARTS)[number];
/** Why the hero's pick took a show. */
export const HERO_TAKEN_BECAUSE = ['art', 'airing_art', 'fill'] as const;
export type HeroTakenBecause = (typeof HERO_TAKEN_BECAUSE)[number];
/** Why the hero's pick passed a show over, leaving it to the row. */
export const HERO_SKIPPED_BECAUSE = ['repeat', 'not_airing', 'hero_full', 'no_art'] as const;
export type HeroSkippedBecause = (typeof HERO_SKIPPED_BECAUSE)[number];

/** What the pick did with one entry of the trending list. */
export type HeroVerdict =
	| { kind: 'taken'; slot: number; because: HeroTakenBecause }
	| { kind: 'skipped'; because: HeroSkippedBecause };

/** One entry of the trending list, as the hero's pick saw it. */
export interface HeroWalkStep {
	/** Its place in the list, 1 first. */
	rank: number;
	id: string;
	title: string;
	art: HeroArt;
	status: string | null;
	airing: boolean;
	/** Whether the airing preference decided it. */
	preference_applied: boolean;
	verdict: HeroVerdict;
}

/** The walk behind one hero pick: the entries read, in trending order,
 *  up to the one that settled the hero. */
export interface HeroWalk {
	airing_first: boolean;
	count: number;
	/** How many entries the list had; those past the last step are in
	 *  the row. */
	entries: number;
	steps: HeroWalkStep[];
}

/** The hero's shows and the row's, by id, and the walk that chose them. */
export interface HeroPick {
	hero: string[];
	row: string[];
	walk: HeroWalk;
}

/** The airing preference, as the Debug page shows it. */
export interface HeroFlagView {
	name: string;
	on: boolean;
	/** Where the launch's flags came from: `file`, `cache`, `defaults`,
	 *  `test` or `pending`. */
	origin: string;
}

/** The Debug page's view of the last hero pick. */
export interface HeroWalkView {
	flag: HeroFlagView;
	/** Null until Home has asked for a pick this session. */
	walk: HeroWalk | null;
}

/** The slots of Kitsu's cover the hero's pick reads. */
export interface HeroCoverSlots {
	large?: string | null;
	original?: string | null;
	small?: string | null;
}

/** One trending show, as much of it as the hero's pick reads. */
export interface HeroShow {
	id: string;
	title?: string;
	status?: string | null;
	anilist_banner?: string | null;
	cover_image?: HeroCoverSlots | null;
}

/** Body of `POST /api/home/hero`. */
export interface HeroPickBody {
	shows: HeroShow[];
}

/** The home hero's pick (backend/src/hero): the hero's shows and the
 *  row's, by id, from the trending shows Home kept after its
 *  availability filter, under the launch's airing preference. The
 *  backend keeps the walk for the Debug page. */
export function heroPick(body: HeroPickBody, opts: ReadOptions = {}): Promise<HeroPick> {
	return postJson<HeroPick>('/api/home/hero', body, opts);
}

/** The Debug page's view of the last hero pick: its walk, and the
 *  airing preference it ran under. */
export function heroWalk(opts: ReadOptions = {}): Promise<HeroWalkView> {
	return getJson<HeroWalkView>('/api/home/hero/walk', opts);
}

/** One declared flag, as the Debug page's flag overrides panel shows it
 *  (`GET /api/flags/overrides`, backend/src/api/flag_overrides.rs). Only
 *  a build with the backend's `flag-overrides` feature serves the
 *  route; a release answers 404. */
export interface FlagOverrideRow {
	name: string;
	/** Its value for this launch. */
	value: boolean;
	/** Where that came from: `override`, or what decided the launch
	 *  (`file`, `cache`, `defaults`, `test`). */
	origin: string;
	/** Its value for this launch without an override: what Default gives. */
	base: boolean;
	/** Where that came from. */
	base_origin: string;
	/** The override this launch applied, if any. */
	launch: boolean | null;
	/** The override saved for the next launch, if any. */
	saved: boolean | null;
}

/** The panel's view: every declared flag. */
export interface FlagOverridesView {
	flags: FlagOverrideRow[];
}

/** Every declared flag with its overrides. Rejects with a 404 in a build
 *  without them. */
export function flagOverrides(opts: ReadOptions = {}): Promise<FlagOverridesView> {
	return getJson<FlagOverridesView>('/api/flags/overrides', opts);
}

/** Where a session's stream came from (`GET /api/play/source`,
 *  backend/src/api/play_source.rs): the site that served the play, the
 *  server its listing named, and the host of the player page when it is
 *  another site's. */
export interface PlayOrigin {
	site: string;
	server?: string;
	host?: string;
}

/** What the player's source label reads of its session: the origin,
 *  `null` when the play could not say, and the audio the session plays.
 *  Only a build with the backend's `flag-overrides` feature serves the
 *  route; a release answers 404, as for a session the backend does not
 *  hold. */
export interface PlaySource {
	origin: PlayOrigin | null;
	audio: 'sub' | 'dub' | null;
}

/** Where session `session`'s stream came from. Rejects with a 404 in a
 *  build without the route. */
export function playSource(session: string, opts: ReadOptions = {}): Promise<PlaySource> {
	return getJson<PlaySource>(`/api/play/source?session=${encodeURIComponent(session)}`, opts);
}

/** Save flag `name`'s override for the next launch: on, off, or `null`
 *  for none. Answers with the view as it now stands. */
export function setFlagOverride(name: string, value: boolean | null): Promise<FlagOverridesView> {
	return putJson<FlagOverridesView>(`/api/flags/overrides/${encodeURIComponent(name)}`, { value });
}

/** A feature tip's tool (backend/src/onboarding): one balloon, a short
 *  sequence, or a balloon on a feature's entry point that offers its
 *  walkthrough. */
export const ONBOARDING_KINDS = ['single', 'sequence', 'entry'] as const;
export type OnboardingKind = (typeof ONBOARDING_KINDS)[number];
/** The page a tip's places are on; `any` for the app's own chrome. */
export const ONBOARDING_SURFACES = [
	'home',
	'show',
	'franchise',
	'settings',
	'play',
	'any'
] as const;
export type OnboardingSurface = (typeof ONBOARDING_SURFACES)[number];
/** When a tip may show: when its place is reached and still, or in the
 *  player while a stream loads. */
export const ONBOARDING_MOMENTS = ['arrive', 'stream-load'] as const;
export type OnboardingMoment = (typeof ONBOARDING_MOMENTS)[number];

/** An entry tip's walkthrough: the on-demand sequence it runs, on its
 *  own page. Its words are named after its id. */
export interface OnboardingHowTo {
	id: string;
	surface: OnboardingSurface;
	places: string[];
}

/** A tip offered to this install. Ids and places only: each step's
 *  words are the renderer's, named after the tip and the step. */
export interface OnboardingTip {
	id: string;
	kind: OnboardingKind;
	surface: OnboardingSurface;
	moment: OnboardingMoment;
	/** The release that shipped its feature. */
	since: string;
	/** The `data-onboard` ids its steps point at, in step order. */
	places: string[];
	how_to: OnboardingHowTo | null;
	/** Not seen yet: shown when its moment comes. */
	pending: boolean;
}

/** The tips offered at the running release, seen or not, in the
 *  order they are offered. */
export interface OnboardingView {
	version: string;
	tips: OnboardingTip[];
}

/** A declared tip with this install's state, for the Debug page. */
export interface OnboardingDebugTip {
	id: string;
	kind: OnboardingKind;
	surface: OnboardingSurface;
	moment: OnboardingMoment;
	since: string;
	/** The end it declares, if any. */
	until: string | null;
	/** This install's window, null when it is not offered at all (on
	 *  demand, or its flag off): where it opens and the first release
	 *  past it. */
	opens: string | null;
	ends: string | null;
	flag: string | null;
	flag_on: boolean;
	/** The release of the first launch its flag was on in. */
	flag_on_since: string | null;
	/** Run only when asked for: never offered, never marked seen. */
	on_demand: boolean;
	offered: boolean;
	seen: boolean;
	pending: boolean;
	places: string[];
	how_to: OnboardingHowTo | null;
}

/** The Debug page's list of every declared tip. */
export interface OnboardingDebugView {
	version: string;
	/** The release a first-ever install started on; null for an update. */
	installed_in: string | null;
	tips: OnboardingDebugTip[];
}

/** Body of `POST /api/onboarding/seen`. */
export interface OnboardingSeenBody {
	id: string;
}

/** Body of `PUT /api/onboarding/debug/seen`. */
export interface OnboardingDebugSeenBody {
	id: string;
	seen: boolean;
}

/** The feature tips offered to this install at the running release. */
export function onboardingTips(opts: ReadOptions = {}): Promise<OnboardingView> {
	return getJson<OnboardingView>('/api/onboarding', opts);
}

/** A tip was closed, by any route: it is never pending again. */
export function onboardingSeen(id: string): Promise<void> {
	const body: OnboardingSeenBody = { id };
	return postJson<void>('/api/onboarding/seen', body);
}

/** Every declared tip with this install's state, for the Debug page. */
export function onboardingDebug(opts: ReadOptions = {}): Promise<OnboardingDebugView> {
	return getJson<OnboardingDebugView>('/api/onboarding/debug', opts);
}

/** The Debug page's seen toggle. */
export function onboardingDebugSeen(id: string, seen: boolean): Promise<void> {
	const body: OnboardingDebugSeenBody = { id, seen };
	return putJson<void>('/api/onboarding/debug/seen', body);
}

/** Body of `/api/kitsu/by-mal-ids`. */
export interface KitsuByMalIdsBody {
	mal_ids: number[];
}

/** Bridge a batch of MAL ids to Kitsu refs in one round-trip.
 *  Order is preserved; ids Kitsu can't map drop out of the response,
 *  and a Kitsu show two ids lead to is listed once, at the first.
 *  Used by the home Watch Later rail to render the merged
 *  Plan-to-Watch list with Kitsu metadata + availability filtering
 *  matching the rest of the home. Empty input → empty
 *  output (no round-trip needed).
 *
 *  Like every API request it carries the launch's secret
 *  ($lib/backend/secret), which this route's handler checks as well
 *  as the API's gate. The backend also enforces
 *  a 500-id batch cap server-side; this client doesn't pre-truncate
 *  so callers see a 4xx if they're pushing past the limit. */
export async function kitsuByMalIds(
	malIds: number[],
	opts: ReadOptions = {}
): Promise<KitsuAnimeRef[]> {
	if (malIds.length === 0) return [];
	const body: KitsuByMalIdsBody = { mal_ids: malIds };
	const init: RequestInit = {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	};
	if (opts.signal) init.signal = opts.signal;
	const resp = await fetch(await url('/api/kitsu/by-mal-ids'), withSecretHeader(init));
	return expect2xx<KitsuAnimeRef[]>(resp);
}

/** One skip interval for the embedded player's Skip OP / Skip
 *  Outro button. Times are seconds (sub-second precision). */
export interface SkipInterval {
	/** `"op"` | `"ed"` | `"mixed-op"` | `"mixed-ed"` | `"recap"`. */
	skip_type: string;
	start_time: number;
	end_time: number;
}

/** Aniskip skip-times lookup. Player calls this on
 *  `loadedmetadata`, passing the video's duration in seconds.
 *  Returns an empty array when Kitsu has no MAL mapping for the
 *  show or aniskip has no skip times catalogued — both are
 *  normal, the player just doesn't render the button. */
export function aniskipGet(
	kitsuId: string,
	episode: string,
	episodeLength: number,
	opts: ReadOptions = {}
): Promise<SkipInterval[]> {
	const qs = new URLSearchParams({ episode_length: String(episodeLength) });
	return getJson<SkipInterval[]>(
		`/api/aniskip/${encodeURIComponent(kitsuId)}/${encodeURIComponent(episode)}?${qs.toString()}`,
		opts
	);
}

/** Mirror of the backend's `meta::anilist_airing::AiringStatus`. All-null =
 *  unknown airing data — the detail page must not gate episode tiles
 *  on it (see $lib/detail/episode-airing). */
export interface AiringStatus {
	/** Episodes aired so far; null = unknown (never gate on unknown). */
	aired: number | null;
	/** Number of the next episode to air, when scheduled. */
	next_episode: number | null;
	/** Epoch seconds of the next airing, when scheduled. */
	next_airing_at: number | null;
	/** Published future schedule (episode number → air time). Weekly
	 *  shows publish a few weeks ahead; empty when none is published. */
	upcoming: UpcomingEpisode[];
}

/** One future schedule row: episode number + its air time. */
export interface UpcomingEpisode {
	/** Episode number as AniList counts it (regular episodes only). */
	episode: number;
	/** Epoch seconds of this episode's scheduled airing. */
	airing_at: number;
}

/** Airing schedule for a show — how many episodes are actually out
 *  and when the next one lands. Detail page fetches it for airing
 *  shows to grey out unaired tiles. */
export function airingGet(
	kitsuId: string,
	opts: { refresh?: boolean } & ReadOptions = {}
): Promise<AiringStatus> {
	// `refresh` skips the cached row — only a click on an unaired tile
	// sends it. `=true`, not `=1`: the backend parses a Rust bool.
	const qs = opts.refresh ? '?refresh=true' : '';
	return getJson<AiringStatus>(`/api/kitsu/airing/${encodeURIComponent(kitsuId)}${qs}`, {
		signal: opts.signal
	});
}

/** One entry of a franchise, as `GET /api/kitsu/franchise/:id`
 *  serves it (backend `meta::kitsu::FranchiseEntry`). */
export interface FranchiseEntry {
	id: string;
	/** Kitsu's canonical title. */
	title: string;
	/** Kitsu's subtype as served (`TV`, `movie`, `OVA`, `ONA`,
	 *  `special`, …), or null when Kitsu has none. */
	subtype: string | null;
	/** `YYYY-MM-DD`, or null. */
	start: string | null;
	episodes: number | null;
	status: string | null;
	/** The poster's medium size, else small, else the original. */
	poster: string | null;
	/** The cover's large size, else the original. */
	cover: string | null;
}

/** The franchise around an anime (backend
 *  `commands::franchise_walk::Franchise`). Every list but `entries` is
 *  sorted by start (unknown last), then numeric id; an id appears in
 *  one list at most. The backend's walk decides the name; ordering,
 *  positions and layout are the frontend's to compute. */
export interface Franchise {
	/** The id asked about. */
	anchor: string;
	/** The franchise's name: the title of the main story's first series
	 *  by start, else of its first entry, without Kitsu's format suffix
	 *  where nothing else in the franchise would then read the same. */
	name: string;
	/** The main-story entry the name comes from: the franchise page's
	 *  artwork and the front card of the strip's poster stack. */
	name_from: string;
	/** The main story: start order, then numeric id. The anchor is
	 *  among them unless it is a side story, or an entry the main story
	 *  leaves out, listed around it (and then, mostly, on its `chain`). */
	entries: FranchiseEntry[];
	/** Prequel → sequel pairs between two run members. */
	links: [string, string][];
	/** Other versions of the run's entries. */
	versions: FranchiseEntry[];
	/** Films around the run. */
	films: FranchiseEntry[];
	/** Side stories, spin-offs and the rest around the run. */
	sides: FranchiseEntry[];
	/** Recaps. */
	recaps: FranchiseEntry[];
	/** A side-story anchor outside any run → its parent stories in the
	 *  run, or, where the main story leaves them all out, in its
	 *  `chain`, in start order. Empty otherwise. */
	parents: Record<string, string[]>;
	/** False when the walk stopped at its bound or a listing was cut
	 *  short. */
	complete: boolean;
	/** The page's own chain, when the main story leaves the page out,
	 *  or the chain a side story whose parents it leaves out is drawn on
	 *  (its earliest parent's); absent otherwise. */
	chain?: FranchiseChain;
}

/** A chain outside the main story (backend
 *  `commands::franchise_walk::Chain`): the franchise's entries outside
 *  it joined by prequel and sequel links to the page (or, for a side
 *  story, to its parent), and the main-story titles one of them is
 *  linked to, its seams. */
export interface FranchiseChain {
	/** Its own titles and its seams: start order, then numeric id. */
	entries: FranchiseEntry[];
	/** Prequel → sequel pairs between two of its entries. */
	links: [string, string][];
	/** The ids of `entries` that are main-story titles. */
	seams: string[];
}

/** What the show page will draw once the franchise walk answers, as
 *  the show's own relation listing (and, where needed, the show's
 *  detail and the walk's parent check) foretells it (backend
 *  `commands::franchise_walk::first_hop`): the watch-order strip, the
 *  franchise link alone, or nothing. Only `strip` can turn out wrong. */
export type FirstHop = 'strip' | 'link' | 'none';

/** `GET /api/kitsu/franchise/:id/first-hop`'s answer. */
export interface FirstHopAnswer {
	signal: FirstHop;
}

/** The first hop of `kitsuId`'s franchise walk, read through the
 *  walk's own reads and caches so the two never disagree on the data.
 *  It waits on Kitsu as the walk does, so the page that asked passes
 *  `signal` and cancels it when the viewer leaves. */
export async function kitsuFranchiseFirstHop(
	kitsuId: string,
	opts: ReadOptions = {}
): Promise<FirstHop> {
	const { signal } = await getJson<FirstHopAnswer>(
		`/api/kitsu/franchise/${encodeURIComponent(kitsuId)}/first-hop`,
		{ ...opts, lane: 'franchise' }
	);
	return signal;
}

// — The watch order (backend `crate::watch_order::wire`) ——————————————
//
// Every decision the watch-order surfaces draw — order, numbering,
// grouping, progress, what follows a finale, Continue's hand-off — is
// the backend's (AGENTS §14). These are its answers; the renderer words
// and draws them.

/** The order setting's two values (backend `WatchOrder`). */
export type WatchOrder = 'linked' | 'released';

/** An entry's progress as a card reads it. */
export type ProgressView =
	| { kind: 'none' }
	| { kind: 'watched' }
	| { kind: 'partway'; episode: number; total: number | null };

/** An entry as a watch-order card shows it: the franchise entry, whether
 *  it has aired on the viewer's day, and its progress. */
export interface ViewEntry extends FranchiseEntry {
	unaired: boolean;
	progress: ProgressView;
}

/** Whether the strip shows a run member or a side story beside the run. */
export type StripKind = 'run' | 'side';

/** A main-story title beside a chain's own: the one it comes from, or
 *  the one it leads into. */
export type Seam = 'from' | 'into';

/** What the strip's centre says about the entry's place. */
export type StripCaption =
	| { kind: 'position'; position: number; total: number }
	| { kind: 'numeral'; position: number }
	| { kind: 'partial' }
	| { kind: 'side' }
	| { kind: 'film' }
	| { kind: 'cycle'; count: number }
	| { kind: 'branch' }
	| { kind: 'alone' };

/** "05 of 09" in the masthead eyebrow. */
export interface Eyebrow {
	position: number;
	total: number;
}

/** Where a strip column holds a main-story title the chain meets, alone. */
export interface StripSeams {
	before: Seam | null;
	after: Seam | null;
}

/** The counts behind the "Whole franchise" control, and up to three
 *  entries with a poster to fan out, the front entry first. */
export interface FranchiseSummary {
	total: number;
	main: number;
	/** Films and other versions. */
	films: number;
	sides: number;
	recaps: number;
	posters: FranchiseEntry[];
}

/** The poster stack that links to the franchise page. */
export interface WatchOrderStack {
	/** The main-story entry it is fronted by. */
	front: string;
	/** The franchise's name, which the page the stack opens is titled
	 *  with: its placeholder sets it while the page's answer is read
	 *  ($lib/watch-order/franchise-preview). */
	name: string;
	summary: FranchiseSummary;
}

/** The entry the viewer is part-way through. */
export interface WatchingView {
	entry: ViewEntry;
	episode: number;
}

/** The show page's strip. */
export interface StripWire {
	kind: StripKind;
	caption: StripCaption;
	/** Only where the run is one line. */
	eyebrow: Eyebrow | null;
	/** False for a franchise read in part: counts may be short. */
	complete: boolean;
	/** The page is outside the main story, drawn on a chain. */
	outside: boolean;
	seams: StripSeams;
	before: ViewEntry[];
	after: ViewEntry[];
	/** The entry being watched, when no tile shows it. */
	watching: WatchingView | null;
	/** The link to the franchise page, stacked from the main story. */
	stack: WatchOrderStack;
	/** Ids "Similar titles" leaves out: the rest of the franchise. */
	similar_hidden: string[];
}

/** The franchise link a show page shows on its own, with no strip. */
export interface LinkWire {
	stack: WatchOrderStack;
	complete: boolean;
	similar_hidden: string[];
}

/** `POST /api/watch-order/:id/show`'s answer. */
export interface ShowView {
	order: WatchOrder;
	strip: StripWire | null;
	link: LinkWire | null;
	/** Whether the history rows were read: false where they could not
	 *  be, and the answer carries no progress for that reason. A page
	 *  reading again after a history link keeps what it drew. */
	history: boolean;
}

/** One title of the franchise page's main story. */
export interface RowWire {
	entry: ViewEntry;
	/** The oversized numeral, on numbered stretches only. */
	position: number | null;
	/** Share watched, 0–1, for the progress line. */
	share: number;
	/** The title this one leads into, where it only leads into another. */
	leads_into: string | null;
	/** The title the page was opened from. */
	here: boolean;
}

/** One part of the franchise page's main story. */
export type SectionWire =
	| { kind: 'line'; rows: RowWire[]; unplaced: boolean }
	| { kind: 'ways'; ways: RowWire[][] }
	| { kind: 'group'; rows: RowWire[] };

/** Where Resume goes. */
export interface ResumeWire {
	entry: ViewEntry;
	episode: number;
	/** Its number, for a franchise read whole. */
	position: number | null;
}

/** A title the franchise page's trail links back to. */
export interface TitleRef {
	id: string;
	title: string;
}

/**
 * A show's artwork as a hero banner is picked from it ($lib/hero): the
 * fields a show's detail carries, under the same names.
 */
export interface Artwork {
	/** AniList's banner for the show, when the app holds one. */
	anilist_banner?: string;
	cover_image: KitsuCoverImage | null;
	poster_image: KitsuPosterImage | null;
}

/** The franchise page. */
export interface FranchiseWire {
	name: string;
	/** The title the name comes from: the masthead's artwork and accent. */
	art: FranchiseEntry;
	/**
	 * That title's artwork, for the hero band: what the app already
	 * holds of it, the show's stored detail before the franchise's own
	 * reads. Where no detail is held and none of the rest is wide (no
	 * Kitsu cover, no banner), the backend reads the title's detail,
	 * the read the title's own page makes, and waits for it a second
	 * and a half at most before answering. A read slower than that
	 * leaves this the poster and stores what it finds for the page's
	 * next opening. The page is not told when that read ends, and a
	 * read it makes again while on screen keeps the artwork it drew
	 * (`$lib/watch-order/franchise-page`).
	 */
	hero: Artwork;
	/** Every title the page lists; null for a franchise read in part. */
	total: number | null;
	/** The franchise is the show alone, from a read whole. */
	alone: boolean;
	resume: ResumeWire | null;
	/** Where "Start from the beginning" goes. */
	start: ViewEntry | null;
	sections: SectionWire[];
	versions: FranchiseEntry[];
	films: FranchiseEntry[];
	sides: FranchiseEntry[];
	recaps: FranchiseEntry[];
	/** How many recaps the heading counts: null for a read in part. */
	recap_count: number | null;
	/** The franchise read stopped early. */
	partial: boolean;
	/** The title the page was opened from, where the page lists it. */
	opened_from: TitleRef | null;
}

/** `POST /api/watch-order/:id/franchise`'s answer. */
export interface FranchiseView {
	order: WatchOrder;
	page: FranchiseWire | null;
	/** Whether the history rows were read: false where they could not
	 *  be, and the answer carries no progress for that reason. A page
	 *  reading again after a history link keeps what it drew. */
	history: boolean;
}

/** What follows a finale, its entries as the card shows them. */
export type NextWire =
	| { kind: 'one'; entry: ViewEntry }
	| { kind: 'unaired'; entry: ViewEntry }
	| { kind: 'choices'; entries: ViewEntry[] };

/** The card at the last title of a chain that leads nowhere: the
 *  franchise page, by its name, fronted by the entry the name comes from. */
export interface ChainEndCard {
	name: string;
	/** The id the franchise page is opened for. */
	id: string;
	front: string;
	summary: FranchiseSummary;
}

/** The one card the player shows at a finale. */
export type UpNextWire =
	| { kind: 'entry'; card: NextWire }
	| { kind: 'franchise'; card: ChainEndCard };

/** `POST /api/watch-order/:id/up-next`'s answer. */
export interface UpNextView {
	card: UpNextWire | null;
	/** Whether the history rows were read: false where they could not
	 *  be, and the answer carries no progress for that reason. A page
	 *  reading again after a history link keeps what it drew. */
	history: boolean;
}

/** A Continue card moved on: the entry played through, and the one after it. */
export interface Handoff {
	finished: FranchiseEntry;
	next: FranchiseEntry;
}

/** `POST /api/watch-order/:id/handoff`'s answer. */
export interface HandoffAnswer {
	handoff: Handoff | null;
}

/** What a Continue row's Kitsu match says about the entry it plays. */
export interface HandoffMatch {
	id: string;
	status?: string | null;
	episode_count?: number | null;
	/** Kitsu's subtype: with the count and status, whether the player
	 *  treats the entry as a single video. */
	subtype?: string | null;
}

/** One Continue row as the hand-off's ask reads it. */
export interface AskRow {
	row_id: string;
	matched?: HandoffMatch | null;
	ep_no: string;
	/** The availability probe's episode count, once it answers. */
	playable_count?: number | null;
	/** The player kept a resume position for the row's last episode. */
	left_part_way?: boolean;
}

/** A history row as the played set reads it. */
export interface PlayedRow {
	id: string;
	kitsu_id?: string | null;
}

/** `POST /api/watch-order/rail`'s body: what Home has read so far. */
export interface RailRequest {
	rows: AskRow[];
	history: PlayedRow[];
	/** Each history row's match id, or null for a row matched to nothing;
	 *  a row still being matched is absent. */
	matches: Record<string, string | null>;
	/** The hand-offs read so far, by the Kitsu id that asked. */
	series: Record<string, Handoff | null>;
}

/** Home's rail: which ids to read a hand-off for, and the hand-offs shown. */
export interface RailView {
	asks: Record<string, string | null>;
	handoffs: Record<string, Handoff>;
}

/** `{ today }` for the watch-order reads. */
export interface WatchOrderDayBody {
	/** The viewer's local day, `YYYY-MM-DD`. */
	today: string;
}

/** `{ today, episode }` for the player's Up next read. */
export interface WatchOrderUpNextBody extends WatchOrderDayBody {
	episode: number;
}

const watchOrderPath = (kitsuId: string, what: string) =>
	`/api/watch-order/${encodeURIComponent(kitsuId)}/${what}`;

/** What the show page draws from the watch order. The backend walks the
 *  franchise while the response is open, so it goes on the franchise
 *  lane and the page cancels it with `signal` when it goes. */
export function watchOrderShow(
	kitsuId: string,
	body: WatchOrderDayBody,
	opts: ReadOptions = {}
): Promise<ShowView> {
	return postJson<ShowView>(watchOrderPath(kitsuId, 'show'), body, { ...opts, lane: 'franchise' });
}

/** What the franchise page draws, on the franchise lane. */
export function watchOrderFranchise(
	kitsuId: string,
	body: WatchOrderDayBody,
	opts: ReadOptions = {}
): Promise<FranchiseView> {
	return postJson<FranchiseView>(watchOrderPath(kitsuId, 'franchise'), body, {
		...opts,
		lane: 'franchise'
	});
}

/** The player's Up next card for `episode`, on the franchise lane. */
export function watchOrderUpNext(
	kitsuId: string,
	body: WatchOrderUpNextBody,
	opts: ReadOptions = {}
): Promise<UpNextView> {
	return postJson<UpNextView>(watchOrderPath(kitsuId, 'up-next'), body, {
		...opts,
		lane: 'franchise'
	});
}

/** A Continue row's hand-off from `kitsuId`, on the franchise lane. */
export async function watchOrderHandoff(
	kitsuId: string,
	body: WatchOrderDayBody,
	opts: ReadOptions = {}
): Promise<Handoff | null> {
	const answer = await postJson<HandoffAnswer>(watchOrderPath(kitsuId, 'handoff'), body, {
		...opts,
		lane: 'franchise'
	});
	return answer.handoff;
}

/** Home's rail over what it has read so far. Pure on the backend's
 *  side: no walk, so it goes on the API lane. */
export function watchOrderRail(body: RailRequest, opts: ReadOptions = {}): Promise<RailView> {
	return postJson<RailView>('/api/watch-order/rail', body, opts);
}

export function kitsuTopRated(opts: ReadOptions = {}): Promise<KitsuAnimeRef[]> {
	return getJson<KitsuAnimeRef[]>('/api/kitsu/top-rated', opts);
}

/** One page of a show's episodes. A page showing their stills passes
 *  `onRefill`: when AniList's thumbnails were held back, the page
 *  fetched once more after the retry lands is handed to it. */
export function kitsuEpisodes(
	animeId: string,
	page: number = 1,
	opts: { refresh?: boolean } & RefillOptions<KitsuEpisode[]> = {}
): Promise<KitsuEpisode[]> {
	const base = `/api/kitsu/episodes/${encodeURIComponent(animeId)}`;
	const qs = new URLSearchParams({ page: String(page) });
	// The refetch reads the page the first read cached.
	const refetchPath = `${base}?${qs.toString()}`;
	// Same contract as `airingGet`'s refresh: past the cached page.
	if (opts.refresh) qs.set('refresh', 'true');
	return getJsonRefilled<KitsuEpisode[]>(`${base}?${qs.toString()}`, refetchPath, opts);
}

/**
 * Read the cached `(title, cour) → kitsu_id` mapping for a Continue
 * Watching row. Returns `null` on miss; caller should fall through to
 * a fresh `kitsuSearch` + `pickKitsuMatch` and `kitsuTitleMatchPut`
 * the resolved id back. The backend stores this under TITLE_MATCH_TTL
 * (30 days) — the title→id mapping rarely changes.
 */
export function kitsuTitleMatchGet(
	title: string,
	cour: number,
	showId: string,
	year: number | null = null,
	opts: ReadOptions = {}
): Promise<string | null> {
	// The row the title is from: whose title it is, the backend reads
	// from the row's key.
	const qs = new URLSearchParams({ title, cour: String(cour), show_id: showId });
	// A row that names a year keeps its guess apart from a row titled
	// alike that names another.
	if (year !== null) qs.set('year', String(year));
	return getJson<string | null>(`/api/title-match?${qs.toString()}`, opts);
}

/** Body of `PUT /api/title-match`. */
export interface TitleMatchBody {
	title: string;
	cour: number;
	kitsu_id: string;
	/** The history row the title is from, by its key. */
	show_id?: string;
	year?: number;
	decided?: TitleMatchDecided;
}

/** Which window decided a title match, and where it falls among that
 *  window's decisions: `by` names the window while it lives, and `n`
 *  grows with each match it decides. */
export interface TitleMatchDecided {
	by: string;
	n: number;
}

/**
 * Persist a `(title, cour) → kitsu_id` mapping resolved by the
 * frontend picker. Idempotent — re-puts overwrite any prior value.
 * The backend stores it only while a history row carries the title on
 * the source of the row `showId` (read from its key): a row removed
 * while its search was out leaves nothing to match, and the call still
 * succeeds. A match that names its decision is not stored where the
 * same window took a newer decision in the same place, and the call
 * succeeds all the same.
 */
export function kitsuTitleMatchPut(
	title: string,
	cour: number,
	kitsuId: string,
	showId: string,
	year: number | null = null,
	decided: TitleMatchDecided | null = null
): Promise<void> {
	const body: TitleMatchBody = { title, cour, kitsu_id: kitsuId, show_id: showId };
	if (year !== null) body.year = year;
	if (decided !== null) body.decided = decided;
	return putJson<void>('/api/title-match', body);
}

/**
 * Reverse-direction mapping: given a provider show_id (from
 * history column 2), look up the kitsu_id the user previously
 * played it as. Returns `null` on miss. The mapping is recorded by
 * the backend during `mark-watched` whenever the frontend supplies
 * `kitsu_id` in PlayArgs — so any past click on `/anime/[id]/play`
 * has already populated it.
 *
 * Continue Watching's resolver hits this BEFORE the legacy title-
 * match path because the provider's catalog has typos (e.g. "Nato:
 * Shippuuden" for Naruto Shippuuden) that Kitsu's text search
 * can't recover from. Show_id is unambiguous; the title isn't.
 */
export function allmangaKitsuMapGet(
	showId: string,
	opts: ReadOptions = {}
): Promise<string | null> {
	return getJson<string | null>(`/api/allmanga-kitsu-map/${encodeURIComponent(showId)}`, opts);
}

/**
 * The Kitsu id of the show's reverse mapping when a play stored it,
 * rather than a resolve that guessed; null otherwise. Continue
 * Watching keeps a played mapping when only the provider's title
 * doubts it. The mapping can change after a caller read it, so the
 * answer vouches only for the id it names.
 */
export function allmangaKitsuMapPlayed(
	showId: string,
	opts: ReadOptions = {}
): Promise<string | null> {
	return getJson<string | null>(
		`/api/allmanga-kitsu-map/${encodeURIComponent(showId)}/played`,
		opts
	);
}

/**
 * Evict a single `provider show_id → kitsu_id` reverse-mapping row.
 *
 * Fired by `resolveKitsuMatch` step 0 when the mapping is bound to a
 * music entry, which no play or resolve stores now (search never offers
 * a music video), so such a mapping is never a show the app played.
 * Dropping it lets subsequent lookups re-resolve and the next
 * successful play rewrite the mapping correctly. A binding step 0
 * merely doubts is passed over and kept.
 *
 * `kitsuId` names the id the caller judged: the row goes only while it
 * is still that one, so a mapping a play stored after the caller read
 * it stays. Without it, whatever mapping stands goes.
 */
export function allmangaKitsuMapDelete(showId: string, kitsuId?: string): Promise<void> {
	const query = kitsuId === undefined ? '' : `?${new URLSearchParams({ kitsu_id: kitsuId })}`;
	return deleteJson<void>(`/api/allmanga-kitsu-map/${encodeURIComponent(showId)}${query}`);
}

/**
 * Resolve a history row's show id to its full Kitsu entry: the stored
 * reverse mapping first, then — when the id is a provider slug — a
 * Kitsu text search built from the slug's own words. An id from the
 * retired provider has neither, and resolves only if something already
 * mapped it. Returns null when no Kitsu match is found OR when the
 * upstream HTTP fails.
 *
 * Use this as the LAST step in the Continue Watching resolver, when
 * the reverse cache and the title-search both yield nothing — e.g.
 * fresh-from-cache-clear renders where the provider's stub `name`
 * (`"1P"` for One Piece, `"Nato: Shippuuden"` for Naruto Shippuuden)
 * has no Kitsu text-search hit. The backend persists the resolved
 * mapping into the reverse cache so subsequent calls short-circuit —
 * while a history row still carries the show id, and not over a
 * mapping a play stored; the entry is returned either way.
 */
export function kitsuResolveAllmangaShowId(
	showId: string,
	bypassCache = false,
	opts: ReadOptions = {}
): Promise<KitsuAnimeRef | null> {
	// bypassCache: the resolver already read + rejected the reverse-cache row, so
	// tell the backend to skip its fast path and re-resolve from the show id —
	// otherwise it hands back the very id the caller just rejected.
	// `=true`/`=false`, not `=1`: the backend deserializes this into a Rust bool
	// and axum's query parser rejects "1" (400), which would silently null the
	// stub fallback.
	const qs = bypassCache ? '?bypass_cache=true' : '';
	return getJson<KitsuAnimeRef | null>(
		`/api/kitsu/resolve-allmanga/${encodeURIComponent(showId)}${qs}`,
		opts
	);
}

/** Body of `/api/history/guess/ruled-out`. */
export interface GuessRuledOutBody {
	key: string;
	title: string;
	episode: number;
	hits: KitsuAnimeRef[];
	search: boolean;
}

/**
 * The ids of the `hits` a Continue row's guess may not take: the
 * backend reads the row's search title, the episode it reached and its
 * show key against each hit (`backend/src/commands/continue_guess.rs`).
 * The call itself asks nothing of Kitsu or the provider; the hits are
 * the ones the row's own search or slug lookup returned, or its stored
 * match. `search` says the hits are the title search's whole answer,
 * which the backend may refute as a whole; a lone hit is judged alone.
 */
export function kitsuGuessRuledOut(
	title: string,
	episode: number,
	hits: KitsuAnimeRef[],
	key: string,
	search: boolean,
	opts: ReadOptions = {}
): Promise<string[]> {
	const body: GuessRuledOutBody = { key, title, episode, hits, search };
	return postJson<string[]>('/api/history/guess/ruled-out', body, { signal: opts.signal });
}

/**
 * Per-show last-watched millis-since-epoch map. Populated by the
 * backend's `mark-watched` handler whenever the user clicks an
 * episode; a play that never reaches it leaves no stamp. Drives the home
 * page Continue Watching sort: stamped rows on top (most recent
 * first), unstamped rows at the bottom in original file order.
 */
export function watchedAtAll(opts: ReadOptions = {}): Promise<Record<string, number>> {
	return getJson<Record<string, number>>('/api/watched-at', opts);
}

export function settingsGet(opts: ReadOptions = {}): Promise<Config> {
	return getJson<Config>('/api/settings', opts);
}

export function settingsPut(cfg: Config): Promise<void> {
	return putJson<void>('/api/settings', cfg);
}

/** The video sources as the Settings list draws them. Empty with the
 *  rollout switch off. */
export function sourcesList(opts: ReadOptions = {}): Promise<SourcesList> {
	return getJson<SourcesList>('/api/sources', opts);
}

/** "Check now": one request to the source's site, its health recorded
 *  from the answer, and the list as it then stands. Up to six seconds.
 *  `opts.signal` gives it up. */
export function sourcesCheck(source: string, opts: ReadOptions = {}): Promise<SourceCheckAnswer> {
	const body: SourceCheckBody = { source };
	return postJson<SourceCheckAnswer>('/api/sources/check', body, { signal: opts.signal });
}

/** What Diagnostics shows of the video sources. */
export function sourcesDiagnostics(opts: ReadOptions = {}): Promise<SourcesDiagnostics> {
	return getJson<SourcesDiagnostics>('/api/sources/diagnostics', opts);
}

/**
 * Empty the SQLite metadata cache of what was fetched from a service
 * (Kitsu and AniList answers, title matches, the video sources'
 * findings), keeping the rows that are the viewer's own: watch stamps,
 * links, the Continue card a play came from, the reverse mapping a
 * play stored, download folders, the dub self-check's counted marks.
 * Does NOT touch the watch-history file or the on-disk image cache.
 * Used by the diagnostics "Clear metadata cache" button when cached
 * data goes stale.
 */
export function metaCacheClear(): Promise<void> {
	return deleteJson<void>('/api/cache');
}

/**
 * Wipe the on-disk image byte cache (`~/.cache/ani-gui/images/`).
 * Does NOT touch the SQLite metadata cache. Useful when the byte
 * cache has accumulated stale images from a Kitsu re-cataloguing
 * or when the user wants to reclaim disk before the LRU prune
 * gets a chance.
 */
export function imageCacheClear(): Promise<void> {
	return deleteJson<void>('/api/cache/images');
}

/**
 * Convert an `https://…` upstream image URL into a URL the renderer
 * can drop into `<img src=>`.
 *
 * The backend serves `/api/image?url=…` over HTTP, on the image lane
 * (a cold poster holds its connection for the upstream fetch, which
 * must not queue the API or the player). We need the origin
 * synchronously (Svelte renders the `src` attribute eagerly), so we
 * read it directly off the bridge the Electron preload sets before any
 * component mounts.
 *
 * Returns `null` for non-https input or when the apiBase isn't
 * available yet — components show a placeholder in that case.
 */
export function imageProxyUrl(httpsUrl: string | null | undefined): string | null {
	if (!httpsUrl || !httpsUrl.startsWith('https://')) return null;
	const base = windowLaneBase('image');
	if (base === null) return null;
	// An <img> cannot set a header: the main process adds the launch's
	// secret to its request ($lib/backend/secret).
	return `${base}/api/image?url=${encodeURIComponent(httpsUrl)}`;
}
