/**
 * History → Kitsu resolver.
 *
 * A history row that records the Kitsu id of the show played needs
 * none of this: `resolveKitsuMatch` reads that entry and matches
 * nothing. What follows serves rows written before history recorded
 * it.
 *
 * The provider sometimes splits one Kitsu anime across several
 * shows (Stone Ocean Part 1 / Part 2 / Part 3 in the provider, where on
 * Kitsu the structure varies — sometimes one parent, sometimes three
 * separate entries). The Continue Watching cards for those entries
 * used to render identically; this resolver is the choke point that
 * keeps each card's display surface tied to the user's hsts entry.
 *
 * Today's implementation only uses entry.title for display
 * disambiguation and a direct episode mapping. We tried a cour-offset
 * heuristic ((cour-1) × courSize + ep) on the assumption that Kitsu
 * collapses multi-cour shows; it didn't survive contact with the
 * Stone Ocean test case (Kitsu's entry only has the first cour, so
 * "ep 16" routed to nothing and the page rendered placeholders). The
 * cour fields are still computed and stored on the target so the
 * UI can show "Part N" badges if desired, but kitsuEpisode is now a
 * direct passthrough of displayEpisode.
 *
 * When the history row's own title is too thin to search on, the
 * recovery path lives on the backend at `resolve_allmanga_show_id`,
 * reached from here through the `kitsuResolveAllmangaShowId` IPC as
 * the last step in `resolveKitsuMatch`. It tries two things in
 * order: the stored reverse mapping, then — for rows keyed on a
 * provider slug — a Kitsu search built from the slug's own words,
 * since `one-piece-69` carries the title it needs, taking no hit whose
 * titles share too few of them (title-words.ts). Anything else is a
 * row from the retired provider, and those resolve only from a stored
 * mapping: their alias source went away with the provider, so an
 * unmapped one returns null and Continue Watching renders the bare
 * title.
 *
 * NOTE: anime-offline-database (Manami) is not a way around that last
 * case. It indexes AniList / MAL / Kitsu / AniDB and never carried the
 * retired provider's show ids, which are exactly the ids those rows
 * are keyed on.
 */

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { sharesWords } from './title-words';
import { namedCandidates, rowYear } from './pick-rank';
import { courNumber, entryNames, namesTheEntry } from './same-name';

/** Kitsu's `page[limit]` hard cap on the episodes endpoint. */
export const EPISODES_KITSU_PAGE_SIZE = 20;

export interface ResumeTarget {
	/** What Continue Watching renders for the show name. Prefers Kitsu's
	 *  canonical_title when a match is available so this surface agrees
	 *  with the detail page (the user navigates from one to the other
	 *  and they need to read as the same show). Falls back to the
	 *  history entry when there's no Kitsu match, with the legacy
	 *  "(N episodes)" parenthetical stripped if the row carries one.
	 *
	 *  Cours stay distinct because Kitsu typically gives each cour its
	 *  own entry (`Stone Ocean` vs `Stone Ocean Part 2`); the EP number
	 *  on the card disambiguates further. */
	displayTitle: string;
	/** Title to feed into Kitsu's text search. Verbatim copy of
	 *  displayTitle today — Kitsu often stores multi-cour shows as
	 *  separate entries (Part 1, Part 2, …), and stripping the suffix
	 *  collapsed Stone Ocean Part 2 onto Part 1's 12-episode page.
	 *  Kept distinct from displayTitle so a future implementation
	 *  (offline-DB lookup) can diverge them without churning call
	 *  sites. */
	searchTitle: string;
	/** The episode number the user remembers (provider-relative). */
	displayEpisode: number;
	/** Cour size read from a legacy row's "(N episodes)" tail. Null
	 *  whenever the tail is absent, which is every row written since
	 *  the provider migration — the native writer does not append one.
	 *  Callers must treat null as "unknown", not as "zero". */
	courSize: number | null;
	/** Detected cour index. 1 when no Part/Cour/Season suffix is
	 *  found at the end of the title, which is most shows. */
	cour: number;

	/** Kitsu match (or null). When null the card has nowhere
	 *  meaningful to navigate; caller should route to /search. */
	kitsuId: string | null;
	/** The episode number translated into Kitsu's numbering. Equals
	 *  `displayEpisode` for single-cour shows; offset by
	 *  `(cour − 1) × courSize` when a cour suffix was detected. */
	kitsuEpisode: number | null;

	/** Diagnostic — which branch of the resolver fired. Surfaced in
	 *  case we want to log misses or tag cards visually. */
	mappingNote: 'direct' | 'no-kitsu-match';

	/** provider show id from history column 2. Used by the
	 *  resolver as a deterministic key for the
	 *  `(show_id → kitsu_id)` reverse-mapping cache, which beats
	 *  fuzzy-text-searching the (sometimes typo'd) provider title. */
	allmangaShowId: string;

	/** Kitsu id the history row recorded for the show the user played.
	 *  When present it is the answer: Continue Watching reads that entry
	 *  and matches nothing. Null for rows written before history
	 *  recorded it, which keep the matching fallback. */
	recordedKitsuId: string | null;
	/** The release year the row names (`rowYear`), or null. */
	year: number | null;
}

/** Matches a `Part N` / `Cour N` / `Season N` token (a space before the
 *  number or none, as the backend reads it) at the *end* of
 *  the title. Anchored to end so "JoJo Part 6: Stone Ocean" doesn't
 *  trip on the mid-title "Part 6" — that "Part" refers to the parent
 *  series, not the cour. Only a trailing match is treated as a cour
 *  disambiguator. */
const COUR_SUFFIX_RE = /(?:^|[\s:])(?:Part|Cour|Season)\s*(\d+)\s*$/i;

/** Ordinal-season forms — "Foo 2nd Season", "Foo 4th Part" — where the index
 *  precedes the cour word. */
const COUR_ORDINAL_NUM_RE = /(?:^|[\s:])(\d+)(?:st|nd|rd|th)\s+(?:Part|Cour|Season)\s*$/i;

/** Spelled-out ordinal-season forms — "Foo Second Season", "Foo Fourth Part". */
const COUR_ORDINAL_WORD_RE =
	/(?:^|[\s:])(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(?:Part|Cour|Season)\s*$/i;

const ORDINAL_TO_NUMBER: Record<string, number> = {
	first: 1,
	second: 2,
	third: 3,
	fourth: 4,
	fifth: 5,
	sixth: 6,
	seventh: 7,
	eighth: 8,
	ninth: 9,
	tenth: 10
};

/** Detect the cour index from a (tail-stripped) title. Recognizes "Season 2",
 *  "2nd Season", and "Second Season" (plus Part/Cour); 1 when none match. */
export function parseCour(stripped: string): number {
	// A number past what the backend holds is no cour there: the first.
	const numeric = stripped.match(COUR_SUFFIX_RE);
	if (numeric) return courNumber(numeric[1]) ?? 1;
	const ordinalNum = stripped.match(COUR_ORDINAL_NUM_RE);
	if (ordinalNum) return courNumber(ordinalNum[1]) ?? 1;
	const ordinalWord = stripped.match(COUR_ORDINAL_WORD_RE);
	if (ordinalWord) return ORDINAL_TO_NUMBER[ordinalWord[1].toLowerCase()] ?? 1;
	return 1;
}

const NUMBER_TO_ORDINAL: Record<number, string> = Object.fromEntries(
	Object.entries(ORDINAL_TO_NUMBER).map(([word, n]) => [n, word])
);

/** Slug-cour matcher tolerant of every Kitsu ordering: "…-season-2", the
 *  numeric ordinal "…-2nd-season" / "…-2-season", and the spelled ordinal
 *  "…-second-season". Used to confirm a cached anime's slug carries the cour
 *  the history entry expects. The spelled form matters because Kitsu slugs
 *  sometimes write it out — without it a valid binding gets evicted and
 *  Continue Watching re-resolves on every load. */
function courSlugRegex(cour: number): RegExp {
	const alts = [`(?:part|cour|season)-${cour}`, `${cour}(?:st|nd|rd|th)?-(?:part|cour|season)`];
	const word = NUMBER_TO_ORDINAL[cour];
	if (word) alts.push(`${word}-(?:part|cour|season)`);
	return new RegExp(`(?:^|-)(?:${alts.join('|')})(?:-|$)`, 'i');
}

/** Title-cour matcher across the forms Kitsu canonical titles use: "Season 2",
 *  "2nd Season", and "Second Season" (plus Part/Cour). Mirrors
 *  {@link courSlugRegex} for the live picker's title fallback. */
function courTitleRegex(cour: number): RegExp {
	const alts = [
		`(?:part|cour|season)\\s+${cour}`,
		`${cour}(?:st|nd|rd|th)\\s+(?:part|cour|season)`
	];
	const word = NUMBER_TO_ORDINAL[cour];
	if (word) alts.push(`${word}\\s+(?:part|cour|season)`);
	return new RegExp(`\\b(?:${alts.join('|')})\\b`, 'i');
}

/** Matches the "(N episodes)" parenthetical, plus the "(YYYY)" release-year
 *  tail some versions added after it. Both are bookkeeping rather than part
 *  of the show's name, and both belong to rows written before the provider
 *  migration: the native writer stores the provider's own card title
 *  verbatim and appends nothing. This is legacy-format compatibility —
 *  kept because those rows are still in users' files, and the year stays
 *  optional because only some of them carry it. */
const EPISODE_TAIL_RE = /\s*\(\s*(\d+)\s+episodes?\s*\)\s*(?:\(\s*\d{1,4}\s*\)\s*)?$/i;

export function resolveHistoryEntry(
	entry: HistoryEntry,
	kitsuMatch: KitsuAnimeRef | null
): ResumeTarget {
	// ep_no is sometimes a range like "1-12"; take the head — but a
	// decimal head ("1.5", a native fractional play) is one episode
	// identity, not a range, and truncating it would display and
	// replay the watched integer episode.
	const epHead =
		entry.ep_no.match(/^\d+(?:\.\d+)?/)?.[0] ??
		((entry.ep_no.split(/[^0-9]+/)[0] ?? entry.ep_no) || entry.ep_no);
	const displayEpisode = parseFloat(epHead) || 1;

	const tailMatch = entry.title.match(EPISODE_TAIL_RE);
	const courSize = tailMatch ? parseInt(tailMatch[1], 10) : null;
	const stripped = entry.title.replace(EPISODE_TAIL_RE, '').trim();

	const cour = parseCour(stripped);
	// searchTitle keeps the cour suffix — see the comment on the
	// interface field for why.
	const searchTitle = stripped;

	const kitsuEpisode = kitsuMatch ? displayEpisode : null;
	const mappingNote: ResumeTarget['mappingNote'] = kitsuMatch ? 'direct' : 'no-kitsu-match';

	// Match the detail page when we have a Kitsu hit; fall through to
	// the stripped history title only when the resolver couldn't find
	// a match (placeholder card destined for /search).
	const kitsuTitle = kitsuMatch?.canonical_title?.trim();
	const displayTitle = kitsuTitle && kitsuTitle.length > 0 ? kitsuTitle : stripped;

	return {
		displayTitle,
		searchTitle,
		displayEpisode,
		courSize,
		cour,
		kitsuId: kitsuMatch?.id ?? null,
		kitsuEpisode,
		mappingNote,
		allmangaShowId: entry.id,
		recordedKitsuId: entry.kitsu_id ?? null,
		// A legacy tail can follow the year ("Show (12 episodes) (2009)")
		// and the search title drops it, so the title as written is read
		// first.
		year: rowYear(entry.title, null) ?? rowYear(searchTitle, entry.key_year)
	};
}

/** Pick the best Kitsu hit for a multi-cour history entry. Kitsu's
 *  text search outranks the more-established Part 1 over its sequels
 *  even when the query carries the cour suffix, so the first hit is
 *  the wrong choice for Stone Ocean Part 2 / Part 3 etc. — it lands
 *  back on Part 1.
 *
 *  Picker walks five checks in priority order, falling through to
 *  the next when the previous yields no candidate:
 *    0. The hits the row names: the ones from the row's year, then
 *       those titled as the row (`namedCandidates` in ./pick-rank.ts);
 *       the checks below choose among what it leaves.
 *    1. Exact slug match against a slug derived from searchTitle.
 *       Kitsu URLs are mechanical (e.g.
 *       `jojo-no-kimyou-na-bouken-part-6-stone-ocean-part-2`); when
 *       the slug we'd derive is one of the returned hits, we're
 *       sure that's the right entry.
 *    2. Cour token in slug — `…-part-N(-|$)` / `…-cour-N…` /
 *       `…-season-N…` — same anchor logic in slug form. Slug is
 *       always Latinscript, which dodges Japanese-titled hits.
 *    3. Cour token in canonical_title — `\b(part|cour|season)\s+N\b`
 *       with word-boundary anchoring so JoJo "Part 6" doesn't false-
 *       match cour 6 of an unrelated entry.
 *    4. First hit (the existing default).
 *  Single-cour entries skip 2-3 and use the slug-then-first-hit path. */
/** Mechanical slug derivation matching Kitsu's URL pattern: lowercase,
 *  non-alphanum runs collapsed to a single `-`, leading/trailing
 *  hyphens stripped. Exported because the title-match resolver also
 *  needs it for the slug-fallback IPC call. */
export function deriveSlug(s: string): string {
	return s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

/** Kitsu `subtype` for a music video / song clip. The app offers none:
 *  Kitsu lists far more of them than the provider serves (the
 *  source walked then played about 20 of the 81 it listed on
 *  2026-11-16), so the backend
 *  drops them from every Kitsu list it answers (search and slug
 *  lookups included), the detail page holds one unavailable, and the
 *  guesses here pass one over. No play therefore starts from a music
 *  entry and no resolve stores one, so a stored mapping or title match
 *  naming one is never a show the app played. A row that recorded the
 *  entry it played is read by that id and never judged here, unless
 *  Kitsu answers the entry gone, when it resolves as a row with no id
 *  does. The
 *  YOASOBI "Idol" MV (Kitsu `music`) is the canonical offender.
 *  Case-insensitive. */
export function isMusicSubtype(subtype: string | null): boolean {
	return (subtype ?? '').toLowerCase() === 'music';
}

/** Min weaker-direction token coverage for two titles to be treated as the
 *  same show. Tuned to reject the Idol poison (one generic shared word) while
 *  accepting typo stubs that share a distinctive token ("Nato"/"Naruto"
 *  Shippuuden ≈ 0.5). */
const TITLE_OVERLAP_MIN = 0.34;

/** Structural cour words — always dropped; two unrelated shows can both be a
 *  "Season 2", so the word carries no identity. */
const COUR_WORDS = new Set(['season', 'seasons', 'part', 'parts', 'cour']);

/** Spelled-out ordinals ("Second Season" ≡ "2nd Season"). Treated as a cour
 *  index only when adjacent to a cour word (see below) — a bare "Second" that
 *  isn't a cour marker stays. */
const ORDINAL_WORDS = new Set([
	'first',
	'second',
	'third',
	'fourth',
	'fifth',
	'sixth',
	'seventh',
	'eighth',
	'ninth',
	'tenth'
]);

/** English articles — carry no identity, so two unrelated shows sharing only
 *  "the" ("The Reflection" vs "The SoulTaker") must not count as a match. */
const STOP_WORDS = new Set(['the', 'a', 'an']);

/** Generic media-format words. Two unrelated movies/OVAs/specials both carry
 *  "movie"/"ova"/"special" (plus a sequel number like "Movie 2"), so the word
 *  is no identity — counting it as overlap lets "Gintama Movie 2" look like
 *  "Naruto Movie 2". Stripped only when NOT the leading token, so a title whose
 *  identity IS the word ("Special A") keeps it. */
const MEDIA_FORMAT_WORDS = new Set([
	'movie',
	'movies',
	'film',
	'films',
	'ova',
	'ovas',
	'oad',
	'oads',
	'ona',
	'onas',
	'special',
	'specials'
]);

/** A cour INDEX: a bare number ("2"), a numeric ordinal ("2nd"/"21st"), or a
 *  spelled ordinal. Stripped only when it sits beside a cour word, so a
 *  distinctive numeric title like "86" or "Mob Psycho 100" survives. */
function isCourIndexToken(t: string): boolean {
	return /^\d+$/.test(t) || /^\d+(st|nd|rd|th)$/.test(t) || ORDINAL_WORDS.has(t);
}

function titleTokens(s: string): Set<string> {
	const raw = s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	// Drop cour words and the cour index immediately beside them ("Season 2",
	// "2nd Season"), but keep standalone numbers that are the title's identity.
	// Also drop a non-leading media-format word + its trailing sequel number
	// ("… Movie 2", "… OVA") so two unrelated movies don't match on "movie"/"2".
	const keep = raw.map(() => true);
	for (let i = 0; i < raw.length; i++) {
		if (COUR_WORDS.has(raw[i])) {
			keep[i] = false;
			if (i > 0 && isCourIndexToken(raw[i - 1])) keep[i - 1] = false;
			if (i + 1 < raw.length && isCourIndexToken(raw[i + 1])) keep[i + 1] = false;
		} else if (i > 0 && MEDIA_FORMAT_WORDS.has(raw[i])) {
			keep[i] = false;
			if (i + 1 < raw.length && /^\d+$/.test(raw[i + 1])) keep[i + 1] = false;
		}
	}
	// Also drop articles always — they're not identity evidence.
	return new Set(raw.filter((_, i) => keep[i] && !STOP_WORDS.has(raw[i])));
}

/** Whether the provider/hsts title is specific enough that a near-zero overlap
 *  with the Kitsu titles is real evidence of a mismatch. The provider indexes some
 *  shows under terse stubs ("1P" for One Piece) that share no token with the
 *  canonical title yet are correct — those carry no signal, so we never judge
 *  them. Informative = ≥2 tokens, or a single token ≥5 chars. */
function titleIsInformative(tokens: Set<string>): boolean {
	if (tokens.size >= 2) return true;
	if (tokens.size === 1) {
		const t = [...tokens][0];
		// A purely numeric title ("86") is distinctive identity despite being
		// short — judge it. Short alphanumeric stubs ("1P") stay unjudged.
		return t.length >= 5 || /^\d+$/.test(t);
	}
	return false;
}

/**
 * A *tripwire* (not the verdict) for whether a provider title and a Kitsu ref
 * plausibly name the same show. Used only to reject a poisoned reverse-map /
 * title-match binding (e.g. the Love Live movie's provider id bound to the
 * YOASOBI "Idol" music video) and fall through to a fresh resolution — never to
 * choose the final match, so a false reject costs one extra resolution. A
 * reverse-map binding a play stored survives a reject on its title alone
 * (match-stored.ts): a provider title Kitsu does not use rejects the right
 * binding, and nothing a re-resolution finds is better evidence than the play.
 * Stubs are never judged at all — see the token rule below.
 *
 * Compares the provider title's tokens against every Kitsu title (canonical +
 * localized variants + de-slugged slug), scoring the best alias by the WEAKER
 * of the two coverage directions so a short title being a subset of a long one
 * ("Idol" ⊂ "…School Idol…") doesn't pass. Returns true — don't reject — when
 * the provider title is an uninformative stub or no Kitsu title is comparable.
 */
export function titlesPlausiblySameShow(providerTitle: string, ref: KitsuAnimeRef): boolean {
	// Only a REFUTED identity rejects. A binding that carries other
	// evidence should not be thrown away because the titles could not
	// be compared — which is what 'unjudged' means.
	return titleIdentity(providerTitle, ref) !== 'refuted';
}

/** Whether the titles say these are the same show, say they are not,
 *  or say nothing at all. The third is a real and distinct outcome:
 *  a provider stub like '1P' has no tokens worth comparing, and a
 *  hit can carry no usable title of its own. Callers with other
 *  evidence treat 'unjudged' as acceptable; a caller relying on
 *  identity ALONE must require 'proven'. */
export type TitleIdentity = 'proven' | 'refuted' | 'unjudged';

export function titleIdentity(providerTitle: string, ref: KitsuAnimeRef): TitleIdentity {
	const a = titleTokens(providerTitle.replace(EPISODE_TAIL_RE, ''));
	if (!titleIsInformative(a)) return 'unjudged';
	const candidates: string[] = [];
	if (ref.canonical_title) candidates.push(ref.canonical_title);
	if (ref.titles) candidates.push(...Object.values(ref.titles));
	if (ref.slug) candidates.push(ref.slug.replace(/-/g, ' '));
	let sawCandidate = false;
	let best = 0;
	for (const c of candidates) {
		const k = titleTokens(c);
		if (k.size === 0) continue;
		sawCandidate = true;
		let inter = 0;
		for (const t of a) if (k.has(t)) inter++;
		best = Math.max(best, Math.min(inter / a.size, inter / k.size));
	}
	if (!sawCandidate) return 'unjudged';
	return best >= TITLE_OVERLAP_MIN ? 'proven' : 'refuted';
}

/** What to do with a cached Kitsu detail bound to a history entry. `trust` =
 *  return it; `evict` = the binding is provably wrong (drop the cached row on
 *  the reverse-map path); `reresolve` = inconclusive, fall through without
 *  deleting. */
export type CachedBindingVerdict = 'trust' | 'evict' | 'reresolve';

/**
 * Validate a cached the provider→kitsu binding (step 0 reverse-map) or title-match
 * (step 1) before trusting it. Shared so both paths apply the same guards in
 * the same order: episode-count compatibility, then the music/title identity
 * tripwire (see {@link titlesPlausiblySameShow}), then the cour-slug suffix.
 *
 * `trustOnAbsentSlug` differs by caller: the reverse-map (step 0) treats a
 * missing slug as missing evidence and keeps the row (`trust`); the title-match
 * cache (step 1) re-resolves it. `evict` vs `reresolve` only matters to step 0,
 * which deletes the poisoned reverse-map row on `evict`; step 1 falls through on
 * either (there's no title-match delete — step 5 re-Puts a corrected mapping).
 */
export function cachedBindingVerdict(
	cached: KitsuAnimeRef,
	preliminary: ResumeTarget,
	trustOnAbsentSlug: boolean
): CachedBindingVerdict {
	// Music is the one PROVABLY-wrong case — no play starts from a music
	// entry and no resolve picks one (see isMusicSubtype), so a mapping
	// naming one is never a show the app played (the original Idol
	// bug left them) — so it's the only verdict that DELETES the poisoned
	// reverse-map row. Every other signal (title overlap, episode
	// count, cour slug) is a fuzzy guess: a wrong guess there must NOT delete a
	// possibly-valid binding, so it falls through to 'reresolve' (re-search,
	// keep the row) instead. A real poison is overwritten by the corrected
	// mapping on the next resolve, unless a play stored it: the show-id
	// resolve never stores a guess over a play's mapping, which then stands
	// until the next play of the show or its 30 days run out, passed over on
	// every read. A valid binding survives a transient miss
	// (no more deleting "Burichi"→BLEACH and depending on the network alias
	// walk). titlesPlausiblySameShow still gates TRUST so a poison that shares
	// only generic tokens ("Movie 2") re-resolves rather than playing wrong.
	if (isMusicSubtype(cached.subtype)) return 'evict';
	if (!titlesPlausiblySameShow(preliminary.searchTitle, cached)) return 'reresolve';
	if (!isEpisodeCountCompatible(preliminary.courSize, cached.episode_count, cached.status))
		return 'reresolve';
	if (preliminary.cour > 1) {
		if (!cached.slug) return trustOnAbsentSlug ? 'trust' : 'reresolve';
		if (courSlugRegex(preliminary.cour).test(cached.slug)) return 'trust';
		// A slug can mark a later season without a cour suffix
		// ("gintama-2" is Gintama Season 2): an entry Kitsu titles as the
		// provider does names this cour all the same.
		return namesTheEntry(preliminary.searchTitle, entryNames(cached)) ? 'trust' : 'reresolve';
	}
	return 'trust';
}

/** Whether a binding's only doubt is its title: its count and its cour
 *  pass, and the title test alone refutes it. A provider title Kitsu
 *  does not use doubts the right binding this way. */
export function onlyTitleInDoubt(
	cached: KitsuAnimeRef,
	preliminary: ResumeTarget,
	trustOnAbsentSlug: boolean
): boolean {
	if (isMusicSubtype(cached.subtype)) return false;
	if (titlesPlausiblySameShow(preliminary.searchTitle, cached)) return false;
	// The verdict with the title taken out: an empty title is never
	// judged, so what is left is the count and the cour.
	return (
		cachedBindingVerdict(cached, { ...preliminary, searchTitle: '' }, trustOnAbsentSlug) === 'trust'
	);
}

/** Threshold above which courSize is treated as a "definitively
 *  finished long show" — null Kitsu counts get rejected at this size
 *  because long shows almost always have finalized counts in Kitsu.
 *  Below this we accept null counts (ongoing 1-2 cour shows commonly
 *  have null until the season ends). */
export const FINISHED_SHOW_COUR_THRESHOLD = 50;

/** Maximum allowed absolute shortfall in the ongoing-show lane, in
 *  episodes. The provider lags Kitsu's announced total by at most this
 *  many episodes for the same show — anything wider is almost
 *  certainly an unrelated, much-larger franchise. 50 covers every
 *  realistic catch-up scenario (most cours are 12–13 eps; a year-long
 *  show is 24–26; 50 leaves headroom for double-cour announcements
 *  where the provider only has ep 1) while cleanly rejecting accidental
 *  matches like courSize=20 vs Kitsu=400. */
export const ONGOING_SHORTFALL_MAX_EPISODES = 50;

/** Kitsu's `status` for a show that is currently broadcasting. The
 *  other values it serves — `finished`, `tba`, `unreleased`,
 *  `upcoming` — all describe a show that is either over or has not
 *  begun, and only a broadcasting one legitimately has no announced
 *  episode total. */
export function isAiringStatus(status: string | null | undefined): boolean {
	return status === 'current';
}

/** Whether a Kitsu hit's `episode_count` is plausibly the same show
 *  as the user's history record. Reads `courSize`, which only a legacy
 *  row carries; a null one has no count to judge against and every hit
 *  passes.
 *
 *  Asymmetric tolerance:
 *
 *  - **Lenient lane** (`courSize < kitsu`): The provider's streamable
 *    count trails Kitsu's announced total — the typical ongoing-show
 *    shape. Accept any absolute shortfall up to
 *    `ONGOING_SHORTFALL_MAX_EPISODES`. Replaces the older ratio cap
 *    (≤ 0.95), which both let through 20-vs-400 nonsense and
 *    rejected fresh-airing ep-1-of-26 cases at 0.962.
 *  - **Strict lane** (`courSize ≥ kitsu`): The provider reporting more
 *    eps than Kitsu announces is almost always a wrong show
 *    (Burichi 366 fuzzy-matched against Doraemon Movie 14). Allow a
 *    25% relative slack here because Kitsu under-counts recaps and
 *    OVAs sometimes; beyond that it's a different show entirely. */
export function isEpisodeCountCompatible(
	courSize: number | null,
	kitsuEpisodeCount: number | null,
	kitsuStatus?: string | null
): boolean {
	if (courSize == null) return true;
	if (kitsuEpisodeCount == null) {
		// An open-ended show that is STILL AIRING has no total for
		// Kitsu to announce, and that is exactly the shape a
		// four-figure courSize describes: Detective Conan (id 210)
		// and One Piece (id 12) both read episodeCount null with
		// status 'current'. Rejecting them dropped every hit from the
		// candidate list and left the Continue card on its /search
		// fallback for good.
		if (isAiringStatus(kitsuStatus)) return true;
		// The other null is the one this guard was built for: a short
		// unrelated entry a fuzzy title match landed on, countless
		// because it has not aired (Naruto 500 → Duan Nao 2, status
		// 'tba'). Nothing streams a thousand episodes of a show that
		// never started, so a long history stays incompatible with it.
		return courSize <= FINISHED_SHOW_COUR_THRESHOLD;
	}
	const diff = Math.abs(courSize - kitsuEpisodeCount);
	if (diff <= 5) return true;
	if (courSize < kitsuEpisodeCount) {
		// Ongoing-show shortfall — bounded by absolute gap.
		return diff <= ONGOING_SHORTFALL_MAX_EPISODES;
	}
	// Strict over-report lane stays ratio-based.
	const ratio = diff / Math.max(courSize, kitsuEpisodeCount);
	return ratio <= 0.25;
}

/**
 * Whether a search hit may stand as a candidate for this history row.
 *
 * Three of the four tests here reject on evidence the hit itself
 * carries — a music video is never a show the app played (search
 * never offers one, see isMusicSubtype), a hit whose
 * titles share too few words with the row's is a different show
 * (title-words.ts holds the rule), and a count far from the user's is a different
 * show. The fourth exists because the
 * countless-airing lane accepts on no count evidence at all: it only
 * says a broadcasting show legitimately has no announced total, which
 * says nothing about WHICH broadcasting show. Above the threshold,
 * where the count would otherwise have done the rejecting, the hit
 * has to earn its place on title overlap instead — otherwise the
 * first airing countless hit the text search returned wins, and
 * `resolveKitsuMatch` caches its id for a row the user then clicks.
 *
 * Below the threshold nothing changes: a countless hit was always
 * acceptable there, because an ongoing single-cour show has no total
 * yet either.
 */
export function isCandidateForRow(preliminary: ResumeTarget, hit: KitsuAnimeRef): boolean {
	if (isMusicSubtype(hit.subtype)) return false;
	// A hit whose titles share too few words with the row's — under a
	// third of either side's, neither's all in the other — is not the
	// row's show, whatever its count: a text search answers with its closest
	// words, and a row without a count accepts every count, so the count
	// alone once handed "There Is Also a Hole in the Student
	// Organization!" to Here is Greenwood (title-words.ts).
	if (!sharesWords([preliminary.searchTitle], hit)) return false;
	if (!isEpisodeCountCompatible(preliminary.courSize, hit.episode_count, hit.status)) return false;
	if (!acceptedOnAiringStatusAlone(preliminary, hit)) return true;
	// 'proven', not merely not-refuted: this lane has no count
	// evidence to fall back on, so an unjudged title would accept the
	// hit on nothing — and would take a stub like '1P' away from the
	// enrichment step, which resolves from the show id instead of the
	// name and so is the one path that can still place it.
	return titleIdentity(preliminary.searchTitle, hit) === 'proven';
}

/** True for the one lane whose acceptance rests on airing status
 *  rather than on the count: no total, currently broadcasting, and a
 *  history long enough that the count would otherwise have rejected. */
function acceptedOnAiringStatusAlone(preliminary: ResumeTarget, hit: KitsuAnimeRef): boolean {
	return (
		hit.episode_count == null &&
		isAiringStatus(hit.status) &&
		(preliminary.courSize ?? 0) > FINISHED_SHOW_COUR_THRESHOLD
	);
}

export function pickKitsuMatch(
	hits: KitsuAnimeRef[],
	preliminary: ResumeTarget
): KitsuAnimeRef | null {
	if (hits.length === 0) return null;

	// Drop hits that can't be the user's show:
	//  - music videos (subtype `music`): search never offers one, so no
	//    play in the app started from one, and the YOASOBI "Idol" MV must never win
	//    over a real entry;
	//  - hits whose titles share too few words with the row's (Here is
	//    Greenwood, sharing only "is" with "There Is Also a Hole in the
	//    Student Organization!");
	//  - hits whose episode_count is incompatible with the history record
	//    (Burichi 366 → Doraemon Movie 14 (1 ep), fuzzy-matched on "Buriki").
	// When nothing survives, surface null so resolveKitsuMatch falls through
	// to the enrichment step (which resolves from the show id, not the title)
	// instead of the picker landing on a wrong match.
	// The hits the row's year or own title names come before Kitsu's
	// slug: the provider titles Black Clover's TV series "Black Clover",
	// and Kitsu files that slug under its one-episode special. The
	// rules below choose among what is left.
	const candidates = namedCandidates(
		hits.filter((h) => isCandidateForRow(preliminary, h)),
		preliminary.searchTitle,
		preliminary.year
	);
	if (candidates.length === 0) {
		return null;
	}

	const wantSlug = deriveSlug(preliminary.searchTitle);
	if (wantSlug.length >= 4) {
		const slugExact = candidates.find((h) => h.slug === wantSlug);
		if (slugExact) return slugExact;
	}

	if (preliminary.cour <= 1) return candidates[0];

	const slugRe = courSlugRegex(preliminary.cour);
	const courInSlug = candidates.find((h) => slugRe.test(h.slug ?? ''));
	if (courInSlug) return courInSlug;

	const titleRe = courTitleRegex(preliminary.cour);
	const courInTitle = candidates.find((h) => titleRe.test(h.canonical_title ?? ''));
	if (courInTitle) return courInTitle;

	// The picks this order still gets wrong, and the rules tried against
	// them: docs/deferred-work.md, "Some guessed Continue cards still
	// open the wrong show".
	return candidates[0];
}
