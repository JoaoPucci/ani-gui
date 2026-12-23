// "Look for the dub" plays the episode on screen again in the audio
// asked, at the moment the look started, quietly, and turns the
// switch's end into what the look reads.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Holds } from './file-place';
import { PLAYED, SKIPPED, type SwitchAsk, type SwitchEnd } from './no-dub';
import { lookPlay } from './dub-look-play';

/** A page whose switch ends as `end`, recording what was kept and
 *  asked, in order. */
function page(
	end: SwitchEnd,
	served = { covers: null as number | null, split: null as number | null }
) {
	const log: string[] = [];
	const kept: { seconds: number; holds?: Holds }[] = [];
	const asked: { place: number | undefined; ask: SwitchAsk }[] = [];
	const play = lookPlay({
		episode: 1,
		served,
		capture: (seconds, holds) => {
			log.push('kept');
			kept.push(holds ? { seconds, holds } : { seconds });
		},
		switchTo: async (place, ask) => {
			log.push('switched');
			asked.push({ place, ask });
			return end;
		}
	});
	return { play, log, kept, asked };
}

describe('lookPlay', () => {
	it('keeps the moment, then switches quietly in the audio asked, and resolves once it played', async () => {
		const p = page(PLAYED);
		await expect(p.play('dub', 300)).resolves.toBeUndefined();
		expect(p.log).toEqual(['kept', 'switched']);
		expect(p.kept).toEqual([{ seconds: 300 }]);
		expect(p.asked).toEqual([{ place: undefined, ask: { mode: 'dub', quiet: true } }]);
	});

	it('asks with the later episode a file holds when the moment lies in it, keeping what the file holds', async () => {
		const p = page(PLAYED, { covers: 2, split: 1440 });
		await p.play('sub', 1500);
		expect(p.kept).toEqual([{ seconds: 1500, holds: { last: 2, split: 1440 } }]);
		expect(p.asked).toEqual([{ place: 2, ask: { mode: 'sub', quiet: true } }]);
	});

	it("rejects with the play's own error when the switch failed", async () => {
		const error = { kind: 'no_dub', sub_served: true };
		const p = page({ kind: 'failed', error, asked: { mode: 'dub', sourcesOn: true, quiet: true } });
		await expect(p.play('dub', 10)).rejects.toBe(error);
	});

	it('rejects when the switch played nothing', async () => {
		const p = page(SKIPPED);
		await expect(p.play('sub', 10)).rejects.toThrow('not played');
	});

	it('resolves exactly when the switch played, for any moment and audio', async () => {
		const end = fc.constantFrom<SwitchEnd>(PLAYED, SKIPPED, {
			kind: 'failed',
			error: new Error('down'),
			asked: { mode: 'dub', sourcesOn: true, quiet: true }
		});
		await fc.assert(
			fc.asyncProperty(
				end,
				fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				fc.double({ min: 0, max: 10_000, noNaN: true }),
				async (e, mode, at) => {
					const p = page(e);
					const played = await p.play(mode, at).then(
						() => true,
						() => false
					);
					expect(played).toBe(e.kind === 'played');
					expect(p.asked.map((a) => a.ask)).toEqual([{ mode, quiet: true }]);
					expect(p.kept).toEqual([{ seconds: at }]);
				}
			)
		);
	});
});
