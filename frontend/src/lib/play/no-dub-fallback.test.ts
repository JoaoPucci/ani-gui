// Auto-play onto an episode with no dub plays it again with subtitles
// at once, and the slip says so only once that switch played.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { PLAYED, SKIPPED, type SwitchAsk, type SwitchAsked, type SwitchEnd } from './no-dub';
import { switchFallingBack } from './no-dub-fallback';

const noDub = { kind: 'no_dub', sub_served: true };
const other = { kind: 'episode_unavailable' };
const failed = (error: unknown, over: Partial<SwitchAsked> = {}): SwitchEnd => ({
	kind: 'failed',
	error,
	asked: { mode: 'dub', sourcesOn: true, ...over }
});
/** Auto-play meeting an episode with no dub. */
const metNoDub = failed(noDub, { automatic: true });

/** A page whose switches end as `ends` says, in order, recording what
 *  each was asked and when the slip moved. */
function page(...ends: SwitchEnd[]) {
	const log: string[] = [];
	const asks: SwitchAsk[] = [];
	const switchOnce = vi.fn(async (ask: SwitchAsk) => {
		asks.push(ask);
		log.push(`switch ${asks.length} asked`);
		await Promise.resolve();
		log.push(`switch ${asks.length} ended`);
		return ends[asks.length - 1];
	});
	const subbed = vi.fn(() => void log.push('slip'));
	return { deps: { switchOnce, subbed }, asks, log, subbed };
}

describe('switchFallingBack', () => {
	it('plays an auto-play onto an episode with no dub again with subtitles, then moves the slip', async () => {
		const p = page(metNoDub, PLAYED);
		const end = await switchFallingBack({ automatic: true }, p.deps);
		expect(end).toBe(PLAYED);
		expect(p.asks).toEqual([{ automatic: true }, { mode: 'sub' }]);
		expect(p.log).toEqual([
			'switch 1 asked',
			'switch 1 ended',
			'switch 2 asked',
			'switch 2 ended',
			'slip'
		]);
	});

	it('leaves the slip alone when the switch with subtitles fails, and answers its failure', async () => {
		const second = failed(other, { mode: 'sub' });
		const p = page(metNoDub, second);
		expect(await switchFallingBack({ automatic: true }, p.deps)).toBe(second);
		expect(p.asks).toHaveLength(2);
		expect(p.subbed).not.toHaveBeenCalled();
	});

	it('leaves the slip alone when the switch with subtitles is skipped, and answers that', async () => {
		const p = page(metNoDub, SKIPPED);
		expect(await switchFallingBack({ automatic: true }, p.deps)).toBe(SKIPPED);
		expect(p.asks).toHaveLength(2);
		expect(p.subbed).not.toHaveBeenCalled();
	});

	it('plays nothing again for a switch that played, was skipped, or failed otherwise', async () => {
		const ends = [
			PLAYED,
			SKIPPED,
			failed(other, { automatic: true }),
			// A step the viewer took is told instead ($lib/play/no-dub).
			failed(noDub),
			failed(noDub, { automatic: true, quiet: true }),
			failed(noDub, { automatic: true, sourcesOn: false }),
			failed(noDub, { automatic: true, mode: 'sub' })
		];
		for (const first of ends) {
			const p = page(first);
			expect(await switchFallingBack({}, p.deps)).toBe(first);
			expect(p.asks).toHaveLength(1);
			expect(p.subbed).not.toHaveBeenCalled();
		}
	});

	it('keeps the end of the switch with subtitles when the slip throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page(metNoDub, PLAYED);
			p.deps.subbed.mockImplementation(() => {
				throw new Error('slip');
			});
			expect(await switchFallingBack({ automatic: true }, p.deps)).toBe(PLAYED);
			expect(logged).toHaveBeenCalledOnce();
		} finally {
			logged.mockRestore();
		}
	});

	it('asks a second switch exactly when the first met no dub on auto-play, and moves the slip exactly when it played', async () => {
		const asked = fc.record(
			{
				automatic: fc.boolean(),
				quiet: fc.boolean(),
				mode: fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				sourcesOn: fc.boolean()
			},
			{ requiredKeys: ['mode', 'sourcesOn'] }
		);
		const end = fc.oneof(
			fc.constant(PLAYED),
			fc.constant(SKIPPED),
			// The one end that asks again, so it is drawn often.
			fc.constant(metNoDub),
			fc
				.tuple(fc.constantFrom(noDub, other), asked)
				.map(([error, a]): SwitchEnd => ({ kind: 'failed', error, asked: a }))
		);
		await fc.assert(
			fc.asyncProperty(end, end, async (first, second) => {
				const p = page(first, second);
				const result = await switchFallingBack({ automatic: true }, p.deps);
				const again =
					first.kind === 'failed' &&
					first.error === noDub &&
					first.asked.automatic === true &&
					first.asked.quiet !== true &&
					first.asked.mode === 'dub' &&
					first.asked.sourcesOn;
				expect(p.asks).toEqual(
					again ? [{ automatic: true }, { mode: 'sub' }] : [{ automatic: true }]
				);
				expect(result).toBe(again ? second : first);
				expect(p.subbed).toHaveBeenCalledTimes(again && second.kind === 'played' ? 1 : 0);
			})
		);
	});
});
