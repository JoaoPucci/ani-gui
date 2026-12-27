/**
 * A row that recorded the Kitsu id of the show played resolves to that
 * entry and nothing else, unless Kitsu answers that the entry is gone
 * (a 404 or 410). That row, and rows written before history recorded
 * the id, fall back to matching:
 *
 * Resolves a `ResumeTarget`'s kitsu match against the title-match
 * cache before falling back to a live `kitsuSearch` + `pickKitsuMatch`
 * round-trip. Cache hit → one IPC call (`kitsuAnimeDetail`, also
 * cached). Miss → search + pick + persist, so the next session
 * short-circuits.
 *
 * Errors at any layer fall through to the next strategy and ultimately
 * to `null` — the caller (Continue Watching cards) treats null as "no
 * Kitsu data, render the bare provider title as a card".
 */

import {
	kitsuAnimeBySlug,
	kitsuAnimeDetail,
	kitsuResolveAllmangaShowId,
	kitsuSearch,
	kitsuTitleMatchGet,
	kitsuTitleMatchPut,
	type KitsuAnimeRef,
	type ReadOptions
} from '$lib/api';
import { cachedBindingVerdict, deriveSlug, pickKitsuMatch, type ResumeTarget } from './resolve';
import { storedBinding } from './match-stored';
import { admitted } from './guess-rules';
import { readOpts } from './read-opts';
import { kitsuEntryGone } from './entry-gone';
import { NewestSaves, saveQuietly } from '$lib/account/quiet-save';

export { kitsuEntryGone };

/** The title-match writes still being tried, by the title they store. */
const titleMatches = new NewestSaves();

/** What a title-match write is numbered by among the others: its title,
 *  less a trailing year, and its cour. The backend files the match by
 *  the provider, the title with its year and the cour
 *  (`title_match_store`), so every two writes it stores in one place
 *  share this; two it stores apart may share it too, and then a newer
 *  one lets go of an older one's retries, which costs that write a try
 *  and never stores a stale match. */
function titleMatchKey(searchTitle: string, cour: number | null): string {
	return JSON.stringify([searchTitle.replace(/\s*\(\d{4}\)$/, ''), cour]);
}

/** Resolve a Continue row to its Kitsu entry. */
export async function resolveKitsuMatch(
	preliminary: ResumeTarget,
	opts: ReadOptions = {}
): Promise<KitsuAnimeRef | null> {
	return (await resolveKitsuMatchWithTrust(preliminary, opts)).match;
}

/** Resolve a Continue row to its Kitsu entry, with whether the match
 *  is one a play may record: the row's recorded id, or a mapping a
 *  real play stored. Everything else is a guess.
 *
 *  Every read takes `opts.signal`: the page that asked cancels them
 *  when it goes. A resolution its signal aborted rejects with the
 *  abort, whatever its steps made of the cancelled reads, so it is
 *  never taken for a row with no match. A read that failed on the way
 *  says so (`unread`): the recorded show's detail, the stored mapping or
 *  its show, the title-match cache or its show (not one Kitsu answered
 *  gone), the live search, the show-id enrichment. With no match, none is
 *  known either way. A failure that leaves unknown whether a play stored
 *  the row's mapping — its show or its played mark not read — says that
 *  too (`trustUnread`): whether the row is a guess at all is not known. */
export async function resolveKitsuMatchWithTrust(
	preliminary: ResumeTarget,
	opts: ReadOptions = {}
): Promise<{ match: KitsuAnimeRef | null; trusted: boolean; unread?: true; trustUnread?: true }> {
	const answer = await resolveWithTrust(preliminary, opts);
	opts.signal?.throwIfAborted();
	return answer;
}

async function resolveWithTrust(
	preliminary: ResumeTarget,
	opts: ReadOptions
): Promise<{ match: KitsuAnimeRef | null; trusted: boolean; unread?: true; trustUnread?: true }> {
	// The row recorded the show the user played: read that entry and
	// match nothing. A failed read answers no show rather than a guess
	// that could land on another one — unless Kitsu answers that the
	// entry is gone, when the row is matched as one with no id is.
	if (preliminary.recordedKitsuId) {
		try {
			return {
				match: await kitsuAnimeDetail(preliminary.recordedKitsuId, ...readOpts(opts)),
				trusted: true
			};
		} catch (e) {
			if (!kitsuEntryGone(e)) return { match: null, trusted: false, unread: true };
		}
	}
	// 0) Reverse-mapping lookup: The provider show_id → kitsu_id,
	//    stored by a play, or by the enrichment step below. Wins over
	//    title-match because the show_id is deterministic — the title is
	//    sometimes a typo (the provider's "Nato: Shippuuden" for Naruto
	//    Shippuuden). The binding is validated before it is accepted
	//    (match-stored.ts): older sessions may have persisted a wrong
	//    mapping (Burichi/Buriki fuzzy-matched to Doraemon Movie 14).
	//    Only a mapping a play stored may be recorded on the row.
	//
	//    The remembered title match (step 1) is read beside it, not
	//    after: each read waits its turn on the API lane the rest of
	//    Home shares, and one after the other a cold launch drew such a
	//    row last. It is used only when the mapping does not stand; a
	//    row whose mapping stands spends one request on the lane for it,
	//    which the backend answers from its cache without asking Kitsu.
	// `unread` once a read on the way failed.
	const read: { unread?: true; trustUnread?: true } = {};
	const titleMatch = kitsuTitleMatchGet(
		preliminary.searchTitle,
		preliminary.cour,
		preliminary.allmangaShowId,
		preliminary.year,
		...readOpts(opts)
	);
	// Its failure is read at step 1, or not at all when the mapping
	// stands: never an unhandled rejection.
	titleMatch.catch(() => {});
	const stored = await storedBinding(preliminary, opts, read);
	if (stored) return { match: stored.ref, trusted: stored.played, ...read };
	const match = await guessKitsuMatch(preliminary, titleMatch, opts, read);
	return { match, trusted: false, ...read };
}

/** Steps 1-5: everything below the stored mapping is a guess. */
async function guessKitsuMatch(
	preliminary: ResumeTarget,
	titleMatch: Promise<string | null>,
	opts: ReadOptions,
	read: { unread?: true; trustUnread?: true }
): Promise<KitsuAnimeRef | null> {
	// 1) Cache lookup (`titleMatch`, asked beside step 0). If we've
	//    resolved this title→id before, fetch the (cached, 7d-TTL)
	//    detail and short-circuit.
	//
	//    Defense-in-depth: for cour > 1 entries, validate that the
	//    cached anime's slug ends with `-part-N` / `-cour-N` /
	//    `-season-N`. A stale mapping (e.g. from a prior version
	//    where the picker collapsed sequels onto Part 1) returns
	//    Part 1's anime which fails the slug check; we fall through
	//    to the slug-fetch path and let the resolution rebuild.
	//
	//    Same episode-count compatibility check as step 0: if a
	//    poisoned title-match cache row points at an anime whose
	//    count is incompatible with courSize, drop the cached hit
	//    and force a fresh resolution.
	try {
		const cachedId = await titleMatch;
		if (cachedId) {
			try {
				const cached = await kitsuAnimeDetail(cachedId, ...readOpts(opts));
				// The match was picked at the row's episode then; the rules
				// read the row as it is now, and a failed call trusts it.
				const standing =
					(await admitted(preliminary, [cached], { failed: false }, false, opts)).length > 0;
				if (standing && cachedBindingVerdict(cached, preliminary, false) === 'trust') {
					return cached;
				}
				// Incompatible / implausible / cross-cour → fall through and re-resolve
				// (step 5 re-Puts a corrected title-match row; no title-match delete).
			} catch (e) {
				// Stale id (Kitsu removed the entry) — fall through to a
				// live search and re-cache. Any other failure leaves the
				// match unread, should nothing be found after it.
				if (!kitsuEntryGone(e)) read.unread = true;
			}
		}
	} catch {
		// Cache backend unavailable — degrade to live search, the match
		// unread should nothing be found after it.
		read.unread = true;
	}

	let match: KitsuAnimeRef | null = null;
	// Whether a rule-out call failed this load, leaving its hits unchecked.
	const check = { failed: false };

	// 2) Slug-first for multi-cour entries. Kitsu's `filter[text]`
	//    ranks the most-popular sibling and drops sequels with
	//    Japanese-romanized canonical titles entirely (Stone Ocean
	//    Part 2 is the canonical example: same franchise, different
	//    Kitsu entry, NOT in the text-search response). Our hsts
	//    title slugifies cleanly to Kitsu's URL pattern, so a direct
	//    slug lookup pinpoints the right entry. Single-cour entries
	//    skip this and go straight to the search path — slug-fetching
	//    every Continue Watching row would double the IPC volume on
	//    cold load.
	if (preliminary.cour > 1) {
		const slug = deriveSlug(preliminary.searchTitle);
		if (slug.length >= 4) {
			try {
				const bySlug = await kitsuAnimeBySlug(slug, ...readOpts(opts));
				match = bySlug
					? ((await admitted(preliminary, [bySlug], check, false, opts))[0] ?? null)
					: null;
			} catch {
				// Slug-fetch failure is non-fatal; fall through to search.
			}
		}
	}

	// 3) Live search + pick. Either the slug fallback didn't apply
	//    (cour 1) or it didn't find an entry; let the picker work the
	//    text-search hits the row does not rule out (`admitted`, like
	//    the slug lookup's above).
	if (!match) {
		try {
			const hits = await admitted(
				preliminary,
				await kitsuSearch(preliminary.searchTitle, ...readOpts(opts)),
				check,
				true,
				opts
			);
			match = pickKitsuMatch(hits, preliminary);
		} catch {
			// Kitsu could not be searched: no match is known either way.
			read.unread = true;
			return null;
		}
	}

	// 4) Backend enrichment fallback. Reach here when steps 0-3 all
	//    whiff — typically because the row's stored `name` is a stub
	//    the Kitsu text search can't resolve ("1P" for One Piece,
	//    "Nato: Shippuuden" for Naruto Shippuuden). The backend tries
	//    the show id rather than the name: a provider slug carries its
	//    title in its own words, so `one-piece-69` searches Kitsu for
	//    "one piece", takes no hit whose titles share too few of those
	//    words (title-words.ts), and persists the resolved kitsu_id into
	//    the reverse cache — unless a play's mapping stands there, and
	//    only while this row is still in history — so subsequent calls
	//    short-circuit through step 0. A row from the retired provider
	//    has no such words and no alias source left, so a stub name
	//    there is not recoverable
	//    by this step — those rows depend on having been mapped.
	//
	//    Only fires when there's a provider show_id to enrich AND
	//    earlier paths already failed — title-search hits skip this
	//    branch entirely (verified by the "skips enrichment" test).
	if (!match && preliminary.allmangaShowId) {
		try {
			// bypassCache: step 0 already read + passed over this show's reverse-cache
			// row (count/music/title guard), so the backend must NOT short-circuit
			// on it again — re-resolve from the show id instead.
			match = await kitsuResolveAllmangaShowId(preliminary.allmangaShowId, true, ...readOpts(opts));
		} catch {
			// Enrichment endpoint failure is non-fatal — fall through
			// to the null return below, as a match not known either way.
			read.unread = true;
		}
	}

	// 5) Persist on success so the next session bypasses the lookup.
	//    The backend stores it only while a history row still carries
	//    this title: a row removed while this resolution was out
	//    leaves nothing to match. A pick made while the rules could not
	//    be asked is not stored: it may be one they refuse, and a stored
	//    match is read without asking them again. Not awaited: the card
	//    has its match now, and the write waits its turn on the API lane
	//    behind the strip's other reads. A row whose recorded entry
	//    Kitsu deleted is the exception: the show page finds that row
	//    only through this stored match (history_claim.rs `names`), so
	//    its card waits for the write: a click finds the row once the
	//    match is stored.
	//    A failed write is tried again quietly ($lib/account/quiet-save),
	//    and such a card waits for its first try only. A newer match of
	//    the same title lets go of an older one at its next look.
	if (match && !check.failed && !opts.signal?.aborted) {
		const id = match.id;
		const { searchTitle, cour, allmangaShowId, year } = preliminary;
		const stored = saveQuietly(
			'continue: a title match',
			() => kitsuTitleMatchPut(searchTitle, cour, id, allmangaShowId, year),
			{ stillWanted: titleMatches.begin(titleMatchKey(searchTitle, cour)) }
		);
		if (preliminary.recordedKitsuId) await stored.first;
	}

	return match;
}
