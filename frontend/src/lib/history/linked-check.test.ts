import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { makeLinkedCheck, type LinkedCheckDeps } from './linked-check';

// A Continue row linked on Home to another show is checked for it: the
// ordinary probe of that show, sent once for the link, and the card
// names no episode until it lands.

const show = (id: string, episodes = 12): KitsuAnimeRef =>
	kitsuRefAnswer({
		id,
		slug: id,
		canonical_title: id,
		titles: {},
		episode_count: episodes,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});

type Answer = { episode_count: number | null; episode_count_approximate?: boolean } | null;

/** A check whose probe the test answers by hand (`answer`, or `fail`). */
function harness(linked: () => KitsuAnimeRef | null = () => null) {
	const events: string[] = [];
	const controller = new AbortController();
	let answer!: (a: Answer) => void;
	let fail!: () => void;
	let current: KitsuAnimeRef | null = null;
	const deps = {
		fetch: vi.fn(
			(_m: KitsuAnimeRef, mode: 'sub' | 'dub', _s: AbortSignal, onSent?: () => void) =>
				new Promise<Answer>((resolve, reject) => {
					events.push(`fetch ${mode}`);
					onSent?.();
					answer = resolve;
					fail = () => reject(new Error('down'));
				})
		),
		mode: vi.fn(async (kitsuId: string) => (kitsuId === '7' ? ('dub' as const) : ('sub' as const))),
		signal: controller.signal,
		forget: vi.fn((row: string) => events.push(`forget ${row}`)),
		publish: vi.fn(
			(row: string, m: KitsuAnimeRef | null, count: number | null, approximate: boolean) => {
				current = m;
				events.push(`publish ${row} ${m?.id ?? null} ${count} ${approximate}`);
			}
		),
		sent: vi.fn((row: string) => events.push(`sent ${row}`)),
		checked: vi.fn((row: string, m: KitsuAnimeRef | null) =>
			events.push(`checked ${row} ${m?.id ?? null}`)
		),
		current: vi.fn((_row: string, m: KitsuAnimeRef | null) => (linked() ?? current) === m),
		failed: vi.fn((row: string) => events.push(`failed ${row}`))
	} satisfies LinkedCheckDeps;
	return {
		deps,
		events,
		controller,
		answer: (a: Answer) => answer(a),
		fail: () => fail(),
		setCurrent: (m: KitsuAnimeRef | null) => (current = m)
	};
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('makeLinkedCheck', () => {
	it("draws the linked show at once, unchecked, and checks it once its probe lands, at the probe's count", async () => {
		const h = harness();
		const done = makeLinkedCheck(h.deps)('row', show('7', 12));
		await flush();
		// Drawn as the linked show, the row taken as unchecked first, the
		// probe sent in the show's own audio.
		expect(h.events).toEqual(['forget row', 'publish row 7 12 true', 'fetch dub', 'sent row']);
		expect(h.deps.fetch.mock.calls[0][2]).toBe(h.deps.signal);
		h.answer({ episode_count: 10, episode_count_approximate: false });
		await done;
		expect(h.events.slice(4)).toEqual(['publish row 7 10 false', 'checked row 7']);
		expect(h.deps.fetch).toHaveBeenCalledTimes(1);
	});

	it('checks the row at the count it drew when the probe finds none, or fails', async () => {
		for (const land of [
			(h: ReturnType<typeof harness>) => h.answer({ episode_count: null }),
			(h: ReturnType<typeof harness>) => h.fail()
		]) {
			const h = harness();
			const done = makeLinkedCheck(h.deps)('row', show('1'));
			await flush();
			land(h);
			await done;
			expect(h.events.slice(4)).toEqual(['checked row 1']);
		}
	});

	it('neither draws nor checks anything once the row was linked to another show while its probe was out', async () => {
		const h = harness();
		const done = makeLinkedCheck(h.deps)('row', show('1'));
		await flush();
		h.setCurrent(show('2'));
		h.answer({ episode_count: 10 });
		await done;
		expect(h.events.slice(4)).toEqual([]);
	});

	it('checks nothing once the page has gone', async () => {
		const h = harness();
		const done = makeLinkedCheck(h.deps)('row', show('1'));
		await flush();
		h.controller.abort();
		h.fail();
		await done;
		expect(h.events.slice(4)).toEqual([]);
	});

	it('probes in the Settings audio when the show has no audio of its own to read', async () => {
		const h = harness();
		h.deps.mode.mockRejectedValueOnce(new Error('no settings'));
		const done = makeLinkedCheck(h.deps)('row', show('7'));
		await flush();
		expect(h.events[2]).toBe('fetch sub');
		h.answer(null);
		await done;
	});

	it('checks a row linked to no show at once, probing nothing', async () => {
		const h = harness();
		await makeLinkedCheck(h.deps)('row', null);
		expect(h.events).toEqual(['forget row', 'publish row null null true', 'checked row null']);
		expect(h.deps.fetch).not.toHaveBeenCalled();
	});

	it('checks the row exactly once, for the show it is still linked to, unless the page has gone', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.option(fc.nat({ max: 30 }), { nil: null }),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				async (count, approximate, fails, relinked, left) => {
					const h = harness();
					const done = makeLinkedCheck(h.deps)('row', show('1'));
					await flush();
					if (relinked) h.setCurrent(show('2'));
					if (left) h.controller.abort();
					if (fails) h.fail();
					else h.answer({ episode_count: count, episode_count_approximate: approximate });
					await done;
					expect(h.deps.fetch).toHaveBeenCalledTimes(1);
					expect(h.deps.checked).toHaveBeenCalledTimes(relinked || left ? 0 : 1);
					const published = h.deps.publish.mock.calls.length;
					expect(published).toBe(!fails && count !== null && !relinked && !left ? 2 : 1);
				}
			)
		);
	});
});
