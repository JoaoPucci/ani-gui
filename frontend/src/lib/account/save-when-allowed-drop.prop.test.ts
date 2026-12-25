import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { saveWhenAllowed } from './save-when-allowed';
import { DROP_RETRY_GAPS_S } from './connection-drop';

const dropped = () =>
	Object.assign(new Error('unreachable'), {
		status: 503,
		detail: JSON.stringify({ key: 'error.network.unreachable' })
	});

/** Run a write that drops `drops` times before it lands; how it ended,
 *  how many tries it took, and what it waited and said. */
async function run(drops: number, gaps?: readonly number[]) {
	let tried = 0;
	const waits: number[] = [];
	let said = 0;
	const attempt = async () => {
		tried += 1;
		if (tried <= drops) throw dropped();
		return 'saved';
	};
	const ended = await saveWhenAllowed(attempt, {
		notify: () => {},
		wait: async (ms) => {
			waits.push(ms);
		},
		dropped: { notify: () => (said += 1), gaps }
	}).then(
		(v) => v,
		(e: unknown) => e
	);
	return { ended, tried, waits, said };
}

describe('the dropped-connection retry, by property', () => {
	it('lands after any number of drops the schedule covers, waiting its gaps in order', async () => {
		await fc.assert(
			fc.asyncProperty(fc.integer({ min: 0, max: DROP_RETRY_GAPS_S.length }), async (drops) => {
				const r = await run(drops);
				expect(r.ended).toBe('saved');
				expect(r.tried).toBe(drops + 1);
				expect(r.waits).toEqual(DROP_RETRY_GAPS_S.slice(0, drops).map((s) => s * 1000));
				expect(r.said).toBe(drops);
			})
		);
	});

	it('gives up after the whole schedule, however many more drops would follow', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: DROP_RETRY_GAPS_S.length + 1, max: 50 }),
				async (drops) => {
					const r = await run(drops);
					expect(r.ended).toBeInstanceOf(Error);
					expect(r.tried).toBe(DROP_RETRY_GAPS_S.length + 1);
					expect(r.waits.reduce((a, b) => a + b, 0)).toBe(
						DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000
					);
				}
			)
		);
	});

	it('tries once more than any schedule has gaps, and waits no longer than it sums to', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.integer({ min: 0, max: 120 }), { maxLength: 8 }),
				fc.integer({ min: 0, max: 20 }),
				async (gaps, drops) => {
					const r = await run(drops, gaps);
					expect(r.tried).toBe(Math.min(drops, gaps.length) + 1);
					expect(r.waits).toEqual(gaps.slice(0, Math.min(drops, gaps.length)).map((s) => s * 1000));
					expect(r.ended === 'saved').toBe(drops <= gaps.length);
				}
			)
		);
	});
});
