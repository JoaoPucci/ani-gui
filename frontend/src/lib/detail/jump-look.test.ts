import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { askedEpisode, JumpLook, jumpMax, MOST_EPISODES, namedTotal } from './jump-look';
import { MOST_READS } from './beyond-reads';
import { lastKnown, type PagerList } from './listed-reach';

const KITSU = 20;
const seq = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const settled = async () => {
	for (let i = 0; i < 60; i++) await Promise.resolve();
};

/** A page of the grid with Kitsu's first page of `listed` read. */
function page(listed: number[], cap: number | null, pageSize = 12) {
	const rows = (p: number) =>
		listed.slice((p - 1) * KITSU, p * KITSU).map((n) => ({ number: n, relative_number: null }));
	const read = new Map([[1, rows(1)]]);
	const list = (): PagerList => ({ read, cap, out: null, pageSize, kitsuPageSize: KITSU });
	const asked: number[] = [];
	const look = new JumpLook(list, async (p) => {
		asked.push(p);
		read.set(p, rows(p));
	});
	return { list, asked, look };
}

describe('askedEpisode', () => {
	it('takes what the box can take, and nothing else', () => {
		expect(askedEpisode('70')).toBe(70);
		expect(askedEpisode(70)).toBe(70);
		for (const text of ['', null, undefined, '70.5', '0', '-5', 'x', MOST_EPISODES + 1])
			expect(askedEpisode(text)).toBeNull();
	});

	it('is a whole number within the box, or null (property)', () => {
		fc.assert(
			fc.property(fc.oneof(fc.double(), fc.integer(), fc.string()), (text) => {
				const n = askedEpisode(text);
				const takes = Number.isInteger(Number(text)) && Number(text) >= 1;
				expect(n).toBe(takes && Number(text) <= MOST_EPISODES ? Number(text) : null);
			})
		);
	});
});

describe('JumpLook', () => {
	it('reads what the episode’s own page reads, and learns of it', async () => {
		const { list, asked, look } = page(seq(1, 100), 48);
		await look.find(70);
		expect(asked).toEqual([4]);
		expect(lastKnown(list())).toBeGreaterThanOrEqual(70);
	});

	it('asks for nothing for an episode known already', async () => {
		const { asked, look } = page(seq(1, 100), 48);
		await look.find(48);
		expect(asked).toEqual([]);
	});

	it('looks behind a gap', async () => {
		const { list, look } = page([...seq(1, 20), ...seq(60, 100)], 48);
		await look.find(90);
		expect(lastKnown(list())).toBeGreaterThanOrEqual(90);
	});

	it('settles for a page that fails, with nothing learnt', async () => {
		const { list } = page(seq(1, 100), 48);
		const look = new JumpLook(list, () => Promise.reject(new Error('down')));
		await look.find(70);
		expect(lastKnown(list())).toBe(48);
	});

	it('stops the reads of its own page when it ends', async () => {
		const { list } = page(seq(1, 100), 48);
		let out: AbortSignal | undefined;
		const look = new JumpLook(list, (_page, signal) => {
			out = signal;
			return new Promise(() => {});
		});
		void look.find(70);
		expect(out?.aborted).toBe(false);
		look.end();
		expect(out?.aborted).toBe(true);
	});

	it('says when a look ends unfinished, each on its own', () => {
		const { list } = page(seq(1, 100), 48);
		const look = new JumpLook(list, () => new Promise(() => {}));
		void look.find(70);
		const first = look.signal;
		expect(first.aborted).toBe(false);
		void look.find(80);
		expect(first.aborted).toBe(true);
		expect(look.signal.aborted).toBe(false);
		look.end();
		expect(look.signal.aborted).toBe(true);
	});

	it('never settles once ended or taken over', async () => {
		const { list } = page(seq(1, 100), 48);
		const out: (() => void)[] = [];
		const look = new JumpLook(list, () => new Promise<void>((resolve) => out.push(resolve)));
		const over: number[] = [];
		void look.find(70).then(() => over.push(70));
		void look.find(80).then(() => over.push(80));
		look.end();
		out.forEach((land) => land());
		await settled();
		expect(over).toEqual([]);
	});

	it('learns of every episode listed past the count, within the limit (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.tuple(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 1, max: 80 })), {
					minLength: 1,
					maxLength: 5
				}),
				fc.nat(),
				fc.constantFrom(12, 5),
				async (runs, pick, pageSize) => {
					const listed = seq(1, 20);
					for (const [gap, length] of runs) {
						const from = listed[listed.length - 1] + gap + 1;
						listed.push(...seq(from, from + length - 1));
					}
					const episode = listed[pick % listed.length];
					const { list, asked, look } = page(listed, 12, pageSize);
					await look.find(episode);
					expect(lastKnown(list())).toBeGreaterThanOrEqual(episode);
					// Its own pages, and the ones past them.
					expect(asked.length).toBeLessThanOrEqual(2 + MOST_READS);
				}
			)
		);
	});
});

describe('namedTotal and jumpMax', () => {
	it("name Kitsu's count while nothing known runs past it, and reach it", () => {
		expect(namedTotal(12, 12)).toBe(12);
		expect(jumpMax(12, 3)).toBe(12);
	});

	it('name no total once the list runs past the count, and reach the last episode known', () => {
		expect(namedTotal(12, 13)).toBeNull();
		expect(jumpMax(12, 13)).toBe(13);
	});

	it("name no total where nothing counts the show, and reach the box's own limit", () => {
		for (const count of [null, undefined, 0]) {
			expect(namedTotal(count, 40)).toBeNull();
			expect(jumpMax(count, 40)).toBe(MOST_EPISODES);
		}
	});

	it('never name a total below an episode known, and always reach both (property)', () => {
		fc.assert(
			fc.property(
				fc.option(fc.integer({ min: 0, max: 3000 }), { nil: null }),
				fc.integer({ min: 0, max: 3000 }),
				(count, lastSeen) => {
					const total = namedTotal(count, lastSeen);
					if (total !== null) {
						expect(total).toBe(count);
						expect(total).toBeGreaterThanOrEqual(lastSeen);
					} else expect(!count || lastSeen > count).toBe(true);
					const max = jumpMax(count, lastSeen);
					expect(max).toBe(count ? Math.max(count, lastSeen) : MOST_EPISODES);
				}
			)
		);
	});
});
