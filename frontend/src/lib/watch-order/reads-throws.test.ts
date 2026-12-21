// The watch-order pages read through stripReads and latestRead, whose
// answers land on promises nobody holds. A drawing that throws is
// logged once, nothing rejects, and the reads go on: a walk whose
// drawing threw still counts as walked, and a read that rejects shows
// nothing rather than escaping.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stripReads } from './strip-reads';
import { latestRead } from './latest-read';

afterEach(() => vi.restoreAllMocks());
const settle = () => new Promise((r) => setTimeout(r, 0));

function watchEscapes() {
	const escaped: unknown[] = [];
	const note = (e: unknown) => escaped.push(e);
	process.on('unhandledRejection', note);
	return { escaped, stop: () => process.off('unhandledRejection', note) };
}

describe('stripReads whose drawing throws', () => {
	it('logs once, counts the walk as walked, and reads again on a link', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const watch = watchEscapes();
		try {
			const thrown = new Error('drawing threw');
			let drawn: string | null = null;
			let breakNext = true;
			const rereads: string[] = [];
			const reads = stripReads<string>({
				current: () => drawn ?? 'shown',
				reread: async (shown) => {
					rereads.push(shown);
					return 'again';
				},
				show: (d) => {
					if (breakNext) {
						breakNext = false;
						throw thrown;
					}
					drawn = d;
				}
			});
			reads.walk(Promise.resolve('walked'));
			await settle();
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			// Walked: a link reads the rows again at once.
			reads.linked();
			await settle();
			expect(rereads).toHaveLength(1);
			expect(drawn).toBe('again');
			expect(watch.escaped).toEqual([]);
		} finally {
			watch.stop();
		}
	});

	it('logs a re-read whose drawing throws, once, and nothing escapes', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const watch = watchEscapes();
		try {
			const thrown = new Error('drawing threw');
			const reads = stripReads<string>({
				current: () => 'shown',
				reread: async () => 'again',
				show: (d) => {
					if (d === 'again') throw thrown;
				}
			});
			reads.walk(Promise.resolve('walked'));
			await settle();
			reads.linked();
			await settle();
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(watch.escaped).toEqual([]);
		} finally {
			watch.stop();
		}
	});
});

describe('latestRead whose read or drawing throws', () => {
	it('logs a drawing that throws once, and nothing escapes', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const watch = watchEscapes();
		try {
			const thrown = new Error('drawing threw');
			const reads = latestRead<string>((v) => {
				if (v === 'answer') throw thrown;
			});
			reads.start(async () => 'answer');
			await settle();
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(watch.escaped).toEqual([]);
		} finally {
			watch.stop();
		}
	});

	it('logs a read that rejects or throws once, leaves nothing shown, and nothing escapes', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const watch = watchEscapes();
		try {
			const shown: (string | null)[] = [];
			const reads = latestRead<string>((v) => shown.push(v));
			const rejected = new Error('the read rejected');
			reads.start(() => Promise.reject(rejected));
			await settle();
			const thrown = new Error('the read threw');
			reads.refresh(() => {
				throw thrown;
			});
			await settle();
			expect(shown).toEqual([null]);
			expect(logged.mock.calls.filter((c) => c.includes(rejected))).toHaveLength(1);
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(watch.escaped).toEqual([]);
		} finally {
			watch.stop();
		}
	});
});
