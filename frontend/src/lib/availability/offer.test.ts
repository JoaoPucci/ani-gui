import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { VERSION_KINDS, type AvailabilityResponse } from '$lib/api';
import { asAvailability, isOffer, unreached, type ShowOffer } from './offer';

const offer = (over: Partial<ShowOffer> = {}): ShowOffer => ({
	available: true,
	episode_count: 8,
	extra_episodes: ['7.5'],
	known_upto: 12,
	also_playable: [{ from: 11, to: 12 }],
	withheld: [{ from: 9, to: 10, reason: 'not_hosted_yet' }],
	pending: true,
	revision: '9f3c1a0d5b7e2468',
	...over
});

const released: AvailabilityResponse = {
	available: true,
	episode_count: 8,
	extra_episodes: [],
	episode_count_approximate: true,
	provider: 'source-a'
};

describe('isOffer', () => {
	it('tells the video sources’ answer from the released one', () => {
		expect(isOffer(offer())).toBe(true);
		expect(isOffer(released)).toBe(false);
	});
});

describe('asAvailability', () => {
	it('hands a released answer back as it came', () => {
		expect(asAvailability(released, VERSION_KINDS)).toBe(released);
	});

	it('reads an offer as the answer the pages read, naming no provider', () => {
		expect(asAvailability(offer(), VERSION_KINDS)).toEqual({
			available: true,
			episode_count: 8,
			extra_episodes: ['7.5'],
			episode_count_approximate: false,
			provider: null,
			// Nine and ten exist and nobody has them: drawn held back.
			heldUpto: 10,
			unreachable: [],
			offered: {
				alsoPlayable: [{ from: 11, to: 12 }],
				withheld: [{ from: 9, to: 10 }],
				joined: []
			}
		});
	});

	it("reads a card's check that could reach no source as one that did not answer, and says so apart", () => {
		const unreached = asAvailability(
			offer({ available: false, episode_count: null, unsettled: 'unreachable' }),
			VERSION_KINDS
		);
		expect(unreached.unsettled).toBe('unanswered');
		expect(unreached.unreached).toBe(true);
		for (const unsettled of ['unanswered', 'refused'] as const) {
			const read = asAvailability(
				offer({ available: false, episode_count: null, unsettled }),
				VERSION_KINDS
			);
			expect(read.unsettled).toBe(unsettled);
			expect('unreached' in read).toBe(false);
		}
	});

	it('hands the pages the runs past a gap, every run held back and the joined files', () => {
		const joined = offer({
			episode_count: 4,
			also_playable: [{ from: 6, to: 10 }],
			withheld: [
				{ from: 5, to: 5, reason: 'not_hosted_yet' },
				{ from: 11, to: 12, reason: 'source_unreachable' }
			],
			joined: [{ first: 1, last: 2, secs: 2866 }]
		});
		expect(asAvailability(joined, VERSION_KINDS).offered).toEqual({
			alsoPlayable: [{ from: 6, to: 10 }],
			withheld: [
				{ from: 5, to: 5 },
				{ from: 11, to: 12 }
			],
			joined: [{ first: 1, last: 2, secs: 2866 }]
		});
		expect('offered' in asAvailability(released, VERSION_KINDS)).toBe(false);
	});

	it('says how far the episodes held back go, so the page keeps them drawn', () => {
		// Episodes a source that did not answer held stay in the grid,
		// dimmed: the last of them is as far as the grid goes, whatever
		// the count of those that play.
		const withheld = offer({
			episode_count: 8,
			withheld: [
				{ from: 9, to: 9, reason: 'not_hosted_yet' },
				{ from: 11, to: 12, reason: 'source_unreachable' }
			]
		});
		expect(asAvailability(withheld, VERSION_KINDS).heldUpto).toBe(12);
		// Episodes withheld because every source answered and none has
		// them are drawn the same way: dimmed, to be checked again.
		const notYet = offer({
			episode_count: 8,
			withheld: [
				{ from: 9, to: 10, reason: 'source_unreachable' },
				{ from: 11, to: 12, reason: 'not_hosted_yet' }
			]
		});
		expect(asAvailability(notYet, VERSION_KINDS).heldUpto).toBe(12);
		// An offer that withholds nothing says so, so an earlier answer's
		// held episodes are not kept drawn past what this one knows.
		expect(asAvailability(offer({ withheld: [] }), VERSION_KINDS).heldUpto).toBeNull();
		// The released answer says nothing of it.
		expect('heldUpto' in asAvailability(released, VERSION_KINDS)).toBe(false);
	});

	it('draws nothing held back past a count it does not have', () => {
		// With no count nothing on the page is gated: episodes drawn
		// past it would read as playable, and be warmed as such.
		const uncounted = offer({
			episode_count: null,
			withheld: [{ from: 1, to: 12, reason: 'source_unreachable' }]
		});
		expect(asAvailability(uncounted, VERSION_KINDS).heldUpto).toBeNull();
	});

	it('says which runs it holds back because a source did not answer', () => {
		const withheld = offer({
			withheld: [
				{ from: 9, to: 9, reason: 'not_hosted_yet' },
				{ from: 11, to: 12, reason: 'source_unreachable' }
			]
		});
		expect(asAvailability(withheld, VERSION_KINDS).unreachable).toEqual([{ from: 11, to: 12 }]);
		expect(asAvailability(offer({ withheld: [] }), VERSION_KINDS).unreachable).toEqual([]);
		expect('unreachable' in asAvailability(released, VERSION_KINDS)).toBe(false);
	});

	it('keeps why an offer settled nothing', () => {
		const unsettled = offer({ available: false, episode_count: null, unsettled: 'unanswered' });
		expect(asAvailability(unsettled, VERSION_KINDS).unsettled).toBe('unanswered');
		const refused = offer({ available: false, episode_count: null, unsettled: 'refused' });
		expect(asAvailability(refused, VERSION_KINDS).unsettled).toBe('refused');
	});

	it('lists a show’s copies when several are of a kind the pages know', () => {
		const versions = [
			{ kind: 'standard', show_key: 'a-show-18', has_mode: true },
			{ kind: 'uncensored', show_key: 'a-show-uncensored-19' }
		];
		expect(asAvailability(offer({ versions }), VERSION_KINDS).versions).toEqual(versions);
	});

	it('lists no copies when fewer than two are of a kind the pages know', () => {
		// A picker with one entry picks nothing, and a label the pages
		// have no name for cannot be shown in one.
		const versions = [
			{ kind: 'standard', show_key: 'a-show-18' },
			{ kind: 'directors-cut', show_key: 'a-show-dc-20' }
		];
		const read = asAvailability(offer({ versions }), VERSION_KINDS);
		expect('versions' in read).toBe(false);
		expect('versions' in asAvailability(offer({ versions: [] }), VERSION_KINDS)).toBe(false);
	});
});

describe('unreached', () => {
	it('holds an episode inside a run a source did not answer for, its half episodes too', () => {
		const runs = [{ from: 5, to: 6 }];
		expect(unreached(5, runs)).toBe(true);
		expect(unreached(6, runs)).toBe(true);
		expect(unreached(5.5, runs)).toBe(true);
		expect(unreached(4, runs)).toBe(false);
		expect(unreached(7, runs)).toBe(false);
		expect(unreached(5, [])).toBe(false);
		expect(unreached(5, undefined)).toBe(false);
	});

	it('is whether a run holds the whole episode at or before it', () => {
		const run = fc
			.tuple(fc.integer({ min: 0, max: 30 }), fc.integer({ min: 0, max: 5 }))
			.map(([from, len]) => ({ from, to: from + len }));
		fc.assert(
			fc.property(
				fc.array(run, { maxLength: 4 }),
				fc.integer({ min: 0, max: 40 }),
				fc.boolean(),
				(runs, n, half) => {
					const episode = half ? n + 0.5 : n;
					const inside = runs.some((r) => r.from <= n && n <= r.to);
					expect(unreached(episode, runs)).toBe(inside);
				}
			)
		);
	});
});
