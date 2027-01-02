import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
	openChangeShow,
	openPicker,
	type ChangeShowDeps,
	type PickerOpenDeps
} from './change-show';

function deps(
	over: Partial<ChangeShowDeps> = {}
): ChangeShowDeps & { open: ReturnType<typeof vi.fn> } {
	return {
		playKnown: () => true,
		refreshing: () => false,
		rowSettled: async () => true,
		open: vi.fn(),
		...over
	} as ChangeShowDeps & { open: ReturnType<typeof vi.fn> };
}

describe('openChangeShow', () => {
	it('opens at once when the page has what Play reads and no row is read again', async () => {
		const d = deps();
		const settled = vi.fn(async () => true);
		d.rowSettled = settled;
		await openChangeShow(d);
		expect(d.open).toHaveBeenCalledTimes(1);
		expect(settled).not.toHaveBeenCalled();
	});

	it('opens nothing before the page has what Play reads', async () => {
		const d = deps({ playKnown: () => false });
		await openChangeShow(d);
		expect(d.open).not.toHaveBeenCalled();
	});

	it('waits for the row Play goes on from, and opens only once it is read', async () => {
		let settle!: (holds: boolean) => void;
		const order: string[] = [];
		const d = deps({
			refreshing: () => true,
			rowSettled: () =>
				new Promise<boolean>((r) => {
					order.push('wait');
					settle = r;
				})
		});
		d.open.mockImplementation(() => order.push('open'));
		const pressed = openChangeShow(d);
		await Promise.resolve();
		expect(d.open).not.toHaveBeenCalled();
		settle(true);
		await pressed;
		// The episode is read as the page has it after the row's read.
		expect(order).toEqual(['wait', 'open']);
	});

	it('waits for what Play reads while it is read again, and opens once it is in', async () => {
		// The settings a press waited for turned the audio: the source is
		// asked again, and what Play reads is out until it answers.
		let known = false;
		const d = deps({
			playKnown: () => known,
			refreshing: () => !known,
			rowSettled: async () => {
				known = true;
				return true;
			}
		});
		await openChangeShow(d);
		expect(d.open).toHaveBeenCalledTimes(1);
	});

	it('opens nothing when the press no longer holds the page after the wait, or the wait ran out', async () => {
		const d = deps({ refreshing: () => true, rowSettled: async () => false });
		await openChangeShow(d);
		expect(d.open).not.toHaveBeenCalled();
	});

	it('opens nothing when what Play reads is asked for again during the wait', async () => {
		let known = true;
		const d = deps({
			playKnown: () => known,
			refreshing: () => true,
			rowSettled: async () => {
				known = false;
				return true;
			}
		});
		await openChangeShow(d);
		expect(d.open).not.toHaveBeenCalled();
	});

	describe('a press nobody holds the promise of', () => {
		afterEach(() => vi.restoreAllMocks());

		const boom = new Error('boom');
		const cases: [string, Partial<ChangeShowDeps>][] = [
			[
				'a readiness check that throws',
				{
					playKnown: () => {
						throw boom;
					}
				}
			],
			[
				'a refresh check that throws',
				{
					refreshing: () => {
						throw boom;
					}
				}
			],
			[
				'a wait that rejects',
				{
					refreshing: () => true,
					rowSettled: async () => {
						throw boom;
					}
				}
			],
			[
				'a wait that throws before it waits',
				{
					refreshing: () => true,
					rowSettled: () => {
						throw boom;
					}
				}
			]
		];
		for (const [what, over] of cases) {
			it(`settles on ${what}, logged once, opening nothing`, async () => {
				const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
				const d = deps(over);
				await expect(openChangeShow(d)).resolves.toBeUndefined();
				expect(d.open).not.toHaveBeenCalled();
				expect(logged).toHaveBeenCalledTimes(1);
				expect(logged.mock.calls[0]).toContain(boom);
			});
		}

		it('settles when opening the picker throws, logged once', async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const d = deps();
			d.open.mockImplementation(() => {
				throw boom;
			});
			await expect(openChangeShow(d)).resolves.toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0]).toContain(boom);
		});
	});
});

describe('openPicker', () => {
	function picker(over: Partial<PickerOpenDeps> = {}) {
		const holds = () => true;
		const end = () => {};
		const deps = {
			click: vi.fn(() => holds),
			resumes: () => true,
			wait: vi.fn(() => end),
			start: vi.fn(),
			ask: vi.fn((_holds: () => boolean, named: (episode: number | null) => void) => named(7)),
			...over
		};
		return { deps, holds, end };
	}

	it('names the episode Play would open for a page that resumes a row, asked while the press holds', () => {
		const { deps, holds } = picker();
		openPicker(deps);
		expect(deps.ask).toHaveBeenCalledWith(holds, expect.any(Function));
		expect(deps.start).toHaveBeenCalledWith(7);
		expect(deps.wait).not.toHaveBeenCalled();
	});

	it('names none when that could not be asked, as Play names none', () => {
		const { deps } = picker({ ask: vi.fn((_h, named) => named(null)) });
		openPicker(deps);
		expect(deps.start).toHaveBeenCalledWith(null);
	});

	it('leaves the picker to ask for itself on a page that resumes no row, Change busy until it opens', () => {
		const { deps, end } = picker({ resumes: () => false });
		openPicker(deps);
		expect(deps.ask).not.toHaveBeenCalled();
		expect(deps.start).toHaveBeenCalledWith(undefined, end);
	});

	it('takes the press first, and opens once, whichever way (property)', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.option(fc.integer({ min: 1, max: 99 }), { nil: null }),
				(resumes, answer) => {
					const order: string[] = [];
					const { deps } = picker({
						click: vi.fn(() => {
							order.push('click');
							return () => true;
						}),
						resumes: () => resumes,
						ask: vi.fn((_h, named) => named(answer)),
						start: vi.fn(() => void order.push('start'))
					});
					openPicker(deps);
					expect(order).toEqual(['click', 'start']);
					expect(deps.start).toHaveBeenCalledWith(
						...(resumes ? [answer] : [undefined, expect.any(Function)])
					);
				}
			)
		);
	});
});
