import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef, UnsettledReason } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { makeLinkedCheck, type LinkedCheckDeps } from './linked-check';

// A Continue row linked on Home to another show is checked for it: the
// ordinary probe of that show, sent once for the link, and the card
// names no episode until it lands. A probe the site gave no answer to
// (it failed, or settled nothing) gives the row up: nothing says how
// many episodes the site carries, so the card names no number.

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

type Answer = {
	episode_count: number | null;
	episode_count_approximate?: boolean;
	unsettled?: UnsettledReason;
} | null;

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
		waiting: vi.fn((row: string) => events.push(`waiting ${row}`)),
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
		// Drawn as the linked show, the row taken as unchecked first and
		// waiting from then, the probe sent in the show's own audio.
		expect(h.events).toEqual(['forget row', 'publish row 7 12 true', 'waiting row', 'fetch dub']);
		expect(h.deps.fetch.mock.calls[0][2]).toBe(h.deps.signal);
		h.answer({ episode_count: 10, episode_count_approximate: false });
		await done;
		expect(h.events.slice(4)).toEqual(['publish row 7 10 false', 'checked row 7']);
		expect(h.deps.fetch).toHaveBeenCalledTimes(1);
	});

	it('starts the row waiting before its probe is sent, its probe queued behind others', async () => {
		const h = harness();
		// A probe held in the limiter behind other cards' checks: never sent.
		h.deps.fetch.mockImplementationOnce(() => new Promise<Answer>(() => {}));
		void makeLinkedCheck(h.deps)('row', show('7', 12));
		await flush();
		expect(h.events).toEqual(['forget row', 'publish row 7 12 true', 'waiting row']);
	});

	it('checks the row at the count it drew when the probe finds none', async () => {
		for (const land of [
			(h: ReturnType<typeof harness>) => h.answer({ episode_count: null }),
			(h: ReturnType<typeof harness>) => h.answer(null),
			// A refusal by name is a verdict: the show is not on the site.
			(h: ReturnType<typeof harness>) => h.answer({ episode_count: null, unsettled: 'refused' })
		]) {
			const h = harness();
			const done = makeLinkedCheck(h.deps)('row', show('1'));
			await flush();
			land(h);
			await done;
			expect(h.events.slice(4)).toEqual(['checked row 1']);
		}
	});

	it('gives the row up when the probe fails, or settles nothing', async () => {
		for (const land of [
			(h: ReturnType<typeof harness>) => h.fail(),
			(h: ReturnType<typeof harness>) => h.answer({ episode_count: null, unsettled: 'unanswered' })
		]) {
			const h = harness();
			const done = makeLinkedCheck(h.deps)('row', show('1'));
			await flush();
			land(h);
			await done;
			expect(h.events.slice(4)).toEqual(['failed row']);
			expect(h.deps.checked).not.toHaveBeenCalled();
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
		expect(h.events[3]).toBe('fetch sub');
		h.answer(null);
		await done;
	});

	describe('a callback that throws', () => {
		// Home starts the check with `void`: nothing may escape it. A row
		// still linked to the show is given up, so its card says it could
		// not check rather than stay drawn as checking, and the throw is
		// said once.
		const boom = () => {
			throw new Error('the page could not take it');
		};
		async function logs(run: () => Promise<void>): Promise<number> {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				await expect(run()).resolves.toBeUndefined();
				return logged.mock.calls.length;
			} finally {
				logged.mockRestore();
			}
		}

		it('gives the row up when taking it back to unchecked throws', async () => {
			const m = show('1');
			const h = harness(() => m);
			h.deps.forget.mockImplementationOnce(boom);
			expect(await logs(() => makeLinkedCheck(h.deps)('row', m))).toBe(1);
			expect(h.events).toEqual(['failed row']);
			expect(h.deps.fetch).not.toHaveBeenCalled();
		});

		it('gives the row up when drawing it as the linked show throws', async () => {
			const m = show('1');
			const h = harness(() => m);
			h.deps.publish.mockImplementationOnce(boom);
			expect(await logs(() => makeLinkedCheck(h.deps)('row', m))).toBe(1);
			expect(h.events).toEqual(['forget row', 'failed row']);
		});

		it('gives a row linked to no show up when checking it throws', async () => {
			const h = harness(() => null);
			h.deps.checked.mockImplementationOnce(boom);
			expect(await logs(() => makeLinkedCheck(h.deps)('row', null))).toBe(1);
			expect(h.events).toEqual(['forget row', 'publish row null null true', 'failed row']);
		});

		it("probes in the Settings audio when reading the show's own throws, said once", async () => {
			const h = harness();
			h.deps.mode.mockImplementationOnce(boom);
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				const done = makeLinkedCheck(h.deps)('row', show('7'));
				await flush();
				expect(h.events[3]).toBe('fetch sub');
				h.answer({ episode_count: 10 });
				await done;
				expect(h.events.slice(4)).toEqual(['publish row 7 10 false', 'checked row 7']);
				expect(logged).toHaveBeenCalledTimes(1);
			} finally {
				logged.mockRestore();
			}
		});

		it('gives the row up when the probe throws before it is sent, said once', async () => {
			const h = harness();
			h.deps.fetch.mockImplementationOnce(boom);
			expect(await logs(() => makeLinkedCheck(h.deps)('row', show('1')))).toBe(1);
			expect(h.events.slice(2)).toEqual(['waiting row', 'failed row']);
		});

		it('gives the row up while its probe is out when saying it began to wait throws, and checks it once it lands', async () => {
			const h = harness();
			h.deps.waiting.mockImplementationOnce(boom);
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				const done = makeLinkedCheck(h.deps)('row', show('1'));
				await flush();
				// No bound runs for a row never marked waiting: given up now.
				expect(h.events.slice(2)).toEqual(['failed row', 'fetch sub']);
				h.answer({ episode_count: 10 });
				await expect(done).resolves.toBeUndefined();
				expect(h.events.slice(4)).toEqual(['publish row 1 10 false', 'checked row 1']);
				expect(logged).toHaveBeenCalledTimes(1);
			} finally {
				logged.mockRestore();
			}
		});

		it('gives the row up when asking whether it is still linked throws', async () => {
			const h = harness();
			// Answered once, as the row begins to wait; it throws after the probe.
			h.deps.current.mockImplementationOnce(() => true).mockImplementation(boom);
			const done = makeLinkedCheck(h.deps)('row', show('1'));
			await flush();
			h.answer({ episode_count: 10 });
			expect(await logs(() => done)).toBe(1);
			expect(h.events.slice(2)).toEqual(['waiting row', 'fetch sub', 'failed row']);
		});

		it('gives the row up when drawing its count or checking it throws', async () => {
			for (const breaks of ['publish', 'checked'] as const) {
				const h = harness();
				const done = makeLinkedCheck(h.deps)('row', show('1'));
				await flush();
				h.deps[breaks].mockImplementationOnce(boom);
				h.answer({ episode_count: 10 });
				expect(await logs(() => done)).toBe(1);
				expect(h.events.at(-1)).toBe('failed row');
			}
		});

		it('gives up no row linked to another show since, nor any once the page has gone', async () => {
			const elsewhere = show('2');
			const relinked = harness(() => elsewhere);
			relinked.deps.forget.mockImplementationOnce(boom);
			expect(await logs(() => makeLinkedCheck(relinked.deps)('row', show('1')))).toBe(1);
			expect(relinked.deps.failed).not.toHaveBeenCalled();

			const m = show('1');
			const left = harness(() => m);
			left.controller.abort();
			left.deps.forget.mockImplementationOnce(boom);
			expect(await logs(() => makeLinkedCheck(left.deps)('row', m))).toBe(1);
			expect(left.deps.failed).not.toHaveBeenCalled();
		});

		it('says every throw on the one line when giving the row up throws too', async () => {
			const m = show('1');
			const h = harness(() => m);
			h.deps.forget.mockImplementationOnce(boom);
			h.deps.failed.mockImplementationOnce(boom);
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				await expect(makeLinkedCheck(h.deps)('row', m)).resolves.toBeUndefined();
				expect(logged).toHaveBeenCalledTimes(1);
				expect(logged.mock.calls[0]).toHaveLength(3);
			} finally {
				logged.mockRestore();
			}
		});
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
					expect(h.deps.checked).toHaveBeenCalledTimes(relinked || left || fails ? 0 : 1);
					expect(h.deps.failed).toHaveBeenCalledTimes(fails && !relinked && !left ? 1 : 0);
					const published = h.deps.publish.mock.calls.length;
					expect(published).toBe(!fails && count !== null && !relinked && !left ? 2 : 1);
				}
			)
		);
	});
});
