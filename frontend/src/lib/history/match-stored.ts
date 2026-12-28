// Step 0 of a Continue row's Kitsu resolution: the mapping stored for
// the row's show id, split from match.ts so its sequencing stays
// readable and inside the complexity ratchet.

import {
	allmangaKitsuMapDelete,
	allmangaKitsuMapGet,
	allmangaKitsuMapPlayed,
	kitsuAnimeDetail,
	type KitsuAnimeRef,
	type ReadOptions
} from '$lib/api';
import { cachedBindingVerdict, onlyTitleInDoubt, type ResumeTarget } from './resolve';
import { readOpts } from './read-opts';
import { kitsuEntryGone } from './entry-gone';
import { saveQuietly } from '$lib/account/quiet-save';

/** The stored mapping for the row's show id when it can stand as the
 *  answer, and whether a real play stored it, else null and the row
 *  resolves on. Every endpoint failure is the same as finding nothing,
 *  noted on `read` unless Kitsu answered the id gone, and a played read
 *  that fails is the same as no play, noted on `read` as a trust that
 *  could not be read.
 *
 *  The played read runs after the mapping was read and its entry
 *  fetched, and a watch in between can store another mapping with its
 *  own mark. The read names the id its mark vouches for; a different
 *  id means the mapping changed underneath, and the binding this load
 *  holds stays a guess. */
export async function storedBinding(
	preliminary: ResumeTarget,
	opts: ReadOptions = {},
	read: { unread?: true; trustUnread?: true } = {}
): Promise<{ ref: KitsuAnimeRef; played: boolean } | null> {
	if (!preliminary.allmangaShowId) return null;
	let kitsuId: string | null;
	let cached: KitsuAnimeRef;
	try {
		kitsuId = await allmangaKitsuMapGet(preliminary.allmangaShowId, ...readOpts(opts));
		if (!kitsuId) return null;
		cached = await kitsuAnimeDetail(kitsuId, ...readOpts(opts));
	} catch (e) {
		// The endpoint is down or the stored id is stale. A failure that
		// is not Kitsu answering the id gone leaves the match, and whether
		// a play stored it, unread.
		if (!kitsuEntryGone(e)) Object.assign(read, { unread: true, trustUnread: true });
		return null;
	}
	const verdict = cachedBindingVerdict(cached, preliminary, true);
	const played = () =>
		allmangaKitsuMapPlayed(preliminary.allmangaShowId, ...readOpts(opts)).then(
			(id) => id === kitsuId,
			// No play is known: whether one stored the mapping is unread.
			() => {
				read.trustUnread = true;
				return false;
			}
		);
	if (verdict === 'trust') return { ref: cached, played: await played() };
	if (verdict === 'evict') {
		// Provably wrong (a music entry). Awaited: the enrichment step
		// reads this same reverse cache first, so the delete must commit
		// before the row falls through to it. A failing delete is
		// tolerated, and tried again quietly while the card goes on
		// ($lib/account/quiet-save). It names the id judged: a mapping a
		// play stored while the detail was in flight, or since, is not
		// this one, and stays.
		const showId = preliminary.allmangaShowId;
		const judged = kitsuId;
		await saveQuietly('continue: a wrong mapping removal', () =>
			allmangaKitsuMapDelete(showId, judged)
		).first;
		return null;
	}
	// A provider title Kitsu does not use doubts the right binding on
	// its title alone ("There Is Also a Hole in the Student
	// Organization!" for Seitokai ni mo Ana wa Aru!). The binding a play
	// stored is the show the user played, so it stands; a guess an
	// earlier resolve stored does not.
	if (!onlyTitleInDoubt(cached, preliminary, true)) return null;
	return (await played()) ? { ref: cached, played: true } : null;
}
