import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { EpisodeSwitch, EpisodeSwitchPage } from './episode-switch';
import { PLAYED, SKIPPED, type SwitchAsked } from './no-dub';
import { endOfSwitch } from './switch-end';

afterEach(() => vi.restoreAllMocks());

const ASKED: SwitchAsked = { mode: 'dub', sourcesOn: true };
const quietLog = () => vi.spyOn(console, 'error').mockImplementation(() => {});

/** A player whose stream failed, recording what a switch did to it. */
function player() {
	const state = { busy: false, error: 'the stream broke' as string | null };
	const shown: string[] = [];
	const page: EpisodeSwitchPage = {
		hold: () => (state.busy = true),
		letGo: () => (state.busy = false),
		takeError: () => {
			const taken = state.error;
			state.error = null;
			return taken;
		},
		putBackError: (e) => (state.error ??= e),
		showFailure: (_episode, message) => shown.push(message),
		word: (thrown) => `worded: ${(thrown as Error).message}`
	};
	return { page, state, shown };
}

describe('endOfSwitch', () => {
	it('answers what the switch answered', async () => {
		const { page } = player();
		expect(await endOfSwitch(2, ASKED, async () => PLAYED, page)).toBe(PLAYED);
		expect(await endOfSwitch(2, ASKED, async () => SKIPPED, page)).toBe(SKIPPED);
	});

	it('a failed play the page says its own way shows no failure, and puts the error back', async () => {
		const { page, state, shown } = player();
		const end = { kind: 'failed', error: { kind: 'no_dub' }, asked: ASKED } as const;
		const answered = await endOfSwitch(
			2,
			ASKED,
			async (sw) => {
				sw.hold(() => true);
				sw.failed(null);
				return end;
			},
			page
		);
		expect(answered).toBe(end);
		expect(shown).toEqual([]);
		expect(state).toEqual({ busy: false, error: 'the stream broke' });
	});

	/** A switch that throws once it held the player, `opened` or not. */
	const throwing = (opened: boolean, thrown: Error) => async (sw: EpisodeSwitch) => {
		sw.hold(() => true);
		sw.landed(opened);
		throw thrown;
	};

	it('a throw before the player opened ends as a failed play, shown once and logged once', async () => {
		const logged = quietLog();
		const { page, state, shown } = player();
		const thrown = new Error('the episode cannot be followed');
		const end = await endOfSwitch(2, ASKED, throwing(false, thrown), page);
		expect(end).toEqual({ kind: 'failed', error: thrown, asked: ASKED });
		expect(shown).toEqual(['worded: the episode cannot be followed']);
		expect(state).toEqual({ busy: false, error: 'the stream broke' });
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('a quiet switch that throws shows nothing: its caller reads the end', async () => {
		const logged = quietLog();
		const { page, state, shown } = player();
		const thrown = new Error('the episode cannot be followed');
		const quiet: SwitchAsked = { ...ASKED, quiet: true };
		const end = await endOfSwitch(2, quiet, throwing(false, thrown), page);
		expect(end).toEqual({ kind: 'failed', error: thrown, asked: quiet });
		expect(shown).toEqual([]);
		expect(state).toEqual({ busy: false, error: 'the stream broke' });
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('whatever throws, whoever asked: never rejects, lets go, ends played only once opened (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				async (opened, quiet, automatic) => {
					const logged = quietLog();
					const { page, state, shown } = player();
					const thrown = new Error('broken');
					const asked: SwitchAsked = { ...ASKED, quiet, automatic };
					const end = await endOfSwitch(2, asked, throwing(opened, thrown), page);
					expect(end.kind).toBe(opened ? 'played' : 'failed');
					expect(state.busy).toBe(false);
					expect(state.error).toBe(opened ? null : 'the stream broke');
					expect(shown).toHaveLength(opened || quiet ? 0 : 1);
					expect(logged).toHaveBeenCalledTimes(1);
					logged.mockRestore();
				}
			)
		);
	});
});
