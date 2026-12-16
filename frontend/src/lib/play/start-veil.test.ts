import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	clock,
	episodeInPages,
	episodeNumeral,
	loadVeil,
	unitNumeral,
	veilMode,
	veilResumeAt,
	type VeilInput
} from './start-veil';
import { episodeAnswer } from '$lib/testing/wire-answers';
import type { StartPhase } from './start-state';

const base: VeilInput = {
	phase: 'playing',
	resumeHolding: false,
	switchBusy: false,
	fullscreen: false,
	videoFullscreen: false,
	playerError: false,
	customControls: true
};

describe('veilMode', () => {
	it('a start and a stall show the veil with the custom controls', () => {
		expect(veilMode({ ...base, phase: 'starting' })).toBe('start');
		expect(veilMode({ ...base, phase: 'stalled' })).toBe('stall');
		expect(veilMode({ ...base, phase: 'playing' })).toBe('off');
		expect(veilMode({ ...base, phase: 'paused' })).toBe('off');
	});

	it("with Chromium's own controls a start or a stall is theirs, but a resume hold is ours", () => {
		const native = { ...base, customControls: false };
		expect(veilMode({ ...native, phase: 'starting' })).toBe('off');
		expect(veilMode({ ...native, phase: 'stalled' })).toBe('off');
		expect(veilMode({ ...native, phase: 'paused', resumeHolding: true })).toBe('start');
	});

	it('a resume hold is a start, whatever the phase reads', () => {
		expect(veilMode({ ...base, phase: 'paused', resumeHolding: true })).toBe('start');
	});

	it('a switch shows the next episode in fullscreen; windowed, the page overlay has it', () => {
		expect(veilMode({ ...base, switchBusy: true, fullscreen: true })).toBe('start');
		expect(veilMode({ ...base, switchBusy: true })).toBe('off');
	});

	it('an error, or a video fullscreen on its own, shows no veil', () => {
		expect(veilMode({ ...base, phase: 'starting', playerError: true })).toBe('off');
		expect(veilMode({ ...base, resumeHolding: true, videoFullscreen: true })).toBe('off');
	});

	it('is total: an error always wins, and a playing or paused stream with nothing else on shows nothing', () => {
		const phases: StartPhase[] = ['idle', 'starting', 'playing', 'stalled', 'paused', 'ended'];
		fc.assert(
			fc.property(
				fc.record({
					phase: fc.constantFrom(...phases),
					resumeHolding: fc.boolean(),
					switchBusy: fc.boolean(),
					fullscreen: fc.boolean(),
					videoFullscreen: fc.boolean(),
					playerError: fc.boolean(),
					customControls: fc.boolean()
				}),
				(input) => {
					const mode = veilMode(input);
					expect(['off', 'start', 'stall']).toContain(mode);
					if (input.playerError || input.videoFullscreen) expect(mode).toBe('off');
					if (
						!input.resumeHolding &&
						!input.switchBusy &&
						input.phase !== 'starting' &&
						input.phase !== 'stalled'
					)
						expect(mode).toBe('off');
				}
			)
		);
	});
});

describe('loadVeil', () => {
	it('reads a start or a stall whichever controls draw it', () => {
		for (const customControls of [true, false]) {
			expect(loadVeil({ ...base, customControls, phase: 'starting' })).toBe('start');
			expect(loadVeil({ ...base, customControls, phase: 'stalled' })).toBe('stall');
			expect(loadVeil({ ...base, customControls, phase: 'playing' })).toBe('off');
		}
	});

	it('is the custom veil whatever the controls (property)', () => {
		const phase = fc.constantFrom<StartPhase>('idle', 'starting', 'playing', 'paused', 'stalled');
		fc.assert(
			fc.property(
				phase,
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				(
					p,
					resumeHolding,
					switchBusy,
					fullscreen,
					videoFullscreen,
					playerError,
					customControls
				) => {
					const input = {
						phase: p,
						resumeHolding,
						switchBusy,
						fullscreen,
						videoFullscreen,
						playerError
					};
					return (
						loadVeil({ ...input, customControls }) === veilMode({ ...input, customControls: true })
					);
				}
			)
		);
	});
});

describe('clock', () => {
	it('reads m:ss under an hour and h:mm:ss from there', () => {
		expect(clock(0)).toBe('0:00');
		expect(clock(400.7)).toBe('6:40');
		expect(clock(3599)).toBe('59:59');
		expect(clock(3600)).toBe('1:00:00');
		expect(clock(-5)).toBe('0:00');
		expect(clock(Number.NaN)).toBe('0:00');
	});

	it('round-trips whole seconds', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 99 * 3600 }), (s) => {
				const parts = clock(s).split(':').map(Number);
				const back = parts.reduce((acc, p) => acc * 60 + p, 0);
				expect(back).toBe(s);
			})
		);
	});
});

describe('veilResumeAt', () => {
	it('is the point from a second in, as the clock reads it', () => {
		expect(veilResumeAt(1)).toBe(1);
		expect(veilResumeAt(1740.5)).toBe(1740.5);
	});
	it('is none for no point, or one less than a second in, which reads 0:00', () => {
		expect(veilResumeAt(null)).toBeNull();
		expect(veilResumeAt(0.4)).toBeNull();
		expect(veilResumeAt(0.999)).toBeNull();
	});
	it('never says it resumes at 0:00', () => {
		fc.assert(
			fc.property(fc.double({ min: 0, max: 10_000, noNaN: true }), (point) => {
				const at = veilResumeAt(point);
				expect(at === null || clock(at) !== '0:00').toBe(true);
				expect(at === null || at === point).toBe(true);
			})
		);
	});
});

describe('unitNumeral', () => {
	it('writes a video of several episodes as its first and last numerals, joined', () => {
		expect(unitNumeral(1, 2)).toBe('01–02');
		expect(unitNumeral(9, 10)).toBe('09–10');
		expect(unitNumeral(12, 13)).toBe('12–13');
	});

	it("writes a video of one episode as that episode's numeral", () => {
		expect(unitNumeral(1, null)).toBe('01');
		expect(unitNumeral(3, 3)).toBe('03');
		expect(unitNumeral(7.5, null)).toBe('7.5');
	});
});

describe('episodeNumeral', () => {
	it('pads a whole episode under ten to two digits, and leaves the rest as they are', () => {
		expect(episodeNumeral(0)).toBe('00');
		expect(episodeNumeral(3)).toBe('03');
		expect(episodeNumeral(12)).toBe('12');
		expect(episodeNumeral(367)).toBe('367');
		expect(episodeNumeral(7.5)).toBe('7.5');
	});

	it('always names the same number', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 5000 }), (n) => {
				expect(Number(episodeNumeral(n))).toBe(n);
			})
		);
	});
});

describe('episodeInPages', () => {
	const ep = (id: string, number: number | null, relative: number | null = null) =>
		episodeAnswer({ id, number, relative_number: relative });

	it('finds the episode on whichever cached page holds it', () => {
		const pages = new Map([
			[1, [ep('a', 1), ep('b', 2)]],
			[2, [ep('c', 21), ep('d', 22)]]
		]);
		expect(episodeInPages(pages.values(), 22)?.id).toBe('d');
		expect(episodeInPages(pages.values(), 1)?.id).toBe('a');
	});

	it('reads the relative number when the episode has no absolute one', () => {
		const pages = [[ep('a', null, 3)]];
		expect(episodeInPages(pages, 3)?.id).toBe('a');
	});

	it('prefers the absolute number over the relative one', () => {
		const pages = [[ep('a', 13, 1), ep('b', 1, 1)]];
		expect(episodeInPages(pages, 1)?.id).toBe('b');
	});

	it('is null when no cached page holds the episode', () => {
		expect(episodeInPages([[ep('a', 1)]], 2)).toBeNull();
		expect(episodeInPages([], 1)).toBeNull();
		expect(episodeInPages([[ep('a', null, null)]], -1)).toBeNull();
	});

	it('returns an episode whose number is the one asked, or nothing when none has it', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.array(
						fc.record({
							number: fc.option(fc.integer({ min: 0, max: 30 }), { nil: null }),
							relative: fc.option(fc.integer({ min: 0, max: 30 }), { nil: null })
						}),
						{ maxLength: 6 }
					),
					{ maxLength: 4 }
				),
				fc.integer({ min: 0, max: 30 }),
				(raw, wanted) => {
					const pages = raw.map((page, p) =>
						page.map((e, i) => ep(`${p}-${i}`, e.number, e.relative))
					);
					const found = episodeInPages(pages, wanted);
					const shown = (e: ReturnType<typeof ep>) => e.number ?? e.relative_number;
					const any = pages.flat().some((e) => shown(e) === wanted);
					expect(found === null).toBe(!any);
					if (found) expect(shown(found)).toBe(wanted);
				}
			)
		);
	});
});
