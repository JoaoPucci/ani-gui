import { describe, it, expect } from 'vitest';
import { decideAutoPlayNext } from './auto-play-next';
import { fakeStep } from '../../test/steps-fake';

// Satsuriku no Tenshi's four web-only episodes follow its twelve as
// the extras 12.1 to 12.4, and they are the story's ending: stepping
// from one extra goes to the next extra beside the same episode before
// it goes on to the next whole episode.
const SATSURIKU = [12.1, 12.2, 12.3, 12.4];

// The steps are the backend's (offer/steps.rs), answered by its fake.
const around = (playing: number, extras: number[], cap: number | null = null) =>
	fakeStep({ playing, cap, extras: extras.map(String) }).around!;
const nextEpisode = (playing: number, extras: number[] = []) =>
	around(playing, extras).next.episode;
const previousEpisode = (playing: number, extras: number[] = []) =>
	around(playing, extras).previous.episode;
const stepAllowed = (playing: number, cap: number | null, extras: number[]) =>
	around(playing, extras, cap).next.open;

describe('stepping among the extras beside one episode', () => {
	it('steps from an extra to the next extra beside the same episode', () => {
		expect(nextEpisode(12.1, SATSURIKU)).toBe(12.2);
		expect(nextEpisode(12.3, SATSURIKU)).toBe(12.4);
		expect(previousEpisode(12.2, SATSURIKU)).toBe(12.1);
		expect(previousEpisode(12.4, SATSURIKU)).toBe(12.3);
	});

	it('leaves the run to the whole episodes either side', () => {
		expect(nextEpisode(12.4, SATSURIKU)).toBe(13);
		expect(previousEpisode(12.1, SATSURIKU)).toBe(12);
		// A recap alone beside its episode steps as before.
		expect(nextEpisode(7.5, [7.5])).toBe(8);
		expect(previousEpisode(7.5, [7.5])).toBe(7);
		// Extras beside another episode are not this run.
		expect(nextEpisode(7.5, [7.5, 8.5])).toBe(8);
	});

	it('steps from a whole episode as before', () => {
		expect(nextEpisode(12, SATSURIKU)).toBe(13);
		expect(previousEpisode(13, SATSURIKU)).toBe(12);
		expect(nextEpisode(7, [7.5])).toBe(8);
	});

	it('lets a step past the cap land on a listed extra, and nowhere else', () => {
		// From the extra before it, from the last whole episode, from the
		// episode before the cap, and with no cap.
		expect(stepAllowed(12.1, 12, SATSURIKU)).toBe(true);
		expect(stepAllowed(12.4, 12, SATSURIKU)).toBe(false);
		expect(stepAllowed(11, 12, SATSURIKU)).toBe(true);
		expect(stepAllowed(98, null, [])).toBe(true);
	});

	it('auto-plays through the run and stops at its end', () => {
		// The step is the backend's (offer/steps.rs), answered by its fake.
		const at = (playing: number) =>
			decideAutoPlayNext({
				enabled: true,
				next: fakeStep({ playing, cap: 12, extras: SATSURIKU.map(String) }).around?.next
			});
		expect(at(12.1)).toEqual({ advance: true, target: 12.2 });
		expect(at(12.3)).toEqual({ advance: true, target: 12.4 });
		expect(at(12.4)).toEqual({ advance: false });
		expect(at(12)).toEqual({ advance: false });
	});

	it('reads the listed tags as numbers, and only those naming an extra', () => {
		const tags = ['12.1', '12.2', 'x', '', '0'];
		expect(fakeStep({ playing: 12.1, extras: tags }).around?.next.episode).toBe(12.2);
		expect(fakeStep({ playing: 12.2, extras: tags }).around?.next.episode).toBe(13);
	});
});
