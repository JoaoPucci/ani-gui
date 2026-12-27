import { beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

const apiMock = vi.hoisted(() => ({
	availabilityBatch: vi.fn<typeof Api.availabilityBatch>()
}));
vi.mock('$lib/api', () => apiMock);

import type * as Api from '$lib/api';
import { anyAudio, keptAudios, listVerdicts, nextAudio } from './any-audio';

const verdict = fc.constantFrom<boolean | undefined>(true, false, undefined);

describe('anyAudio: a list keeps a show any audio has', () => {
	it('is yes when either audio has it, whatever the other says', () => {
		for (const other of [true, false, undefined]) {
			expect(anyAudio(true, other)).toBe(true);
			expect(anyAudio(other, true)).toBe(true);
		}
	});

	it('is no only when both audios are known not to have it', () => {
		expect(anyAudio(false, false)).toBe(false);
		expect(anyAudio(false, undefined)).toBeUndefined();
		expect(anyAudio(undefined, false)).toBeUndefined();
		expect(anyAudio(undefined, undefined)).toBeUndefined();
	});

	it('never depends on which audio is which', () => {
		fc.assert(
			fc.property(verdict, verdict, (sub, dub) => {
				expect(anyAudio(sub, dub)).toBe(anyAudio(dub, sub));
			})
		);
	});
});

describe('nextAudio: the subtitles first, the dub only after a subtitles "no"', () => {
	it('asks the subtitles of a show nothing is known of', () => {
		expect(nextAudio(undefined, undefined)).toBe('sub');
	});

	it('asks the dub only once the subtitles are known to be missing', () => {
		expect(nextAudio(false, undefined)).toBe('dub');
	});

	it('asks the subtitles of a show whose dub is known to be missing', () => {
		expect(nextAudio(undefined, false)).toBe('sub');
	});

	it('asks no dub when its answer could not change how the show is drawn', () => {
		expect(nextAudio(undefined, undefined, false)).toBe('sub');
		expect(nextAudio(false, undefined, false)).toBeNull();
		expect(nextAudio(false, undefined, true)).toBe('dub');
	});

	it('never asks the dub when it does not matter, and otherwise asks as before', () => {
		fc.assert(
			fc.property(verdict, verdict, (sub, dub) => {
				expect(nextAudio(sub, dub, false)).not.toBe('dub');
				const asked = nextAudio(sub, dub, true);
				expect(nextAudio(sub, dub, false)).toBe(asked === 'dub' ? null : asked);
			})
		);
	});

	it('asks nothing of a show with a verdict', () => {
		expect(nextAudio(true, undefined)).toBeNull();
		expect(nextAudio(undefined, true)).toBeNull();
		expect(nextAudio(false, false)).toBeNull();
	});

	it('asks the dub only after a subtitles "no", and asks until the show has a verdict', () => {
		fc.assert(
			fc.property(verdict, verdict, (sub, dub) => {
				const next = nextAudio(sub, dub);
				if (next === 'dub') expect(sub).toBe(false);
				if (next === 'sub') expect(sub).toBeUndefined();
				expect(next === null).toBe(anyAudio(sub, dub) !== undefined);
			})
		);
	});

	it('reaches a verdict within two asks whatever each audio answers', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), (subHas, dubHas) => {
				const known: { sub?: boolean; dub?: boolean } = {};
				let asks = 0;
				for (
					let next = nextAudio(known.sub, known.dub);
					next;
					next = nextAudio(known.sub, known.dub)
				) {
					known[next] = next === 'sub' ? subHas : dubHas;
					asks += 1;
				}
				expect(asks).toBe(subHas ? 1 : 2);
				expect(anyAudio(known.sub, known.dub)).toBe(subHas || dubHas);
			})
		);
	});
});

describe('listVerdicts', () => {
	it('lists the shows with a verdict, and leaves the others out', () => {
		expect(
			listVerdicts(['a', 'b', 'c', 'd'], {
				sub: { a: true, b: false, c: false },
				dub: { b: true, c: false }
			})
		).toEqual({ a: true, b: true, c: false });
	});
});

describe('keptAudios: what is kept of each audio, from the batch', () => {
	beforeEach(() => apiMock.availabilityBatch.mockReset());

	const batch = (by: Record<string, Record<string, boolean>>) =>
		apiMock.availabilityBatch.mockImplementation(async (ids, mode) => ({
			cached: Object.fromEntries(Object.entries(by[mode] ?? {}).filter(([id]) => ids.includes(id))),
			playable_episode_counts: {}
		}));

	it('reads the subtitles of every show, and the dub of those the subtitles do not show', async () => {
		batch({ sub: { a: true, b: false }, dub: { a: false, b: true, c: true } });
		const signal = new AbortController().signal;
		const known = await keptAudios(['a', 'b', 'c'], { signal });
		expect(apiMock.availabilityBatch.mock.calls).toEqual([
			[['a', 'b', 'c'], 'sub', { signal }],
			[['b', 'c'], 'dub', { signal }]
		]);
		expect(known).toEqual({ sub: { a: true, b: false }, dub: { b: true, c: true } });
	});

	it('reads no dub when the subtitles show every show', async () => {
		batch({ sub: { a: true } });
		expect(await keptAudios(['a'])).toEqual({ sub: { a: true }, dub: {} });
		expect(apiMock.availabilityBatch).toHaveBeenCalledTimes(1);
	});

	it('rejects as the subtitles read does', async () => {
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('offline'));
		await expect(keptAudios(['a'])).rejects.toThrow('offline');
	});

	it('leaves the dub not known when its read fails', async () => {
		apiMock.availabilityBatch
			.mockResolvedValueOnce({ cached: { a: false }, playable_episode_counts: {} })
			.mockRejectedValueOnce(new Error('offline'));
		expect(await keptAudios(['a'])).toEqual({ sub: { a: false }, dub: {} });
	});

	it("answers the dub read's abort with the abort", async () => {
		const page = new AbortController();
		const abort = new DOMException('The operation was aborted.', 'AbortError');
		apiMock.availabilityBatch
			.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} })
			.mockImplementationOnce(async () => {
				page.abort();
				throw abort;
			});
		await expect(keptAudios(['a'], { signal: page.signal })).rejects.toBe(abort);
	});
});
