import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import {
	decideLook,
	offeredEpisode,
	type CardText,
	type LookInputs,
	type SettledLook
} from './card-look';
import {
	createLookBook,
	lookKey,
	rememberedEpisode,
	unansweredLook,
	type RememberedCard
} from './look-book';

import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { remembers } from './look-pin';
const proxy = (u: string | null) => (u ? `proxy:${u}` : null);

function ref(id: string, poster: string | null = `https://img/${id}.jpg`): KitsuAnimeRef {
	return kitsuRefAnswer({
		id,
		canonical_title: `Show ${id}`,
		poster_image: poster
			? { tiny: null, small: null, medium: poster, large: null, original: null }
			: null
	});
}

function ep(thumb: string | null, title: string | null = 'An Episode', n = 4): KitsuEpisode {
	return {
		id: `e${n}`,
		canonical_title: title,
		season_number: 1,
		number: n,
		relative_number: n,
		length: 24,
		synopsis: null,
		airdate: null,
		thumbnail: thumb ? { original: thumb } : null
	};
}

const text: CardText = {
	show: 'Show 1',
	tag: 4,
	title: 'An Episode',
	episodeLabel: null,
	range: null
};

/** `text` naming its show alone. */
const showOnly: CardText = {
	show: 'Show 1',
	tag: null,
	title: null,
	episodeLabel: null,
	range: null
};

function inputs(over: Partial<LookInputs> = {}): LookInputs {
	// The card offers episode 4, the episode ep() describes.
	return {
		match: undefined,
		episode: undefined,
		offered: 4,
		capReached: false,
		text: null,
		...over
	};
}

describe('lookKey', () => {
	it('names the row and the episode it records', () => {
		expect(lookKey({ id: 'a', ep_no: '3' })).toBe('a|3');
	});
});

describe('createLookBook', () => {
	it('never swaps a card off the poster it settled on at the cap', () => {
		const book = createLookBook(proxy, new Map());
		const m = ref('1');
		expect(book.look('a', 'a|1', inputs({ match: m })).look).toBeNull();
		const atCap = book.look('a', 'a|1', inputs({ match: m, capReached: true }));
		expect(atCap.look?.image?.src).toBe('proxy:https://img/1.jpg');
		const late = book.look(
			'a',
			'a|1',
			inputs({ match: m, capReached: true, episode: ep('https://t/1.jpg') })
		);
		expect(late.look).toEqual(atCap.look);
		expect(late.instant).toBe(false);
	});

	it('remembers what the details settled on for the next visit, not the cap', () => {
		const remembered = new Map<string, RememberedCard>();
		const book = createLookBook(proxy, remembered);
		const m = ref('1');
		book.look('a', 'a|1', inputs({ match: m, capReached: true }));
		expect(remembered.has('a|1')).toBe(false);
		book.look(
			'a',
			'a|1',
			inputs({ match: m, capReached: true, episode: ep('https://t/1.jpg'), text })
		);
		expect(remembered.get('a|1')).toEqual({
			look: {
				image: { src: 'proxy:https://t/1.jpg', fallback: 'proxy:https://img/1.jpg' },
				matchId: '1',
				episode: 4
			},
			text
		});
	});

	it('draws a remembered card in its final look at once, naming its show and no episode', () => {
		const remembered = new Map<string, RememberedCard>();
		const first = createLookBook(proxy, remembered);
		first.look('a', 'a|1', inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text }));
		const next = createLookBook(proxy, remembered);
		const drawn = next.look('a', 'a|1', inputs());
		expect(drawn.instant).toBe(true);
		expect(drawn.look?.image?.src).toBe('proxy:https://t/1.jpg');
		expect(drawn.text).toEqual(showOnly);
		// Its answer drawn, it names the episode it was drawn with.
		expect(next.look('a', 'a|1', inputs({ match: ref('1') })).text).toEqual(text);
	});

	it('keeps the remembered text until the live details for the offered episode land', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text })
		);
		const book = createLookBook(proxy, remembered);
		book.look('a', 'a|1', inputs());
		// Matched, details not in yet: the live text is a stand-in.
		const standIn: CardText = {
			show: 'Show 1',
			tag: 4,
			title: null,
			episodeLabel: 4,
			range: null
		};
		expect(book.look('a', 'a|1', inputs({ match: ref('1'), text: standIn })).text).toEqual(text);
		// Details for another episode are not this card's either.
		expect(
			book.look('a', 'a|1', inputs({ match: ref('1'), episode: ep(null, 'X', 3), text: standIn }))
				.text
		).toEqual(text);
		const live: CardText = { ...text, title: 'Renamed' };
		expect(
			book.look('a', 'a|1', inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text: live }))
				.text
		).toEqual(live);
	});

	it('keeps the remembered text, for this visit and the next, when its details name no row for want of a count', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text })
		);
		const book = createLookBook(proxy, remembered);
		book.look('a', 'a|1', inputs());
		const untitled: CardText = {
			show: 'Show 1',
			tag: 4,
			title: null,
			episodeLabel: 4,
			range: null
		};
		// The details are in, and name no row: with no count, the page
		// could not tell which row is the episode.
		const noRow = {
			match: ref('1'),
			episode: null,
			episodeFor: 4,
			text: untitled,
			noRowForWantOfCount: true
		} as Partial<LookInputs>;
		expect(book.look('a', 'a|1', inputs(noRow)).text).toEqual(text);
		expect(book.look('a', 'a|1', inputs({ ...noRow, capReached: true })).text).toEqual(text);
		expect(remembered.get('a|1')?.text).toEqual(text);
		// Details that name a row draw the live text, as before. On Home
		// they come only from a count that came before the card was named:
		// one that comes after reads the page by the count it was named by.
		const live: CardText = { ...text, title: 'Renamed' };
		expect(
			book.look('a', 'a|1', inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text: live }))
				.text
		).toEqual(live);
	});

	it('remembers over an earlier visit only the same show and episode, for details that name no row for want of a count', () => {
		const look = (matchId: string, episode: number) => ({ image: null, matchId, episode });
		const noRow = inputs({ match: ref('1'), episode: null, noRowForWantOfCount: true });
		// The earlier visit's line for this show and episode stands.
		expect(remembers({ look: look('1', 4) }, look('1', 4), noRow)).toBe(false);
		// One left for another episode, or another show, does not.
		expect(remembers({ look: look('1', 3) }, look('1', 4), noRow)).toBe(true);
		expect(remembers({ look: look('2', 4) }, look('1', 4), noRow)).toBe(true);
		expect(remembers(undefined, look('1', 4), noRow)).toBe(true);
		// Details that name a row are remembered as before.
		expect(remembers({ look: look('1', 4) }, look('1', 4), inputs({ match: ref('1') }))).toBe(true);
	});

	it('never names the joined episodes it named last visit unless its answer names them too', () => {
		// Last visit the card played a file holding 4 and 5; this visit its
		// answer names episode 4 alone.
		const joined: CardText = { ...text, range: '4–5' };
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text: joined })
		);
		const book = createLookBook(proxy, remembered);
		expect(book.look('a', 'a|1', inputs()).text?.range ?? null).toBeNull();
		const standIn: CardText = { show: 'Show 1', tag: 4, title: null, episodeLabel: 4, range: null };
		expect(
			book.look('a', 'a|1', inputs({ match: ref('1'), text: standIn })).text?.range
		).toBeNull();
	});

	it('draws, once answered, the episodes its answer names, remembered or not', () => {
		fc.assert(
			fc.property(
				fc.option(fc.constantFrom('4–5', '4–6'), { nil: null }),
				fc.option(fc.constantFrom('4–5', '4–6'), { nil: null }),
				fc.boolean(),
				(before, now, detailed) => {
					const remembered = new Map<string, RememberedCard>();
					createLookBook(proxy, remembered).look(
						'a',
						'a|1',
						inputs({
							match: ref('1'),
							episode: ep('https://t/1.jpg'),
							text: { ...text, range: before }
						})
					);
					const book = createLookBook(proxy, remembered);
					book.look('a', 'a|1', inputs());
					const live: CardText = { ...text, title: detailed ? text.title : null, range: now };
					const drawn = book.look(
						'a',
						'a|1',
						inputs({
							match: ref('1'),
							episode: detailed ? ep('https://t/1.jpg') : undefined,
							text: live
						})
					);
					expect(drawn.text?.range ?? null).toBe(now);
				}
			)
		);
	});

	it('resolves afresh when the episode the card offers moves', () => {
		const book = createLookBook(proxy, new Map());
		const m = ref('1');
		const first = book.look('a', 'a|1', inputs({ match: m, episode: ep('https://t/4.jpg') }));
		expect(first.look?.image?.src).toBe('proxy:https://t/4.jpg');
		// The cap refines and the card now offers 5; the page still holds
		// episode 4's details until episode 5's land.
		const between = book.look(
			'a',
			'a|1',
			inputs({ match: m, offered: 5, episode: ep('https://t/4.jpg') })
		);
		expect(between.look).toBeNull();
		const next = book.look(
			'a',
			'a|1',
			inputs({ match: m, offered: 5, episode: ep('https://t/5.jpg', 'Five', 5) })
		);
		expect(next.look).toEqual({
			image: { src: 'proxy:https://t/5.jpg', fallback: 'proxy:https://img/1.jpg' },
			matchId: '1',
			episode: 5
		});
	});

	it('drops a remembered look made for another episode once the match shows which one is offered', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|3',
			inputs({ match: ref('1'), offered: 3, episode: ep('https://t/3.jpg', 'Three', 3), text })
		);
		const book = createLookBook(proxy, remembered);
		expect(book.look('a', 'a|3', inputs()).look?.episode).toBe(3);
		// Episode 3 was finished since: the card offers 4 now.
		expect(book.look('a', 'a|3', inputs({ match: ref('1'), offered: 4 })).look).toBeNull();
		expect(
			book.look('a', 'a|3', inputs({ match: ref('1'), offered: 4, episode: ep('https://t/4.jpg') }))
				.look?.image?.src
		).toBe('proxy:https://t/4.jpg');
	});

	it('does not settle a card that moved on to another episode on the last one\'s "nothing"', () => {
		const book = createLookBook(proxy, new Map());
		const m = ref('1');
		// Episode 4's lookup found nothing; the card now offers 5.
		const stale = book.look(
			'a',
			'a|1',
			inputs({ match: m, offered: 5, episode: null, episodeFor: 4 })
		);
		expect(stale.look).toBeNull();
		const own = book.look(
			'a',
			'a|1',
			inputs({ match: m, offered: 5, episode: ep('https://t/5.jpg', 'Five', 5), episodeFor: 5 })
		);
		expect(own.look?.image?.src).toBe('proxy:https://t/5.jpg');
	});

	it('keeps naming its show, drawn this visit, while where it goes is asked again', () => {
		const book = createLookBook(proxy, new Map());
		const drawn = book.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text })
		);
		expect(drawn.text).toEqual(text);
		// Its answer lapsed and is asked again: the look and the show stay,
		// naming no episode.
		const waiting = book.look('a', 'a|1', inputs());
		expect(waiting.look).toEqual(drawn.look);
		expect(waiting.text).toEqual(showOnly);
	});

	it('names no show it was matched away from while the show it is matched to is not drawn yet', () => {
		const book = createLookBook(proxy, new Map());
		book.look('a', 'a|1', inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text }));
		// Linked to show 2, still airing: its schedule is read before the
		// card draws it.
		const held = book.look('a', 'a|1', inputs({ known: '2' }));
		expect(held.look).toBeNull();
		expect(held.text).toBeNull();
		// Its own show, its answer asked again: kept.
		const book2 = createLookBook(proxy, new Map());
		const drawn = book2.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text })
		);
		const waiting = book2.look('a', 'a|1', inputs({ known: '1' }));
		expect(waiting.look).toEqual(drawn.look);
		expect(waiting.text).toEqual(showOnly);
	});

	it('gives way when the match changes under a look pinned on this page', () => {
		const book = createLookBook(proxy, new Map());
		book.look('a', 'a|1', inputs({ match: ref('1'), episode: null }));
		expect(book.look('a', 'a|1', inputs({ match: ref('2'), episode: null })).look?.matchId).toBe(
			'2'
		);
	});

	it('fades in a look recorded while the card sat on this page as a skeleton', () => {
		const remembered = new Map<string, RememberedCard>();
		const book = createLookBook(proxy, remembered);
		expect(book.look('a', 'a|1', inputs()).look).toBeNull();
		const settled = book.look('a', 'a|1', inputs({ match: ref('1'), episode: null }));
		expect(settled.look).not.toBeNull();
		expect(settled.instant).toBe(false);
	});

	it('drops a remembered look the live match contradicts, and resolves afresh', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look('a', 'a|1', inputs({ match: ref('1'), episode: null }));
		const book = createLookBook(proxy, remembered);
		expect(book.look('a', 'a|1', inputs()).look?.matchId).toBe('1');
		expect(book.look('a', 'a|1', inputs({ match: ref('2') })).look).toBeNull();
		expect(remembered.has('a|1')).toBe(false);
		const fresh = book.look('a', 'a|1', inputs({ match: ref('2'), episode: null }));
		expect(fresh.look?.matchId).toBe('2');
		expect(fresh.instant).toBe(false);
	});

	it('drops a remembered look when the row now matches nothing', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look('a', 'a|1', inputs({ match: ref('1'), episode: null }));
		const book = createLookBook(proxy, remembered);
		expect(book.look('a', 'a|1', inputs()).look?.matchId).toBe('1');
		const now = book.look('a', 'a|1', inputs({ match: null }));
		expect(now.look).toEqual({ image: null, matchId: null, episode: null });
		expect(now.instant).toBe(false);
	});

	it('keeps drawing a remembered card at once when it recovers to the look it was drawn in', () => {
		// Remembered at episode 4's still; this visit's question fails,
		// then is answered with episode 4 again, its details the same.
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text })
		);
		const book = createLookBook(proxy, remembered);
		const before = book.look('a', 'a|1', inputs());
		expect(before.instant).toBe(true);
		book.unanswered('a', ref('1'), 'Show 1');
		const after = book.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text })
		);
		expect(after.look).toEqual(before.look);
		expect(after.instant).toBe(true);
		expect(after.landedOver).toBeNull();
		// And so it stays.
		expect(
			book.look('a', 'a|1', inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text }))
				.instant
		).toBe(true);
		// Its details read again and not yet in: it still names the
		// episode it was answered with.
		const reread = book.look('a', 'a|1', inputs({ match: ref('1'), text }));
		expect(reread.look).toEqual(before.look);
		expect(reread.text).toEqual(text);
	});

	it('keeps a remembered look the live match agrees with', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/1.jpg') })
		);
		const book = createLookBook(proxy, remembered);
		const before = book.look('a', 'a|1', inputs());
		const after = book.look('a', 'a|1', inputs({ match: ref('1'), episode: null }));
		expect(after.look).toEqual(before.look);
		expect(after.instant).toBe(true);
	});

	it('takes a still that lands later for the episode it settled on without one', () => {
		const book = createLookBook(proxy, new Map());
		const m = ref('1');
		const settled = book.look('a', 'a|1', inputs({ match: m, episode: ep(null) }));
		expect(settled.look?.image?.src).toBe('proxy:https://img/1.jpg');
		// A still AniList's pacing held back lands on the same episode.
		const landed = book.look('a', 'a|1', inputs({ match: m, episode: ep('https://t/1.jpg') }));
		expect(landed.look).toEqual({
			image: { src: 'proxy:https://t/1.jpg', fallback: 'proxy:https://img/1.jpg' },
			matchId: '1',
			episode: 4
		});
		expect(landed.landedOver).toEqual(settled.look);
		expect(landed.instant).toBe(false);
	});

	it('takes a landed still after settling at the cap, once the details had none', () => {
		const book = createLookBook(proxy, new Map());
		const m = ref('1');
		book.look('a', 'a|1', inputs({ match: m, capReached: true }));
		const details = book.look(
			'a',
			'a|1',
			inputs({ match: m, capReached: true, episode: ep(null) })
		);
		expect(details.look?.image?.src).toBe('proxy:https://img/1.jpg');
		const landed = book.look(
			'a',
			'a|1',
			inputs({ match: m, capReached: true, episode: ep('https://t/1.jpg') })
		);
		expect(landed.look?.image?.src).toBe('proxy:https://t/1.jpg');
	});

	it('takes a landed still over the two-letter placeholder, which stays under it', () => {
		const book = createLookBook(proxy, new Map());
		const m = ref('1', null);
		const settled = book.look('a', 'a|1', inputs({ match: m, episode: ep(null) }));
		expect(settled.look?.image).toBeNull();
		expect(settled.landedOver).toBeNull();
		const landed = book.look('a', 'a|1', inputs({ match: m, episode: ep('https://t/1.jpg') }));
		expect(landed.look?.image).toEqual({ src: 'proxy:https://t/1.jpg', fallback: null });
		expect(landed.landedOver?.image).toBeNull();
	});

	it('keeps the still it shows when another one turns up, and never drops it', () => {
		const book = createLookBook(proxy, new Map());
		const m = ref('1');
		const shown = book.look('a', 'a|1', inputs({ match: m, episode: ep('https://t/1.jpg') }));
		const other = book.look('a', 'a|1', inputs({ match: m, episode: ep('https://t/2.jpg') }));
		expect(other.look).toEqual(shown.look);
		const gone = book.look('a', 'a|1', inputs({ match: m, episode: ep(null) }));
		expect(gone.look).toEqual(shown.look);
	});

	it('takes a still landing over a remembered look only once this visit has seen it without one', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look('a', 'a|1', inputs({ match: ref('1'), episode: null }));
		const book = createLookBook(proxy, remembered);
		const drawn = book.look('a', 'a|1', inputs());
		// The live details already carry a still: that is no landing, the
		// card keeps what it drew.
		expect(
			book.look('a', 'a|1', inputs({ match: ref('1'), episode: ep('https://t/1.jpg') })).look
		).toEqual(drawn.look);
		// Another visit, remembered on the poster again: this time the
		// live details come without a still, and the still lands after.
		const seeded = new Map<string, RememberedCard>();
		createLookBook(proxy, seeded).look('a', 'a|1', inputs({ match: ref('1'), episode: null }));
		const again = createLookBook(proxy, seeded);
		expect(again.look('a', 'a|1', inputs()).look?.image?.src).toBe('proxy:https://img/1.jpg');
		again.look('a', 'a|1', inputs({ match: ref('1'), episode: ep(null) }));
		expect(
			again.look('a', 'a|1', inputs({ match: ref('1'), episode: ep('https://t/1.jpg') })).look
				?.image?.src
		).toBe('proxy:https://t/1.jpg');
	});

	it('keeps each card to itself', () => {
		const book = createLookBook(proxy, new Map());
		book.look('a', 'a|1', inputs({ match: ref('1'), capReached: true }));
		expect(book.look('b', 'b|1', inputs({ match: ref('2') })).look).toBeNull();
	});
});

// — Properties. A card is driven through any order of the events that
//   reach it; the book is asked for its look after each one.

type Event =
	| { kind: 'match'; value: KitsuAnimeRef | null }
	| { kind: 'episode'; value: KitsuEpisode | null }
	| { kind: 'answer'; for: number; value: KitsuEpisode | null }
	| { kind: 'offer'; value: number }
	| { kind: 'cap' }
	| { kind: 'render' };

const matchArb = fc.oneof(
	fc.constant(null),
	fc
		.constantFrom('1', '2')
		.chain((id) =>
			fc.option(fc.constant(`https://img/${id}.jpg`), { nil: null }).map((p) => ref(id, p))
		)
);
const episodeArb = fc.option(
	fc.option(fc.constantFrom('https://t/a.jpg', 'https://t/b.jpg'), { nil: null }).map((t) => ep(t)),
	{ nil: null }
);
/** Details for episode 4 or 5, whichever the card offers or not. */
const anyEpisodeArb = fc.option(
	fc
		.tuple(
			fc.option(fc.constantFrom('https://t/a.jpg', 'https://t/b.jpg'), { nil: null }),
			fc.constantFrom(4, 5)
		)
		.map(([t, n]) => ep(t, 'An Episode', n)),
	{ nil: null }
);
const eventArb: fc.Arbitrary<Event> = fc.oneof(
	matchArb.map((value) => ({ kind: 'match' as const, value })),
	anyEpisodeArb.map((value) => ({ kind: 'episode' as const, value })),
	fc.constantFrom(4, 5).map((value) => ({ kind: 'offer' as const, value })),
	// An answer as the page holds it: the episode it was fetched for,
	// and what was found for it (null: nothing).
	fc
		.tuple(
			fc.constantFrom(4, 5),
			fc.option(fc.constant('https://t/c.jpg'), { nil: null }),
			fc.boolean()
		)
		.map(([n, t, found]) => ({
			kind: 'answer' as const,
			for: n,
			value: found ? ep(t, 'An Episode', n) : null
		})),
	fc.constant({ kind: 'cap' as const }),
	fc.constant({ kind: 'render' as const })
);

function drive(events: Event[], book = createLookBook(proxy, new Map())) {
	let state = inputs();
	const states = [state];
	const looks = [book.look('a', 'a|1', state)];
	for (const e of events) {
		if (e.kind === 'match') state = { ...state, match: e.value };
		else if (e.kind === 'episode') state = { ...state, episode: e.value, episodeFor: undefined };
		else if (e.kind === 'answer') state = { ...state, episode: e.value, episodeFor: e.for };
		else if (e.kind === 'offer') state = { ...state, offered: e.value };
		else if (e.kind === 'cap') state = { ...state, capReached: true };
		states.push(state);
		looks.push(book.look('a', 'a|1', state));
	}
	return { looks, states, state };
}

/** What a card stands for: its show and the episode it offers. */
function identity(s: LookInputs): string {
	return s.match === undefined ? 'unmatched' : `${s.match?.id ?? 'none'}|${s.offered}`;
}

/** A still is an episode's thumbnail, not the show's poster. */
const isStill = (src: string | undefined) => src?.startsWith('proxy:https://t/') ?? false;

/**
 * Whether `after` is `before` with a still that landed for the episode
 * the card offers: the details for that episode had none and now have
 * one, and the card had none on show.
 */
function stillLanded(
	before: SettledLook | null,
	after: SettledLook | null,
	was: LookInputs,
	now: LookInputs
): boolean {
	if (before === null || after === null || isStill(before.image?.src)) return false;
	if (!isStill(after.image?.src)) return false;
	const had = offeredEpisode(was.episode, was.offered, was.episodeFor);
	const has = offeredEpisode(now.episode, now.offered, now.episodeFor);
	return (
		had !== undefined &&
		!had?.thumbnail?.original &&
		after.image?.src === proxy(has?.thumbnail?.original ?? null)
	);
}

describe('card look properties', () => {
	it('a card never changes artwork while it offers the same show and episode, but to take a still that lands', () => {
		fc.assert(
			fc.property(fc.array(eventArb, { maxLength: 12 }), (events) => {
				const { looks, states } = drive(events);
				for (let i = 1; i < looks.length; i++) {
					if (looks[i - 1].look === null) continue;
					if (identity(states[i - 1]) !== identity(states[i])) continue;
					if (stillLanded(looks[i - 1].look, looks[i].look, states[i - 1], states[i])) continue;
					expect(looks[i].look).toEqual(looks[i - 1].look);
				}
			})
		);
	});

	it('a card takes a still only for the episode it offers, in place of a look without one', () => {
		fc.assert(
			fc.property(fc.array(eventArb, { maxLength: 12 }), (events) => {
				const { looks, states } = drive(events);
				for (let i = 1; i < looks.length; i++) {
					const before = looks[i - 1].look;
					const after = looks[i].look;
					if (before === null || identity(states[i - 1]) !== identity(states[i])) continue;
					if (JSON.stringify(before) === JSON.stringify(after)) continue;
					expect(stillLanded(before, after, states[i - 1], states[i])).toBe(true);
					expect(looks[i].landedOver).toEqual(before);
				}
			})
		);
	});

	it("a card's artwork always belongs to the show and episode it offers", () => {
		fc.assert(
			fc.property(fc.array(eventArb, { maxLength: 12 }), (events) => {
				const { looks, states } = drive(events);
				looks.forEach((l, i) => {
					const s = states[i];
					if (l.look === null || s.match === undefined) return;
					expect(l.look.matchId).toBe(s.match?.id ?? null);
					if (s.match !== null) expect(l.look.episode).toBe(s.offered);
				});
			})
		);
	});

	it('a card settles before its wait is over only on an answer for the episode it offers', () => {
		const belongs = (s: LookInputs) =>
			s.episode !== undefined &&
			(s.episodeFor !== undefined
				? s.episodeFor === s.offered
				: s.episode === null || s.episode.number === s.offered);
		fc.assert(
			fc.property(fc.array(eventArb, { maxLength: 12 }), (events) => {
				const { looks, states } = drive(events);
				let heard = false;
				states.forEach((s, i) => {
					if (i > 0 && identity(states[i - 1]) !== identity(s)) heard = false;
					heard = heard || belongs(s);
					if (s.match && !s.capReached && !heard) expect(looks[i].look).toBeNull();
				});
			})
		);
	});

	it('a matched card has settled by the time its wait runs out', () => {
		fc.assert(
			fc.property(fc.array(eventArb, { maxLength: 12 }), (events) => {
				const { looks, state } = drive(events);
				if (state.match !== undefined && state.capReached) {
					expect(looks[looks.length - 1].look).not.toBeNull();
				}
			})
		);
	});

	it('a remembered card draws its final look at its first render', () => {
		fc.assert(
			fc.property(
				matchArb.filter((m): m is KitsuAnimeRef => m !== null),
				episodeArb,
				(match, episode) => {
					const remembered = new Map<string, RememberedCard>();
					createLookBook(proxy, remembered).look('a', 'a|1', inputs({ match, episode, text }));
					const truth = decideLook(inputs({ match, episode }), proxy);
					const drawn = createLookBook(proxy, remembered).look('a', 'a|1', inputs());
					expect(drawn.look).toEqual(truth);
					expect(drawn.instant).toBe(true);
					expect(drawn.text).toEqual(showOnly);
				}
			)
		);
	});

	it('a card names no episode while where it goes is not drawn, remembered or not', () => {
		fc.assert(
			fc.property(fc.array(eventArb, { maxLength: 12 }), fc.boolean(), (events, remember) => {
				const remembered = new Map<string, RememberedCard>();
				if (remember) {
					createLookBook(proxy, remembered).look(
						'a',
						'a|1',
						inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text })
					);
				}
				const { looks, states } = drive(events, createLookBook(proxy, remembered));
				for (let i = 0; i < looks.length; i++) {
					if (states[i].match !== undefined) continue;
					const named = looks[i].text;
					expect(named === null || named.show === 'Show 1').toBe(true);
					expect(named?.tag ?? null).toBeNull();
					expect(named?.title ?? null).toBeNull();
					expect(named?.episodeLabel ?? null).toBeNull();
					expect(named?.range ?? null).toBeNull();
				}
			})
		);
	});

	it('a card that shows artwork names its show while where it goes is not drawn', () => {
		// As Home draws: the card's text, its show's name, whenever where
		// it goes is drawn; past a failed question, the look of one that
		// could not be asked; and the show the row is matched to, which a
		// show still airing does not draw until its schedule is read.
		type Step =
			| Event
			| { kind: 'wait' }
			| { kind: 'hold'; value: KitsuAnimeRef }
			| { kind: 'unanswered' };
		const stepArb: fc.Arbitrary<Step> = fc.oneof(
			eventArb,
			fc.constant({ kind: 'wait' as const }),
			// Only a show is held: a row matched to nothing draws at once.
			fc.constantFrom('1', '2').map((id) => ({ kind: 'hold' as const, value: ref(id) })),
			fc.constant({ kind: 'unanswered' as const })
		);
		const showOf = (m: KitsuAnimeRef | null) => (m ? `Show ${m.id}` : 'Row');
		const named = (m: KitsuAnimeRef | null): CardText => ({ ...text, show: showOf(m) });
		fc.assert(
			fc.property(fc.array(stepArb, { maxLength: 14 }), fc.boolean(), (steps, remember) => {
				const remembered = new Map<string, RememberedCard>();
				if (remember) {
					createLookBook(proxy, remembered).look(
						'a',
						'a|1',
						inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text: named(ref('1')) })
					);
				}
				const book = createLookBook(proxy, remembered);
				let state = inputs();
				// The row's match, drawn or not; undefined until known.
				let known: KitsuAnimeRef | null | undefined = undefined;
				// Whether its schedule is being read: Home draws no match.
				let held = false;
				for (const e of steps) {
					// Home draws a card that could not be asked for a show it
					// matched and holds no schedule for, while where it goes
					// is not drawn.
					if (e.kind === 'unanswered') {
						if (known && !held) book.unanswered('a', known, showOf(known));
						continue;
					}
					if (e.kind === 'wait') {
						held = false;
						state = { ...state, match: undefined };
					} else if (e.kind === 'hold') {
						known = e.value;
						held = true;
						state = { ...state, match: undefined };
					} else if (e.kind === 'match') {
						known = e.value;
						held = false;
						state = { ...state, match: e.value };
					} else if (e.kind === 'episode')
						state = { ...state, episode: e.value, episodeFor: undefined };
					else if (e.kind === 'answer') state = { ...state, episode: e.value, episodeFor: e.for };
					else if (e.kind === 'offer') state = { ...state, offered: e.value };
					else if (e.kind === 'cap') state = { ...state, capReached: true };
					const drawn = book.look('a', 'a|1', {
						...state,
						text: state.match === undefined ? null : named(state.match),
						known: known === undefined ? undefined : (known?.id ?? null)
					});
					if (state.match !== undefined || !drawn.look) continue;
					// Named as the show the row is matched to; before any
					// match is known, a remembered card names the show it was.
					const show = known === undefined ? 'Show 1' : showOf(known);
					expect(drawn.text).toEqual({ ...showOnly, show });
				}
			}),
			{ numRuns: 500 }
		);
	});

	it('a remembered card keeps its look through any events that agree with it', () => {
		fc.assert(
			fc.property(fc.array(eventArb, { maxLength: 12 }), (events) => {
				const remembered = new Map<string, RememberedCard>();
				createLookBook(proxy, remembered).look(
					'a',
					'a|1',
					inputs({ match: ref('1'), episode: null })
				);
				const agreeing = events.filter(
					(e) =>
						(e.kind !== 'match' || e.value?.id === '1') && (e.kind !== 'offer' || e.value === 4)
				);
				const { looks, states } = drive(agreeing, createLookBook(proxy, remembered));
				for (let i = 1; i < looks.length; i++) {
					if (stillLanded(looks[i - 1].look, looks[i].look, states[i - 1], states[i])) continue;
					expect(looks[i].look).toEqual(looks[i - 1].look);
				}
			})
		);
	});

	it('the details settle a card on the same look whichever answer came first', () => {
		fc.assert(
			fc.property(
				matchArb.filter((m): m is KitsuAnimeRef => m !== null),
				episodeArb,
				(match, episode) => {
					const matchFirst = drive([
						{ kind: 'match', value: match },
						{ kind: 'episode', value: episode }
					]).looks;
					const episodeFirst = drive([
						{ kind: 'episode', value: episode },
						{ kind: 'match', value: match }
					]).looks;
					expect(matchFirst[2].look).toEqual(episodeFirst[2].look);
				}
			)
		);
	});
});

describe('unansweredLook', () => {
	it("draws the show's poster and the row's title, naming no episode", () => {
		expect(unansweredLook(ref('7'), 'Row Title', proxy)).toEqual({
			look: {
				image: { src: 'proxy:https://img/7.jpg', fallback: null },
				matchId: '7',
				episode: null
			},
			text: { show: 'Row Title', tag: null, title: null, episodeLabel: null, range: null },
			instant: false,
			landedOver: null
		});
	});

	it('draws the placeholder for a show with no poster', () => {
		const card = unansweredLook(ref('8', null), 'Row Title', proxy);
		expect(card.look).toEqual({ image: null, matchId: '8', episode: null });
	});

	it('keeps the look the card draws, still and fades alike, naming no episode', () => {
		const kept = {
			look: {
				image: { src: 'proxy:https://t/1.jpg', fallback: 'proxy:https://img/7.jpg' },
				matchId: '7',
				episode: 4
			},
			instant: true,
			landedOver: null
		};
		expect(unansweredLook(ref('7'), 'Row Title', proxy, kept)).toEqual({
			...kept,
			text: { show: 'Row Title', tag: null, title: null, episodeLabel: null, range: null }
		});
	});

	it('is never a skeleton and never names an episode, whatever the show and title', () => {
		fc.assert(
			fc.property(
				fc.string(),
				fc.option(fc.webUrl(), { nil: null }),
				fc.string(),
				(id, poster, show) => {
					const card = unansweredLook(ref(id, poster), show, proxy);
					expect(card.look).not.toBeNull();
					expect(card.look!.episode).toBeNull();
					expect(card.look!.matchId).toBe(id);
					expect(card.text).toEqual({
						show,
						tag: null,
						title: null,
						episodeLabel: null,
						range: null
					});
				}
			)
		);
	});
});

describe('LookBook.unanswered', () => {
	const posterOf1 = {
		image: { src: 'proxy:https://img/1.jpg', fallback: null },
		matchId: '1',
		episode: null
	};

	it("keeps the artwork a card drew once it could not be asked, until its answer's look is decided", () => {
		const book = createLookBook(proxy, new Map());
		expect(book.unanswered('a', ref('1'), 'Show 1').look).toEqual(posterOf1);
		// Asked again, the answer out: the artwork stays, no episode named.
		const waiting = book.look('a', 'a|1', inputs());
		expect(waiting.look).toEqual(posterOf1);
		expect(waiting.text).toEqual(showOnly);
		// Answered, its details not in yet: the artwork stays.
		expect(book.look('a', 'a|1', inputs({ match: ref('1'), text })).look).toEqual(posterOf1);
		// Its details in: the answer's still, over the poster it kept.
		const landed = book.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text })
		);
		expect(landed.look?.image?.src).toBe('proxy:https://t/1.jpg');
		expect(landed.landedOver).toEqual(posterOf1);
		expect(landed.text).toEqual(text);
	});

	it("keeps the look a card already drew of its show once it could not be asked, until the answer's look is decided", () => {
		// The card drew episode 4's still; its question then failed, and
		// the answer it gets once asked again names episode 5.
		const book = createLookBook(proxy, new Map());
		const four = book.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text })
		);
		expect(four.look?.image?.src).toBe('proxy:https://t/4.jpg');
		expect(book.unanswered('a', ref('1'), 'Show 1').look).toEqual(four.look);
		// Asked again: the still it drew, naming no episode.
		const waiting = book.look('a', 'a|1', inputs());
		expect(waiting.look).toEqual(four.look);
		expect(waiting.text).toEqual(showOnly);
		expect(waiting.instant).toBe(four.instant);
		// Answered with episode 5, its details not in: the still stays,
		// and the card names no episode over episode 4's still.
		const five = { ...text, tag: 5 };
		const pending = book.look('a', 'a|1', inputs({ match: ref('1'), offered: 5, text: five }));
		expect(pending.look).toEqual(four.look);
		expect(pending.text).toEqual(showOnly);
		// Its details in: episode 5's still, over the one it kept.
		const landed = book.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), offered: 5, episode: ep('https://t/5.jpg', 'Five', 5), text: five })
		);
		expect(landed.look?.image?.src).toBe('proxy:https://t/5.jpg');
		expect(landed.landedOver).toEqual(four.look);
	});

	it('keeps naming its show once answered after it could not be asked, while asked again', () => {
		const book = createLookBook(proxy, new Map());
		book.unanswered('a', ref('1'), 'Show 1');
		// Answered: its answer's still lands over the poster it kept.
		const landed = book.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text })
		);
		expect(landed.look?.image?.src).toBe('proxy:https://t/4.jpg');
		// Its answer lapses and is asked again: the still and the show stay.
		const waiting = book.look('a', 'a|1', inputs({ known: '1' }));
		expect(waiting.look).toEqual(landed.look);
		expect(waiting.text).toEqual(showOnly);
	});

	it("names the episode its kept still is of, while the answer's look is not decided", () => {
		// The answer names the episode the kept still shows: its text is
		// drawn with it.
		const book = createLookBook(proxy, new Map());
		const four = book.look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/4.jpg'), text })
		);
		book.unanswered('a', ref('1'), 'Show 1');
		const same = book.look('a', 'a|1', inputs({ match: ref('1'), offered: 4, text }));
		expect(same.look).toEqual(four.look);
		expect(same.text).toEqual(text);
	});

	it("names the answer's episode over a kept poster, which shows no episode", () => {
		// The card drew its show's poster for episode 4 (no still), could
		// not be asked, and is answered with 5, its details not in.
		const book = createLookBook(proxy, new Map());
		const four = book.look('a', 'a|1', inputs({ match: ref('1'), episode: ep(null), text }));
		expect(four.look?.image?.fallback).toBeNull();
		book.unanswered('a', ref('1'), 'Show 1');
		const five = { ...text, tag: 5 };
		const drawn = book.look('a', 'a|1', inputs({ match: ref('1'), offered: 5, text: five }));
		expect(drawn.look).toEqual(four.look);
		expect(drawn.text).toEqual(five);
	});

	it("never names an episode over another episode's still, once it could not be asked", () => {
		const episodeNo = fc.integer({ min: 1, max: 3 });
		const step = fc.record({ offered: episodeNo, detailsIn: fc.boolean(), thumb: fc.boolean() });
		fc.assert(
			fc.property(episodeNo, fc.array(step, { maxLength: 8 }), (first, steps) => {
				const book = createLookBook(proxy, new Map());
				const said = (n: number) => ({ ...text, tag: n });
				book.look(
					'a',
					'a|1',
					inputs({
						match: ref('1'),
						offered: first,
						episode: ep(`https://t/${first}.jpg`, 'An Episode', first),
						text: said(first)
					})
				);
				book.unanswered('a', ref('1'), 'Show 1');
				for (const { offered, detailsIn, thumb } of steps) {
					const drawn = book.look(
						'a',
						'a|1',
						inputs({
							match: ref('1'),
							offered,
							episode: detailsIn
								? ep(thumb ? `https://t/${offered}.jpg` : null, 'An Episode', offered)
								: undefined,
							text: said(offered)
						})
					);
					const still = drawn.look?.image?.fallback != null;
					if (still && drawn.text?.tag != null) expect(drawn.text.tag).toBe(drawn.look?.episode);
				}
			})
		);
	});

	it('never draws a card it drew once it could not be asked as a skeleton again, for its show and episode', () => {
		const sameShow = fc.oneof(
			// The episode it offers stays: a card that moves on to another
			// is resolved afresh, as any card is.
			eventArb.filter((e) => e.kind !== 'match' && e.kind !== 'offer'),
			fc
				.option(fc.constant(`https://img/1.jpg`), { nil: null })
				.map((p) => ({ kind: 'match' as const, value: ref('1', p) }))
		);
		fc.assert(
			fc.property(fc.array(sameShow, { maxLength: 12 }), (events) => {
				const book = createLookBook(proxy, new Map());
				book.unanswered('a', ref('1'), 'Show 1');
				const { looks } = drive(events, book);
				for (const l of looks) expect(l.look).not.toBeNull();
			})
		);
	});
});

describe('LookBook.kept', () => {
	it('answers the look a card remembered from an earlier visit draws, for its show', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text })
		);
		const book = createLookBook(proxy, remembered);
		const drawn = book.look('a', 'a|1', inputs());
		expect(book.kept('a', '1')).toEqual({
			look: drawn.look,
			instant: true,
			landedOver: null
		});
	});

	it('answers nothing for another show, or a card it holds no look for', () => {
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|1',
			inputs({ match: ref('1'), episode: ep('https://t/1.jpg'), text })
		);
		const book = createLookBook(proxy, remembered);
		book.look('a', 'a|1', inputs());
		book.look('b', 'b|1', inputs());
		expect(book.kept('a', '2')).toBeNull();
		expect(book.kept('b', '1')).toBeNull();
	});
});

describe('rememberedEpisode and a dropped pin', () => {
	it('names the highest episode the cards of a show offer in the looks remembered for them', () => {
		const remembered = new Map<string, RememberedCard>([
			['a|3', { look: { image: null, matchId: '1', episode: 4 }, text: null }],
			['b|5', { look: { image: null, matchId: '1', episode: 6 }, text: null }],
			['c|9', { look: { image: null, matchId: '2', episode: 10 }, text: null }],
			['d|2', { look: { image: null, matchId: '1', episode: 12 }, text: null }]
		]);
		const entries = [
			{ id: 'a', ep_no: '3' },
			{ id: 'b', ep_no: '5' },
			{ id: 'c', ep_no: '9' },
			// Its row records another episode now: what was remembered for
			// it is not drawn.
			{ id: 'd', ep_no: '3' }
		];
		expect(rememberedEpisode(remembered, entries, '1')).toBe(6);
		expect(rememberedEpisode(remembered, entries, '2')).toBe(10);
		expect(rememberedEpisode(remembered, entries, '3')).toBeNull();
	});

	it('tells when a card no longer draws the show it was pinned to', () => {
		const released: [string, string | null][] = [];
		const remembered = new Map<string, RememberedCard>();
		createLookBook(proxy, remembered).look(
			'a',
			'a|3',
			inputs({ match: ref('1'), offered: 3, episode: ep('https://t/3.jpg', 'Three', 3), text })
		);
		const book = createLookBook(proxy, remembered, (id, matchId) => released.push([id, matchId]));
		book.look('a', 'a|3', inputs());
		expect(released).toEqual([]);
		// Episode 3 was finished since: the card offers 4 now.
		book.look('a', 'a|3', inputs({ match: ref('1'), offered: 4 }));
		expect(released).toEqual([['a', '1']]);
	});
});
