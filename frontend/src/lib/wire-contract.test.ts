// The renderer's types for what crosses the HTTP seam are written by
// hand; nothing generates them from the backend's structs. This test is
// what keeps them honest. The backend publishes its side as
// `backend/wire-contract.json` (built from its types, and held to them
// by `cargo test`: see `backend/src/api/wire_contract_test.rs`), and
// each renderer type is held to it here through a spec the compiler
// derives from the type itself, so neither side can change alone.
//
// For a response type the spec names each field the type declares,
// whether it is optional, and the JSON kinds its value can take
// (`'string|null'`, `'?number'`, `'object[]'`); the compiler rejects a
// spec that does not say exactly what the type says. The test then
// reads the backend's samples: a field the backend sends and the type
// lacks, a field the type declares and the backend never sends, a field
// always sent that the type marks optional (or the reverse), and a kind
// one side has and the other does not, each fail with the field named.
//
// What the check cannot see, it says so:
// - It reads kinds, not values: a string field's allowed strings are
//   held only where the renderer names them as a union, through the
//   enum lists at the end, and through a hand-kept list of the error
//   kinds it compares an error against (a new comparison is held only
//   once someone adds its kind to that list).
// - A nested object field is held as an object; the struct it holds
//   is held by its own entry. A map's values (`titles`, `cached`,
//   `playable_episode_counts`) and the elements of an array of arrays
//   are not held at all, and a field typed `any` would pass any spec.
// - Which route answers which type is not held: each entry names its
//   renderer type by hand. Answers that are not a struct (a map such
//   as `/api/watched-at`, a bare string, a list of strings, and
//   whether a route may answer `null`) are not in the contract.
// - The backend's minimal samples are taken as written: a field set
//   in one would read here as always sent.
// - Request bodies are held by field name and by which fields the
//   backend requires, not by the kinds of their values. A body nested
//   in another is held only by an entry of its own (`RowMatch`,
//   `CardRow`, `TitleMatchDecided`); the guess's `hits` has none, and
//   is not held.
// - The Debug page's flag overrides view (`FlagOverridesView`) and the
//   player's source label (`PlaySource`) are not in the contract: only
//   a backend built with its `flag-overrides` feature serves them. The
//   first's shape is pinned by the backend's api/flag_overrides_test.rs
//   and $lib/diagnostics/flag-overrides.test.ts, the second's by
//   api/play_source_test.rs and $lib/play/source-label.test.ts.
// - Query strings and URL paths the renderer builds as text are not
//   held, but for the proxy media URL below; nor is the search-page
//   body, which the backend reads through structs local to its reader.
// - The Electron main process keeps its own copy of the secret header's
//   name (`electron/lib/secret-handoff.cjs`); only the renderer's is held
//   here, and the main process's is held to the backend's source by its
//   own test (`electron/lib/secret-header.test.cjs`).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

import {
	DUB_CHECK_STATES,
	MEDIA_KINDS,
	VERSION_KINDS,
	GUESS_SETTLE_STATES,
	type GuessSettle,
	type GuessSettleAsk,
	type AiringStatus,
	type AniErrorPayload,
	type AppInfo,
	type Artwork,
	type AvailabilityArgs,
	type AvailabilityBatchBody,
	type AvailabilityBatchResponse,
	type AvailabilityResponse,
	type AvailabilityWarmBody,
	type CandidatesRequest,
	type CardLine,
	type CardLineRow,
	type CardLinesBody,
	type Config,
	type CreateSessionResponse,
	type DownloadArgs,
	type DubCheck,
	type SourceCheckBody,
	type SourcesDiagnostics,
	type SourceDiagnostics,
	type TrustRow,
	type SelfCheckRow,
	type SelfCheckHit,
	type Unasked,
	type DubCounts,
	type LengthCounts,
	type CardCounts,
	UNASKED_WHY,
	type SourceLine,
	type SourceRow,
	type SourcesList,
	type SourceCheckAnswer,
	type DownloadProgress,
	type DownloadResponse,
	type ExternalPlayerKind,
	type Franchise,
	type HeroCoverSlots,
	type HeroFlagView,
	type HeroPick,
	type HeroPickBody,
	type HeroShow,
	type HeroVerdict,
	type HeroWalk,
	type HeroWalkStep,
	type HeroWalkView,
	HERO_ARTS,
	HERO_SKIPPED_BECAUSE,
	HERO_TAKEN_BECAUSE,
	type OnboardingDebugSeenBody,
	type OnboardingDebugTip,
	type OnboardingDebugView,
	type OnboardingHowTo,
	type OnboardingSeenBody,
	type OnboardingTip,
	type OnboardingView,
	ONBOARDING_KINDS,
	ONBOARDING_MOMENTS,
	ONBOARDING_SURFACES,
	type AskRow,
	type ChainEndCard,
	type Eyebrow,
	type FranchiseSummary,
	type FranchiseView,
	type FranchiseWire,
	type Handoff,
	type HandoffAnswer,
	type HandoffMatch,
	type LinkWire,
	type NextWire,
	type PlayFinished,
	type PlayedRow,
	type ProgressView,
	type RailRequest,
	type RailView,
	type ResumeWire,
	type RowWire,
	type SectionWire,
	type Seam,
	type ShowView,
	type StripCaption,
	type StripKind,
	type StripSeams,
	type StripWire,
	type TitleRef,
	type UpNextView,
	type UpNextWire,
	type ViewEntry,
	type WatchOrder,
	type WatchOrderDayBody,
	type WatchOrderStack,
	type WatchOrderUpNextBody,
	type WatchingView,
	type FranchiseChain,
	type FranchiseEntry,
	type GuessRuledOutBody,
	type HistoryEntry,
	type HistoryNumber,
	type KitsuAnimeRef,
	type KitsuByMalIdsBody,
	type HistoryByKitsuBody,
	type KitsuCoverImage,
	type KitsuEpisode,
	type KitsuEpisodeThumbnail,
	type KitsuPosterImage,
	type KitsuSearchBody,
	type KitsuSearchPage,
	type LinkBody,
	type LinkCandidate,
	type LinkGroupRequest,
	type LinkOutcome,
	type LinkVerdict,
	type SwitchEpisode,
	type SwitchEpisodeRequest,
	type SwitchOpens,
	type LinkWarning,
	type LinkedRow,
	type PlayArgs,
	type PlayProgress,
	type RefillsBody,
	type RowMatch,
	type SearchOrder,
	type SessionSubtitle,
	type SkipInterval,
	type StandardProgram,
	type TitleMatchBody,
	type TitleMatchDecided,
	type UnsettledReason,
	type UpcomingEpisode,
	type VerdictRequest,
	type VersionInfo,
	type historyByKitsu
} from './api';
import type { RetiredSweepReport } from './diagnostics/retired-sweep';
import type { CacheReclaimReport } from './diagnostics/cache-reclaim';
import type { RefillEnded } from './refill/refill-waiter';
import {
	OFFER_UNSETTLED,
	OFFER_WITHHELD_REASONS,
	type OfferJoined,
	type OfferSpan,
	type OfferVersion,
	type OfferWithheld,
	type ShowOffer
} from './availability/offer';
import type {
	OtherAudio,
	OtherAudioAsk,
	Step,
	Steps,
	StepsAnswers,
	StepsAround,
	StepsAsk,
	StepsAsks,
	StepsResume
} from './availability/steps';
import type { ReleaseInfo } from './update/release-parse';
import type {
	EntryView,
	ListEntry,
	ListStatus,
	PkceWire,
	Provider,
	Tokens,
	UserProfile,
	UserStats
} from './account/types';
import type {
	AuthUrlRequest,
	AuthUrlResponse,
	ExchangeCodeRequest,
	RefreshBody,
	UpdateProgressBody
} from './account/api';
import type { SetEntryBody } from './account/entry-api';
import { WATCH_LATER_BRIDGE_MAX_IDS } from './account/watch-later-loader';
import { RANGE_FALLBACK_CAP } from './download/default-range';
import { SECRET_HEADER } from './backend/secret';
import { LANES } from './backend/lanes';
import { REFILL_HEADER } from './refill/refill';
import { FACTS_HEADER } from './availability/steps-facts';
import { buildMediaUrl } from './play/media-url';
import type { SidecarTrack } from './play/sidecar-tracks';

// — The spec a type implies ————————————————————————————————————————

/** The JSON kind of a value of type `V`, per member of a union. */
type Kind<V> = V extends string
	? 'string'
	: V extends number
		? 'number'
		: V extends boolean
			? 'boolean'
			: V extends null
				? 'null'
				: V extends readonly (infer E)[]
					? `${ElementKind<E>}[]`
					: V extends object
						? 'object'
						: never;

type ElementKind<E> = E extends string
	? 'string'
	: E extends number
		? 'number'
		: E extends boolean
			? 'boolean'
			: E extends null
				? 'null'
				: E extends readonly unknown[]
					? 'array'
					: E extends object
						? 'object'
						: never;

/** Every ordering of a union of kinds, joined with `|`. */
type Joined<U extends string, All extends string = U> = [U] extends [never]
	? never
	: U extends unknown
		? [Exclude<All, U>] extends [never]
			? U
			: `${U}|${Joined<Exclude<All, U>>}`
		: never;

type IsOptional<T, K extends keyof T> = object extends Pick<T, K> ? true : false;

/** What a response type says of one field: `?` when optional, then the
 *  kinds its value can take. */
type FieldSpec<
	T,
	K extends keyof T
> = `${IsOptional<T, K> extends true ? '?' : ''}${Joined<Kind<Exclude<T[K], undefined>>>}`;

/** Everything a response type says, field by field. */
type Spec<T> = { [K in keyof T]-?: FieldSpec<T, K> };

/** Everything a request type says: which fields it always sends. */
type BodySpec<T> = { [K in keyof T]-?: IsOptional<T, K> extends true ? 'optional' : 'required' };

type Equal<A, B> =
	(<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

/** Compiles only when `A` and `B` are the same type. */
function same<A, B>(proof: Equal<A, B>): void {
	void proof;
}

// — The backend's side ——————————————————————————————————————————————

type Json = Record<string, unknown>;

interface Contract {
	responses: Record<string, { full: Json; min: Json }>;
	requests: Record<string, { accepts: string[]; requires: string[] }>;
	enums: Record<string, string[]>;
	errors: Json[];
	constants: Record<string, number>;
	names: Record<string, string>;
	media_urls: { base: string; session: string; urls: Record<string, string> };
}

const CONTRACT: Contract = JSON.parse(
	readFileSync(new URL('../../../backend/wire-contract.json', import.meta.url), 'utf-8')
);

// — The checks ——————————————————————————————————————————————————————

function elementKind(v: unknown): string {
	if (v === null) return 'null';
	if (Array.isArray(v)) return 'array';
	return typeof v === 'object' ? 'object' : typeof v;
}

/** The kinds one JSON value shows. An empty array shows none. */
function kindsOf(v: unknown): string[] {
	if (Array.isArray(v)) return v.map((e) => `${elementKind(e)}[]`);
	return [elementKind(v)];
}

const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();

/**
 * Where a type's spec and the values the backend sends disagree, one
 * line per field. `samples` are what the backend sends; a field in
 * every sample is always sent. `optionalAnyway` names fields the type
 * may mark optional though the backend always sends them, for a type
 * that also describes values the renderer builds itself.
 */
function responseDrift(
	name: string,
	samples: readonly Json[],
	spec: Readonly<Record<string, string>>,
	optionalAnyway: readonly string[] = []
): string[] {
	const problems: string[] = [];
	const sent = sorted(samples.flatMap((s) => Object.keys(s)));
	for (const field of sent) {
		if (!(field in spec)) problems.push(`${name}.${field}: sent, but the type does not declare it`);
	}
	for (const [field, declared] of Object.entries(spec)) {
		const at = `${name}.${field}`;
		const present = samples.filter((s) => field in s);
		if (present.length === 0) {
			problems.push(`${at}: declared, but the backend never sends it`);
			continue;
		}
		const optional = declared.startsWith('?');
		const always = present.length === samples.length;
		if (always && optional && !optionalAnyway.includes(field)) {
			problems.push(`${at}: always sent, but the type marks it optional`);
		}
		if (!always && !optional) problems.push(`${at}: left out of some answers, but required`);
		const seen = sorted(present.flatMap((s) => kindsOf(s[field])));
		const said = sorted(declared.replace(/^\?/, '').split('|'));
		if (seen.join('|') !== said.join('|')) {
			problems.push(`${at}: the backend sends ${seen.join('|')}, the type says ${said.join('|')}`);
		}
	}
	return problems;
}

/**
 * Where a body's spec and the fields the backend reads disagree.
 * `unsent` names fields the backend reads that the type deliberately
 * never carries.
 */
function requestDrift(
	name: string,
	backend: { accepts: readonly string[]; requires: readonly string[] },
	spec: Readonly<Record<string, string>>,
	unsent: readonly string[] = []
): string[] {
	const problems: string[] = [];
	for (const field of Object.keys(spec)) {
		if (!backend.accepts.includes(field)) {
			problems.push(`${name}.${field}: sent, but the backend reads no such field`);
		}
	}
	for (const field of backend.requires) {
		if (spec[field] !== 'required') {
			problems.push(`${name}.${field}: the backend requires it, the type may leave it out`);
		}
	}
	for (const field of backend.accepts) {
		if (!(field in spec) && !unsent.includes(field)) {
			problems.push(`${name}.${field}: the backend reads it, the type does not declare it`);
		}
	}
	for (const field of unsent) {
		if (!backend.accepts.includes(field)) {
			problems.push(`${name}.${field}: listed as unsent, but the backend reads no such field`);
		}
	}
	return problems;
}

// — The renderer's side —————————————————————————————————————————————

type ProgressOf<K extends PlayProgress['kind']> = Extract<PlayProgress, { kind: K }>;
/** The variant of a tagged answer `T` whose `kind` is `K`. */
type Tagged<T extends { kind: string }, K extends T['kind']> = Extract<T, { kind: K }>;

/** Each response the backend publishes, by its backend name, and the
 *  spec of the renderer type that reads it. */
const RESPONSES: Record<string, Record<string, string>> = {
	AppInfo: {
		version: 'string',
		history_path: 'string',
		proxy_base_url: 'string',
		removed_legacy_paths: 'string[]',
		retired_provider_sweep: 'object',
		cache_reclaim: 'object'
	} satisfies Spec<AppInfo>,
	RetiredSweepReport: {
		superseded: 'string[]',
		renumbered: 'string[]',
		numbering_rows: 'number',
		cache_rows: 'number'
	} satisfies Spec<RetiredSweepReport>,
	ReclaimReport: {
		undeclared_rows: 'number',
		expired_rows: 'number'
	} satisfies Spec<CacheReclaimReport>,
	HistoryRow: {
		ep_no: 'string',
		id: 'string',
		title: 'string',
		watched_at: '?number',
		kitsu_id: '?string',
		key_year: '?number',
		guessed_from: '?string',
		named: '?boolean'
	} satisfies Spec<HistoryEntry>,
	HistoryEntry: {
		ep_no: 'string',
		id: 'string',
		title: 'string',
		watched_at: '?number',
		kitsu_id: '?string'
	} satisfies Spec<NonNullable<Awaited<ReturnType<typeof historyByKitsu>>>>,
	HistoryNumber: {
		ep_no: 'string',
		former_ep_no: '?string'
	} satisfies Spec<HistoryNumber>,
	CreateSessionResponse: {
		session_id: 'string',
		media_url: 'string',
		media_kind: 'string',
		cache_hit: 'boolean',
		subtitles: 'object[]',
		episode: '?string',
		former_episode: '?string',
		episode_unverified: '?boolean',
		versions: '?object[]',
		version: '?string',
		own_listing: '?boolean',
		line_kept: '?boolean',
		covers_to: '?number',
		covers_split: '?number',
		dub_check: '?boolean',
		guess_settle: '?object'
	} satisfies Spec<CreateSessionResponse>,
	PlayFinished: { marked: 'number|null' } satisfies Spec<PlayFinished>,
	DubCheck: { state: 'string' } satisfies Spec<DubCheck>,
	SourcesList: { sources: 'object[]' } satisfies Spec<SourcesList>,
	SourceCheckAnswer: { sources: 'object[]', checked: 'boolean' } satisfies Spec<SourceCheckAnswer>,
	SourceRow: {
		id: 'string',
		name: 'string',
		on: 'boolean',
		locked: 'boolean',
		usable_here: 'boolean',
		reachable: 'boolean',
		since: '?number',
		strikes: 'number',
		next_trial_at: '?number',
		health_stamp: 'number',
		sites: 'string[]',
		servers_of: 'string[]',
		line: 'object',
		still_served_by: 'string[]'
	} satisfies Spec<SourceRow>,
	SourceLine: { key: 'string', about: '?string' } satisfies Spec<SourceLine>,
	SourcesDiagnostics: {
		sources: 'object[]',
		order: 'object[]',
		self_check_readable: 'boolean',
		recheck_of: 'number',
		unasked: 'object[]'
	} satisfies Spec<SourcesDiagnostics>,
	SourceDiagnostics: {
		id: 'string',
		name: 'string',
		on: 'boolean',
		usable_here: 'boolean',
		reachable: 'boolean',
		since: '?number',
		strikes: 'number',
		next_trial_at: '?number',
		by_number: 'boolean',
		trusts: 'object[]',
		dub: 'object',
		length: 'object',
		cards: 'object',
		self_check: '?object'
	} satisfies Spec<SourceDiagnostics>,
	TrustRow: {
		check: 'string',
		standing: 'string',
		study: 'string',
		sample: 'string',
		measured_on: 'string',
		good_through: '?string',
		days_left: '?number',
		expired: 'boolean'
	} satisfies Spec<TrustRow>,
	SelfCheckRow: {
		seen: 'number',
		sampled: 'number',
		clean: 'number',
		unknown: 'number',
		hits: 'object[]',
		full_check_since: '?number',
		rechecking: '?number'
	} satisfies Spec<SelfCheckRow>,
	SelfCheckHit: {
		at: 'number',
		kitsu_id: 'string',
		title: 'string',
		episode: 'string'
	} satisfies Spec<SelfCheckHit>,
	Unasked: {
		kitsu_id: 'string',
		title: 'string',
		why: 'string',
		episode: '?number',
		at: 'number'
	} satisfies Spec<Unasked>,
	DubCounts: {
		tracks_with_dub: 'number',
		tracks_no_dub: 'number',
		real: 'number',
		same_as_sub: 'number',
		unknown: 'number',
		on_trust: 'number'
	} satisfies Spec<DubCounts>,
	LengthCounts: {
		near: 'number',
		far_confirmed: 'number',
		far_lost: 'number',
		far_alone: 'number',
		no_kitsu_length: 'number'
	} satisfies Spec<LengthCounts>,
	CardCounts: { yes: 'number', no: 'number', not_known: 'number' } satisfies Spec<CardCounts>,
	GuessSettle: { state: 'string', ticket: '?number' } satisfies Spec<GuessSettle>,
	SessionSubtitle: {
		lang: 'string',
		label: 'string',
		default: 'boolean',
		url: 'string'
	} satisfies Spec<SessionSubtitle>,
	VersionInfo: {
		kind: 'string',
		show_key: 'string',
		has_mode: '?boolean'
	} satisfies Spec<VersionInfo>,
	KitsuAnimeRef: {
		id: 'string',
		canonical_title: 'string',
		titles: 'object',
		abbreviated_titles: 'string[]',
		slug: 'string|null',
		synopsis: 'string|null',
		start_date: 'string|null',
		end_date: 'string|null',
		episode_count: 'number|null',
		average_rating: 'number|null',
		subtype: 'string|null',
		status: 'string|null',
		age_rating: 'string|null',
		popularity_rank: 'number|null',
		poster_image: 'object|null',
		cover_image: 'object|null',
		anilist_banner: '?string'
	} satisfies Spec<KitsuAnimeRef>,
	KitsuPosterImage: {
		tiny: 'string|null',
		small: 'string|null',
		medium: 'string|null',
		large: 'string|null',
		original: 'string|null'
	} satisfies Spec<KitsuPosterImage>,
	KitsuCoverImage: {
		tiny: 'string|null',
		small: 'string|null',
		large: 'string|null',
		original: 'string|null'
	} satisfies Spec<KitsuCoverImage>,
	KitsuEpisode: {
		id: 'string',
		canonical_title: 'string|null',
		season_number: 'number|null',
		number: 'number|null',
		relative_number: 'number|null',
		length: 'number|null',
		synopsis: 'string|null',
		airdate: 'string|null',
		thumbnail: 'object|null'
	} satisfies Spec<KitsuEpisode>,
	KitsuEpisodeThumbnail: {
		original: 'string|null'
	} satisfies Spec<KitsuEpisodeThumbnail>,
	KitsuSearchPage: {
		hits: 'object[]',
		next_offset: 'number|null'
	} satisfies Spec<KitsuSearchPage>,
	SkipInterval: {
		skip_type: 'string',
		start_time: 'number',
		end_time: 'number'
	} satisfies Spec<SkipInterval>,
	AiringStatus: {
		aired: 'number|null',
		next_episode: 'number|null',
		next_airing_at: 'number|null',
		upcoming: 'object[]'
	} satisfies Spec<AiringStatus>,
	UpcomingEpisode: {
		episode: 'number',
		airing_at: 'number'
	} satisfies Spec<UpcomingEpisode>,
	StandardProgram: {
		name: 'string|null',
		path: 'string|null',
		supported: 'boolean'
	} satisfies Spec<StandardProgram>,
	Franchise: {
		anchor: 'string',
		name: 'string',
		name_from: 'string',
		entries: 'object[]',
		links: 'array[]',
		versions: 'object[]',
		films: 'object[]',
		sides: 'object[]',
		recaps: 'object[]',
		parents: 'object',
		complete: 'boolean',
		chain: '?object'
	} satisfies Spec<Franchise>,
	ShowView: {
		order: 'string',
		strip: 'object|null',
		link: 'object|null',
		history: 'boolean'
	} satisfies Spec<ShowView>,
	StripWire: {
		kind: 'string',
		caption: 'object',
		eyebrow: 'object|null',
		complete: 'boolean',
		outside: 'boolean',
		seams: 'object',
		before: 'object[]',
		after: 'object[]',
		watching: 'object|null',
		stack: 'object',
		similar_hidden: 'string[]'
	} satisfies Spec<StripWire>,
	LinkWire: {
		stack: 'object',
		complete: 'boolean',
		similar_hidden: 'string[]'
	} satisfies Spec<LinkWire>,
	WatchOrderStack: {
		front: 'string',
		name: 'string',
		summary: 'object'
	} satisfies Spec<WatchOrderStack>,
	FranchiseSummary: {
		total: 'number',
		main: 'number',
		films: 'number',
		sides: 'number',
		recaps: 'number',
		posters: 'object[]'
	} satisfies Spec<FranchiseSummary>,
	ViewEntry: {
		id: 'string',
		title: 'string',
		subtype: 'string|null',
		start: 'string|null',
		episodes: 'number|null',
		status: 'string|null',
		poster: 'string|null',
		cover: 'string|null',
		unaired: 'boolean',
		progress: 'object'
	} satisfies Spec<ViewEntry>,
	StripSeams: { before: 'string|null', after: 'string|null' } satisfies Spec<StripSeams>,
	Eyebrow: { position: 'number', total: 'number' } satisfies Spec<Eyebrow>,
	WatchingView: { entry: 'object', episode: 'number' } satisfies Spec<WatchingView>,
	FranchiseView: {
		order: 'string',
		page: 'object|null',
		history: 'boolean'
	} satisfies Spec<FranchiseView>,
	FranchiseWire: {
		name: 'string',
		art: 'object',
		hero: 'object',
		total: 'number|null',
		alone: 'boolean',
		resume: 'object|null',
		start: 'object|null',
		sections: 'object[]',
		versions: 'object[]',
		films: 'object[]',
		sides: 'object[]',
		recaps: 'object[]',
		recap_count: 'number|null',
		partial: 'boolean',
		opened_from: 'object|null'
	} satisfies Spec<FranchiseWire>,
	Artwork: {
		anilist_banner: '?string',
		cover_image: 'object|null',
		poster_image: 'object|null'
	} satisfies Spec<Artwork>,
	RowWire: {
		entry: 'object',
		position: 'number|null',
		share: 'number',
		leads_into: 'string|null',
		here: 'boolean'
	} satisfies Spec<RowWire>,
	ResumeWire: {
		entry: 'object',
		episode: 'number',
		position: 'number|null'
	} satisfies Spec<ResumeWire>,
	TitleRef: { id: 'string', title: 'string' } satisfies Spec<TitleRef>,
	UpNextView: { card: 'object|null', history: 'boolean' } satisfies Spec<UpNextView>,
	ChainEndCard: {
		name: 'string',
		id: 'string',
		front: 'string',
		summary: 'object'
	} satisfies Spec<ChainEndCard>,
	HandoffAnswer: { handoff: 'object|null' } satisfies Spec<HandoffAnswer>,
	Handoff: { finished: 'object', next: 'object' } satisfies Spec<Handoff>,
	RailView: { asks: 'object', handoffs: 'object' } satisfies Spec<RailView>,
	'ProgressView.none': { kind: 'string' } satisfies Spec<Tagged<ProgressView, 'none'>>,
	'ProgressView.watched': { kind: 'string' } satisfies Spec<Tagged<ProgressView, 'watched'>>,
	'ProgressView.partway': {
		kind: 'string',
		episode: 'number',
		total: 'number|null'
	} satisfies Spec<Tagged<ProgressView, 'partway'>>,
	'StripCaption.position': {
		kind: 'string',
		position: 'number',
		total: 'number'
	} satisfies Spec<Tagged<StripCaption, 'position'>>,
	'StripCaption.numeral': {
		kind: 'string',
		position: 'number'
	} satisfies Spec<Tagged<StripCaption, 'numeral'>>,
	'StripCaption.partial': { kind: 'string' } satisfies Spec<Tagged<StripCaption, 'partial'>>,
	'StripCaption.side': { kind: 'string' } satisfies Spec<Tagged<StripCaption, 'side'>>,
	'StripCaption.film': { kind: 'string' } satisfies Spec<Tagged<StripCaption, 'film'>>,
	'StripCaption.cycle': {
		kind: 'string',
		count: 'number'
	} satisfies Spec<Tagged<StripCaption, 'cycle'>>,
	'StripCaption.branch': { kind: 'string' } satisfies Spec<Tagged<StripCaption, 'branch'>>,
	'StripCaption.alone': { kind: 'string' } satisfies Spec<Tagged<StripCaption, 'alone'>>,
	'SectionWire.line': {
		kind: 'string',
		rows: 'object[]',
		unplaced: 'boolean'
	} satisfies Spec<Tagged<SectionWire, 'line'>>,
	'SectionWire.ways': {
		kind: 'string',
		ways: 'array[]'
	} satisfies Spec<Tagged<SectionWire, 'ways'>>,
	'SectionWire.group': {
		kind: 'string',
		rows: 'object[]'
	} satisfies Spec<Tagged<SectionWire, 'group'>>,
	'NextWire.one': { kind: 'string', entry: 'object' } satisfies Spec<Tagged<NextWire, 'one'>>,
	'NextWire.unaired': {
		kind: 'string',
		entry: 'object'
	} satisfies Spec<Tagged<NextWire, 'unaired'>>,
	'NextWire.choices': {
		kind: 'string',
		entries: 'object[]'
	} satisfies Spec<Tagged<NextWire, 'choices'>>,
	'UpNextWire.entry': {
		kind: 'string',
		card: 'object'
	} satisfies Spec<Tagged<UpNextWire, 'entry'>>,
	'UpNextWire.franchise': {
		kind: 'string',
		card: 'object'
	} satisfies Spec<Tagged<UpNextWire, 'franchise'>>,
	FranchiseChain: {
		entries: 'object[]',
		links: 'array[]',
		seams: 'string[]'
	} satisfies Spec<FranchiseChain>,
	FranchiseEntry: {
		id: 'string',
		title: 'string',
		subtype: 'string|null',
		start: 'string|null',
		episodes: 'number|null',
		status: 'string|null',
		poster: 'string|null',
		cover: 'string|null'
	} satisfies Spec<FranchiseEntry>,
	Config: {
		locale: 'string',
		mode: 'string',
		download_quality: 'string',
		external_player: 'string',
		external_player_kind: 'string',
		external_player_custom_args: 'string',
		syncplay_binary: 'string',
		image_cache_cap_mb: 'number',
		auto_play_next: 'boolean',
		cache_resolutions: 'boolean',
		download_bottom_bar_enabled: 'boolean',
		auto_skip_op: 'boolean',
		auto_skip_ed: 'boolean',
		use_custom_player_controls: 'boolean',
		update_include_prereleases: 'boolean',
		primary_account: 'string',
		watch_order: 'string',
		sources_off: '?string[]'
	} satisfies Spec<Config>,
	'ProgressLine.searching': {
		kind: 'string',
		provider: 'string'
	} satisfies Spec<ProgressOf<'searching'>>,
	'ProgressLine.matched': {
		kind: 'string',
		title: 'string'
	} satisfies Spec<ProgressOf<'matched'>>,
	'ProgressLine.links_fetched': {
		kind: 'string',
		provider: 'string'
	} satisfies Spec<ProgressOf<'links_fetched'>>,
	'ProgressLine.still_working': {
		kind: 'string'
	} satisfies Spec<ProgressOf<'still_working'>>,
	DownloadProgress: { line: 'string' } satisfies Spec<DownloadProgress>,
	DownloadResponse: { dest_dir: 'string' } satisfies Spec<DownloadResponse>,
	AvailabilityResponse: {
		available: 'boolean',
		episode_count: 'number|null',
		extra_episodes: 'string[]',
		episode_count_approximate: 'boolean',
		gate_refused: '?boolean',
		provider: 'string|null',
		unsettled: '?string',
		versions: '?object[]'
	} satisfies Spec<AvailabilityResponse>,
	AvailabilityBatchResponse: {
		cached: 'object',
		playable_episode_counts: 'object'
	} satisfies Spec<AvailabilityBatchResponse>,
	ShowOffer: {
		available: 'boolean',
		episode_count: 'number|null',
		extra_episodes: 'string[]',
		unsettled: '?string',
		versions: '?object[]',
		known_upto: 'number|null',
		also_playable: 'object[]',
		withheld: 'object[]',
		joined: '?object[]',
		pending: 'boolean',
		revision: 'string'
	} satisfies Spec<ShowOffer>,
	OfferVersion: {
		kind: 'string',
		show_key: 'string',
		has_mode: '?boolean'
	} satisfies Spec<OfferVersion>,
	OfferSpan: { from: 'number', to: 'number' } satisfies Spec<OfferSpan>,
	OfferJoined: { first: 'number', last: 'number', secs: 'number' } satisfies Spec<OfferJoined>,
	OfferWithheld: {
		from: 'number',
		to: 'number',
		reason: 'string'
	} satisfies Spec<OfferWithheld>,
	StepsAnswers: { steps: 'object[]' } satisfies Spec<StepsAnswers>,
	Steps: {
		resume: 'object',
		around: '?object',
		download: 'object',
		resume_at: '?number',
		recheck_in: '?number',
		next_held: '?boolean'
	} satisfies Spec<Steps>,
	StepsResume: { episode: 'number' } satisfies Spec<StepsResume>,
	StepsAround: { previous: 'object', next: 'object' } satisfies Spec<StepsAround>,
	Step: { episode: 'number', open: 'boolean' } satisfies Spec<Step>,
	OtherAudio: { show: 'boolean|null', episode: 'boolean|null' } satisfies Spec<OtherAudio>,
	Ended: {
		ticket: 'number',
		landed: 'boolean'
	} satisfies Spec<RefillEnded>,
	TokensResponse: {
		access_token: 'string',
		refresh_token: 'string|null',
		expires_at_epoch_s: 'number'
	} satisfies Spec<Tokens>,
	UserProfile: {
		provider: 'string',
		user_id: 'string',
		username: 'string',
		avatar_url: 'string|null',
		stats: 'object|null'
	} satisfies Spec<UserProfile>,
	UserStats: {
		anime_count: 'number',
		mean_score_0_to_10: 'number|null'
	} satisfies Spec<UserStats>,
	ListEntry: {
		provider: 'string',
		media_id: 'number',
		mal_id: 'number|null',
		status: 'string',
		progress_episodes: 'number',
		score_0_to_100: 'number|null',
		updated_at_epoch_s: 'number',
		title: 'string'
	} satisfies Spec<ListEntry>,
	EntryView: {
		status: 'string',
		progress: 'number'
	} satisfies Spec<EntryView>,
	AuthUrlResponse: { url: 'string' } satisfies Spec<AuthUrlResponse>,
	ReleaseInfo: {
		tag: 'string',
		name: 'string',
		url: 'string',
		publishedAt: 'string',
		body: 'string'
	} satisfies Spec<ReleaseInfo>,
	LinkOutcome: {
		kitsu_id: 'string',
		linked: 'object[]',
		overtaken: '?boolean'
	} satisfies Spec<LinkOutcome>,
	LinkedRow: {
		row: 'string',
		previous: 'string|null',
		ep_no: 'string',
		watched_at: 'number|null'
	} satisfies Spec<LinkedRow>,
	LinkCandidate: {
		ref: 'object',
		current: 'boolean',
		warnings: 'string[]'
	} satisfies Spec<LinkCandidate>,
	CardLine: {
		line: 'string',
		correctable: 'boolean'
	} satisfies Spec<CardLine>,
	Verdict: {
		offer: 'string|null',
		kept: 'boolean'
	} satisfies Spec<LinkVerdict>,
	SwitchEpisode: {
		episode: 'number|null',
		opens: '?object',
		holds_to: '?number'
	} satisfies Spec<SwitchEpisode>,
	SwitchOpens: { episode: 'number', at: 'number' } satisfies Spec<SwitchOpens>,
	HeroPick: { hero: 'string[]', row: 'string[]', walk: 'object' } satisfies Spec<HeroPick>,
	HeroWalk: {
		airing_first: 'boolean',
		count: 'number',
		entries: 'number',
		steps: 'object[]'
	} satisfies Spec<HeroWalk>,
	HeroWalkStep: {
		rank: 'number',
		id: 'string',
		title: 'string',
		art: 'string',
		status: 'string|null',
		airing: 'boolean',
		preference_applied: 'boolean',
		verdict: 'object'
	} satisfies Spec<HeroWalkStep>,
	'HeroVerdict.taken': {
		kind: 'string',
		slot: 'number',
		because: 'string'
	} satisfies Spec<Tagged<HeroVerdict, 'taken'>>,
	'HeroVerdict.skipped': {
		kind: 'string',
		because: 'string'
	} satisfies Spec<Tagged<HeroVerdict, 'skipped'>>,
	HeroFlagView: { name: 'string', on: 'boolean', origin: 'string' } satisfies Spec<HeroFlagView>,
	HeroWalkView: { flag: 'object', walk: 'object|null' } satisfies Spec<HeroWalkView>,
	OnboardingHowTo: {
		id: 'string',
		surface: 'string',
		places: 'string[]'
	} satisfies Spec<OnboardingHowTo>,
	OnboardingTip: {
		id: 'string',
		kind: 'string',
		surface: 'string',
		moment: 'string',
		since: 'string',
		places: 'string[]',
		how_to: 'object|null',
		pending: 'boolean'
	} satisfies Spec<OnboardingTip>,
	OnboardingView: { version: 'string', tips: 'object[]' } satisfies Spec<OnboardingView>,
	OnboardingDebugTip: {
		id: 'string',
		kind: 'string',
		surface: 'string',
		moment: 'string',
		since: 'string',
		until: 'string|null',
		opens: 'string|null',
		ends: 'string|null',
		flag: 'string|null',
		flag_on: 'boolean',
		flag_on_since: 'string|null',
		on_demand: 'boolean',
		offered: 'boolean',
		seen: 'boolean',
		pending: 'boolean',
		places: 'string[]',
		how_to: 'object|null'
	} satisfies Spec<OnboardingDebugTip>,
	OnboardingDebugView: {
		version: 'string',
		installed_in: 'string|null',
		tips: 'object[]'
	} satisfies Spec<OnboardingDebugView>
};

/** Each body the backend reads, by its backend name: the spec of the
 *  renderer type that sends it, and the fields the backend reads that
 *  the type deliberately never carries. */
const REQUESTS: Record<string, { spec: Record<string, string>; unsent?: string[] }> = {
	PlayArgs: {
		spec: {
			title: 'required',
			episode: 'required',
			mode: 'required',
			episode_count: 'optional',
			year: 'optional',
			alt_titles: 'optional',
			prefetch: 'optional',
			record_later: 'optional',
			kitsu_id: 'optional',
			subtype: 'optional',
			version: 'optional',
			guess_row: 'optional',
			card_row: 'optional',
			guess_id: 'optional',
			shown_id: 'optional',
			caption: 'optional'
		} satisfies BodySpec<PlayArgs>,
		// Added to every play by `withUiLocale` in api.ts, not by the type.
		unsent: ['locale']
	},
	DownloadArgs: {
		spec: {
			title: 'required',
			episode: 'required',
			mode: 'required',
			quality: 'optional',
			episode_count: 'optional',
			year: 'optional',
			subtype: 'optional',
			alt_titles: 'optional',
			kitsu_id: 'optional',
			download_dir: 'optional',
			version: 'optional',
			caption: 'optional'
		} satisfies BodySpec<DownloadArgs>,
		// Added to the stream's query by `downloadStream`.
		unsent: ['locale']
	},
	AvailabilityArgs: {
		spec: {
			title: 'required',
			mode: 'required',
			alt_titles: 'optional',
			episode_count: 'optional',
			year: 'optional',
			kitsu_id: 'optional',
			subtype: 'optional',
			status: 'optional',
			background: 'optional',
			bypass_cache: 'optional'
		} satisfies BodySpec<AvailabilityArgs>
	},
	AvailabilityBatchArgs: {
		spec: { kitsu_ids: 'required', mode: 'required' } satisfies BodySpec<AvailabilityBatchBody>
	},
	StepsAsks: { spec: { asks: 'required' } satisfies BodySpec<StepsAsks> },
	StepsAsk: {
		spec: {
			cap: 'optional',
			extras: 'optional',
			last_watched: 'optional',
			left_part_way: 'optional',
			playing: 'optional',
			download_max: 'optional',
			kitsu_id: 'optional',
			mode: 'optional',
			covers: 'optional',
			version: 'optional'
		} satisfies BodySpec<StepsAsk>
	},
	GuessSettleAsk: {
		spec: { guess_row: 'required', kitsu_id: 'required' } satisfies BodySpec<GuessSettleAsk>
	},
	OtherAudioAsk: {
		spec: {
			kitsu_id: 'required',
			mode: 'required',
			episode: 'optional'
		} satisfies BodySpec<OtherAudioAsk>
	},
	AvailabilityWarmArgs: {
		spec: { items: 'required' } satisfies BodySpec<AvailabilityWarmBody>
	},
	Config: {
		spec: {
			locale: 'required',
			mode: 'required',
			download_quality: 'required',
			external_player: 'required',
			external_player_kind: 'required',
			external_player_custom_args: 'required',
			syncplay_binary: 'required',
			image_cache_cap_mb: 'required',
			auto_play_next: 'required',
			cache_resolutions: 'required',
			download_bottom_bar_enabled: 'required',
			auto_skip_op: 'required',
			auto_skip_ed: 'required',
			use_custom_player_controls: 'required',
			update_include_prereleases: 'required',
			primary_account: 'required',
			watch_order: 'required',
			sources_off: 'optional'
		} satisfies BodySpec<Config>
	},
	RuledOutRequest: {
		spec: {
			key: 'required',
			title: 'required',
			episode: 'required',
			hits: 'required',
			search: 'required'
		} satisfies BodySpec<GuessRuledOutBody>
	},
	TitleMatchBody: {
		spec: {
			title: 'required',
			cour: 'required',
			kitsu_id: 'required',
			show_id: 'optional',
			year: 'optional',
			decided: 'optional'
		} satisfies BodySpec<TitleMatchBody>
	},
	TitleMatchDecided: {
		spec: { by: 'required', n: 'required' } satisfies BodySpec<TitleMatchDecided>
	},
	SearchBody: { spec: { query: 'required' } satisfies BodySpec<KitsuSearchBody> },
	SourceCheckBody: { spec: { source: 'required' } satisfies BodySpec<SourceCheckBody> },
	KitsuByMalIdsBody: { spec: { mal_ids: 'required' } satisfies BodySpec<KitsuByMalIdsBody> },
	WatchOrderDayBody: {
		spec: { today: 'required' } satisfies BodySpec<WatchOrderDayBody>
	},
	HeroPickBody: { spec: { shows: 'required' } satisfies BodySpec<HeroPickBody> },
	OnboardingSeenBody: { spec: { id: 'required' } satisfies BodySpec<OnboardingSeenBody> },
	OnboardingDebugSeenBody: {
		spec: { id: 'required', seen: 'required' } satisfies BodySpec<OnboardingDebugSeenBody>
	},
	HeroShow: {
		spec: {
			id: 'required',
			title: 'optional',
			status: 'optional',
			anilist_banner: 'optional',
			cover_image: 'optional'
		} satisfies BodySpec<HeroShow>
	},
	HeroCoverSlots: {
		spec: {
			large: 'optional',
			original: 'optional',
			small: 'optional'
		} satisfies BodySpec<HeroCoverSlots>
	},
	WatchOrderUpNextBody: {
		spec: { today: 'required', episode: 'required' } satisfies BodySpec<WatchOrderUpNextBody>
	},
	RailRequest: {
		spec: {
			rows: 'required',
			history: 'required',
			matches: 'required',
			series: 'required'
		} satisfies BodySpec<RailRequest>
	},
	AskRow: {
		spec: {
			row_id: 'required',
			matched: 'optional',
			ep_no: 'required',
			playable_count: 'optional',
			left_part_way: 'optional'
		} satisfies BodySpec<AskRow>
	},
	HandoffMatch: {
		spec: {
			id: 'required',
			status: 'optional',
			episode_count: 'optional',
			subtype: 'optional'
		} satisfies BodySpec<HandoffMatch>
	},
	PlayedRow: {
		spec: { id: 'required', kitsu_id: 'optional' } satisfies BodySpec<PlayedRow>
	},
	HistoryByKitsuBody: { spec: { ids: 'required' } satisfies BodySpec<HistoryByKitsuBody> },
	WaitBody: { spec: { tickets: 'required' } satisfies BodySpec<RefillsBody> },
	AuthUrlRequest: {
		spec: { state: 'required', pkce: 'required' } satisfies BodySpec<AuthUrlRequest>
	},
	ExchangeCodeRequest: {
		spec: { code: 'required', pkce: 'required' } satisfies BodySpec<ExchangeCodeRequest>
	},
	PkceWire: {
		spec: {
			verifier: 'required',
			challenge: 'required',
			method: 'required'
		} satisfies BodySpec<PkceWire>
	},
	RefreshRequest: { spec: { refresh_token: 'required' } satisfies BodySpec<RefreshBody> },
	UpdateProgressRequest: {
		spec: {
			kitsu_id: 'required',
			progress: 'required',
			status: 'optional'
		} satisfies BodySpec<UpdateProgressBody>,
		// The editor's score is not written from the renderer.
		unsent: ['score']
	},
	SetEntryRequest: {
		spec: {
			kitsu_id: 'required',
			status: 'optional',
			progress: 'optional'
		} satisfies BodySpec<SetEntryBody>
	},
	LinkArgs: {
		spec: {
			card: 'required',
			rows: 'required',
			kitsu_id: 'required'
		} satisfies BodySpec<LinkBody>
	},
	LinkGroupArgs: {
		spec: {
			card: 'required',
			show: 'required',
			saved: 'required',
			rows: 'required'
		} satisfies BodySpec<LinkGroupRequest>
	},
	RowMatch: {
		spec: {
			id: 'required',
			show: 'required',
			trusted: 'required'
		} satisfies BodySpec<RowMatch>
	},
	CandidatesArgs: {
		spec: {
			row: 'required',
			title: 'required',
			current: 'required',
			query: 'required',
			episode: 'required'
		} satisfies BodySpec<CandidatesRequest>
	},
	CardLinesArgs: { spec: { rows: 'required' } satisfies BodySpec<CardLinesBody> },
	CardRow: {
		spec: {
			id: 'required',
			guessed_from: 'required',
			show: 'required',
			guess: 'required',
			named: 'required'
		} satisfies BodySpec<CardLineRow>
	},
	VerdictArgs: {
		spec: {
			page: 'required',
			show: 'required',
			trusted: 'required',
			named: 'required',
			asks_guess: 'required',
			carried: 'required',
			picked: 'required',
			in_player: 'required'
		} satisfies BodySpec<VerdictRequest>
	},
	SwitchArgs: {
		spec: {
			pick: 'required',
			card: 'required',
			episode: 'required',
			episode_count: 'required',
			part_way: 'required',
			mode: 'optional',
			version: 'optional'
		} satisfies BodySpec<SwitchEpisodeRequest>
	}
};

// — The enums, each list proven to be exactly its renderer type ————

const UNSETTLED = ['refused', 'unanswered', 'past_affinity', 'superseded'] as const;
same<(typeof UNSETTLED)[number], UnsettledReason>(true);
const PLAYER_KINDS = ['mpv', 'vlc', 'iina', 'custom'] as const;
same<(typeof PLAYER_KINDS)[number], ExternalPlayerKind>(true);
const SEARCH_ORDERS = ['relevance', 'year', 'rating'] as const;
same<(typeof SEARCH_ORDERS)[number], SearchOrder>(true);
const LIST_STATUSES = [
	'planning',
	'watching',
	'completed',
	'paused',
	'dropped',
	'rewatching'
] as const;
same<(typeof LIST_STATUSES)[number], ListStatus>(true);
same<EntryView['status'], ListStatus>(true);
same<ListEntry['status'], ListStatus>(true);
const PROVIDERS = ['anilist', 'mal', 'inhouse'] as const;
same<(typeof PROVIDERS)[number], Provider>(true);
same<UserProfile['provider'], Provider>(true);
same<ListEntry['provider'], Provider>(true);
const PKCE_METHODS = ['plain', 'S256'] as const;
same<(typeof PKCE_METHODS)[number], PkceWire['method']>(true);
same<(typeof MEDIA_KINDS)[number], CreateSessionResponse['media_kind']>(true);
same<(typeof VERSION_KINDS)[number], VersionInfo['kind']>(true);
same<ExternalPlayerKind, Config['external_player_kind']>(true);
same<SidecarTrack, SessionSubtitle>(true);
const PROGRESS_KINDS = ['searching', 'matched', 'links_fetched', 'still_working'] as const;
same<(typeof PROGRESS_KINDS)[number], PlayProgress['kind']>(true);
const LINK_WARNINGS = ['season', 'episode'] as const;
same<(typeof LINK_WARNINGS)[number], LinkWarning>(true);
const WATCH_ORDERS = ['linked', 'released'] as const;
same<(typeof WATCH_ORDERS)[number], WatchOrder>(true);
const STRIP_KINDS = ['run', 'side'] as const;
same<(typeof STRIP_KINDS)[number], StripKind>(true);
const SEAMS = ['from', 'into'] as const;
same<(typeof SEAMS)[number], Seam>(true);
same<OfferWithheld['reason'], (typeof OFFER_WITHHELD_REASONS)[number]>(true);
same<NonNullable<ShowOffer['unsettled']>, (typeof OFFER_UNSETTLED)[number]>(true);
same<DubCheck['state'], (typeof DUB_CHECK_STATES)[number]>(true);
same<GuessSettle['state'], (typeof GUESS_SETTLE_STATES)[number]>(true);
same<Unasked['why'], (typeof UNASKED_WHY)[number]>(true);
const OFFER_KINDS = ['guess', 'again'] as const;
same<(typeof OFFER_KINDS)[number], NonNullable<LinkVerdict['offer']>>(true);

const ENUMS: Record<string, readonly string[]> = {
	MediaKind: MEDIA_KINDS,
	VersionKind: VERSION_KINDS,
	UnsettledReason: UNSETTLED,
	ExternalPlayerKind: PLAYER_KINDS,
	SearchOrder: SEARCH_ORDERS,
	ListStatus: LIST_STATUSES,
	'EntryView.status': LIST_STATUSES,
	ProviderKind: PROVIDERS,
	PkceMethod: PKCE_METHODS,
	Lane: LANES,
	LinkWarning: LINK_WARNINGS,
	OfferKind: OFFER_KINDS,
	UnaskedWhy: UNASKED_WHY,
	WatchOrder: WATCH_ORDERS,
	StripKind: STRIP_KINDS,
	Seam: SEAMS,
	HeroArt: HERO_ARTS,
	HeroTakenBecause: HERO_TAKEN_BECAUSE,
	HeroSkippedBecause: HERO_SKIPPED_BECAUSE,
	OnboardingKind: ONBOARDING_KINDS,
	OnboardingSurface: ONBOARDING_SURFACES,
	OnboardingMoment: ONBOARDING_MOMENTS,
	OfferWithheldReason: OFFER_WITHHELD_REASONS,
	OfferUnsettled: OFFER_UNSETTLED,
	DubCheckState: DUB_CHECK_STATES,
	GuessSettleState: GUESS_SETTLE_STATES
};

// — The error envelope ——————————————————————————————————————————————

const ERROR_SPEC = {
	kind: 'string',
	key: '?string',
	detail: '?string',
	status: '?number',
	retry_after_secs: '?number|null',
	refused_by: '?string',
	binary: '?string',
	stage: '?string',
	host: '?string|null',
	sub_served: '?boolean'
} satisfies Spec<AniErrorPayload>;

/** The error kinds the renderer compares an error's `kind` against,
 *  kept by hand: a comparison added elsewhere is held once listed here. */
const ERROR_KINDS_NAMED = [
	'config',
	'episode_unavailable',
	'ffmpeg_missing',
	'gate_refused',
	'io',
	'network',
	'no_dub',
	'no_results',
	'parse_failed',
	'player_spawn_failed',
	'rate_limited',
	'scraper',
	'stream_server_failed',
	'syncplay_spawn_failed',
	'timeout',
	'transfer_timeout',
	'upstream'
];

// — The tests ———————————————————————————————————————————————————————

describe('the renderer holds the backend wire contract', () => {
	it('names a renderer type for every response, body and enum the backend publishes', () => {
		expect(sorted(Object.keys(RESPONSES))).toEqual(sorted(Object.keys(CONTRACT.responses)));
		expect(sorted(Object.keys(REQUESTS))).toEqual(sorted(Object.keys(CONTRACT.requests)));
		expect(sorted(Object.keys(ENUMS))).toEqual(sorted(Object.keys(CONTRACT.enums)));
	});

	it.each(Object.keys(CONTRACT.responses))('response %s', (name) => {
		const { full, min } = CONTRACT.responses[name];
		expect(responseDrift(name, [full, min], RESPONSES[name] ?? {})).toEqual([]);
	});

	it.each(Object.keys(CONTRACT.requests))('request body %s', (name) => {
		const entry = REQUESTS[name] ?? { spec: {} };
		expect(requestDrift(name, CONTRACT.requests[name], entry.spec, entry.unsent)).toEqual([]);
	});

	it.each(Object.keys(CONTRACT.enums))('enum %s', (name) => {
		expect(sorted(ENUMS[name] ?? [])).toEqual(sorted(CONTRACT.enums[name]));
	});

	it('the progress kinds are the backend progress lines', () => {
		const lines = Object.keys(CONTRACT.responses)
			.filter((n) => n.startsWith('ProgressLine.'))
			.map((n) => n.slice('ProgressLine.'.length));
		expect(sorted(PROGRESS_KINDS)).toEqual(sorted(lines));
	});

	it('the error envelope declares every field an error carries', () => {
		// The backend always sends `key`; the type leaves it optional for
		// the `{ kind, status }` api.ts builds from a body that is not JSON.
		expect(responseDrift('AniErrorPayload', CONTRACT.errors, ERROR_SPEC, ['key'])).toEqual([]);
	});

	it('every error kind the renderer names is one the backend sends', () => {
		const sent = new Set(CONTRACT.errors.map((e) => e.kind));
		expect(ERROR_KINDS_NAMED.filter((k) => !sent.has(k))).toEqual([]);
	});

	it('the Watch Later bridge cap is the backend cap', () => {
		expect(WATCH_LATER_BRIDGE_MAX_IDS).toBe(CONTRACT.constants.WATCH_LATER_BRIDGE_MAX_IDS);
	});

	it("a download's range ends where the backend opens one whose count is unknown", () => {
		expect(RANGE_FALLBACK_CAP).toBe(CONTRACT.constants.DOWNLOAD_FALLBACK_END);
	});

	it('the secret, refill and facts headers are the backend names, and the secret has no query name', () => {
		expect({ SECRET_HEADER, REFILL_HEADER, FACTS_HEADER }).toEqual({
			SECRET_HEADER: CONTRACT.names.INTERNAL_SECRET_HEADER,
			REFILL_HEADER: CONTRACT.names.REFILL_HEADER,
			FACTS_HEADER: CONTRACT.names.FACTS_HEADER
		});
		expect(Object.keys(CONTRACT.names).sort()).toEqual([
			'FACTS_HEADER',
			'INTERNAL_SECRET_HEADER',
			'REFILL_HEADER'
		]);
	});

	it.each(MEDIA_KINDS)('a %s session plays at the URL the backend gives it', (kind) => {
		const { base, session, urls } = CONTRACT.media_urls;
		expect(buildMediaUrl(base, session, kind)).toBe(urls[kind]);
	});
});

// — The checks catch what they are for ——————————————————————————————

describe('responseDrift', () => {
	const full = { a: 'x', b: null, c: [1], d: true };
	const min = { a: 'x', b: null, c: [] };

	it('passes a spec that says what the samples show', () => {
		expect(
			responseDrift('T', [full, min], { a: 'string', b: 'null', c: 'number[]', d: '?boolean' })
		).toEqual([]);
	});

	it('names a field the backend sends and the type lacks', () => {
		expect(responseDrift('T', [full, min], { a: 'string', b: 'null', c: 'number[]' })).toEqual([
			'T.d: sent, but the type does not declare it'
		]);
	});

	it('names a field the type declares and the backend never sends', () => {
		expect(
			responseDrift('T', [full, min], {
				a: 'string',
				b: 'null',
				c: 'number[]',
				d: '?boolean',
				e: '?string'
			})
		).toEqual(['T.e: declared, but the backend never sends it']);
	});

	it('names optionality that disagrees, either way', () => {
		expect(
			responseDrift('T', [full, min], { a: '?string', b: 'null', c: 'number[]', d: 'boolean' })
		).toEqual([
			'T.a: always sent, but the type marks it optional',
			'T.d: left out of some answers, but required'
		]);
	});

	it('names kinds that disagree, either way', () => {
		expect(
			responseDrift('T', [full, min], {
				a: 'string|null',
				b: 'null',
				c: 'string[]',
				d: '?boolean'
			})
		).toEqual([
			'T.a: the backend sends string, the type says null|string',
			'T.c: the backend sends number[], the type says string[]'
		]);
	});

	it('lets a named field stay optional though always sent', () => {
		expect(
			responseDrift('T', [full, min], { a: '?string', b: 'null', c: 'number[]', d: '?boolean' }, [
				'a'
			])
		).toEqual([]);
	});
});

describe('requestDrift', () => {
	const backend = { accepts: ['a', 'b', 'c'], requires: ['a'] };

	it('passes a body that sends what the backend reads', () => {
		expect(requestDrift('B', backend, { a: 'required', b: 'optional' }, ['c'])).toEqual([]);
	});

	it('names a field the backend does not read', () => {
		expect(
			requestDrift('B', backend, { a: 'required', b: 'optional', z: 'optional' }, ['c'])
		).toEqual(['B.z: sent, but the backend reads no such field']);
	});

	it('names a required field the type may leave out', () => {
		expect(requestDrift('B', backend, { a: 'optional', b: 'optional' }, ['c'])).toEqual([
			'B.a: the backend requires it, the type may leave it out'
		]);
	});

	it('names a field the backend reads that the type neither sends nor lists', () => {
		expect(requestDrift('B', backend, { a: 'required', b: 'optional' })).toEqual([
			'B.c: the backend reads it, the type does not declare it'
		]);
	});

	it('names a stale unsent entry', () => {
		expect(requestDrift('B', backend, { a: 'required', b: 'optional' }, ['c', 'y'])).toEqual([
			'B.y: listed as unsent, but the backend reads no such field'
		]);
	});
});
