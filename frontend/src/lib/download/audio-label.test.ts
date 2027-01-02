import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { audioLabel, downloadedAudio, inOtherAudio, thisEpisodeAudio } from './audio-label';
import { startedDownload } from './build-args';
import { m } from '$lib/paraglide/messages';
import { locales } from '$lib/paraglide/runtime';
import type { DownloadArgs } from '$lib/api';

describe('audioLabel', () => {
	it('names the two audios apart, as the audio switch does, in every locale', () => {
		fc.assert(
			fc.property(fc.constantFrom(...locales), (locale) => {
				expect(m.app_audio_sub({}, { locale })).not.toBe(m.app_audio_dub({}, { locale }));
			})
		);
		expect([audioLabel('sub'), audioLabel('dub')]).toEqual([m.app_audio_sub(), m.app_audio_dub()]);
	});
});

describe('the audio a download is in, as the dialog and the panel name it', () => {
	// The label as the download dialog and the downloads panel draw it.
	// The dialog downloads in `downloadedAudio`: This episode in the
	// player's `thisAudio`, else the audio of its args. It names that
	// audio only where it is not the audio of the args (`inOtherAudio`).
	// The panel names the row's mode, which `startedDownload` sets to the
	// audio downloaded, under the same condition.
	//
	// There is no case of an unknown audio, giving no label: none reaches
	// it. The args' audio is the page's, set through `withPageChoice`,
	// whose `mode` is `'sub' | 'dub'`. The player's `thisAudio` is
	// `thisEpisodeAudio`: `'sub'` for an episode playing subtitled for
	// want of a dub and the page's audio otherwise, and the show page
	// passes none. A page that does not know the show's audio yet reads
	// it as Sub before either is set (the player's `showAudio ?? 'sub'`,
	// the show page's `playMode`), so both are Sub then, and nothing is
	// drawn: the sub plays below are that case too. With no args at all
	// the dialog draws no label either.
	const LABEL = { sub: m.app_audio_sub(), dub: m.app_audio_dub() };
	const args = (mode: 'sub' | 'dub'): DownloadArgs => ({
		title: 'Show',
		episode: '3',
		mode,
		quality: 'best'
	});

	it.each([
		// [subbed, show's audio, This episode's audio]
		[false, 'sub', 'sub'],
		[false, 'dub', 'dub'],
		[true, 'sub', 'sub'],
		[true, 'dub', 'sub']
	] as const)('plays This episode, subbed %s, of a show in %s in %s', (subbed, audio, expected) => {
		expect(thisEpisodeAudio(subbed, audio)).toBe(expected);
	});

	it.each([
		// [mode, thisAudio, the args' audio (null: no args), downloaded, drawn]
		['this', 'sub', 'sub', 'sub', false],
		['this', 'sub', 'dub', 'sub', true],
		['this', 'sub', null, 'sub', false],
		['this', 'dub', 'sub', 'dub', true],
		['this', 'dub', 'dub', 'dub', false],
		['this', 'dub', null, 'dub', false],
		['this', null, 'sub', 'sub', false],
		['this', null, 'dub', 'dub', false],
		['this', null, null, 'sub', false],
		['range', 'sub', 'sub', 'sub', false],
		['range', 'sub', 'dub', 'dub', false],
		['range', 'sub', null, 'sub', false],
		['range', 'dub', 'sub', 'sub', false],
		['range', 'dub', 'dub', 'dub', false],
		['range', 'dub', null, 'sub', false],
		['range', null, 'sub', 'sub', false],
		['range', null, 'dub', 'dub', false],
		['range', null, null, 'sub', false],
		['all', 'sub', 'sub', 'sub', false],
		['all', 'sub', 'dub', 'dub', false],
		['all', 'sub', null, 'sub', false],
		['all', 'dub', 'sub', 'sub', false],
		['all', 'dub', 'dub', 'dub', false],
		['all', 'dub', null, 'sub', false],
		['all', null, 'sub', 'sub', false],
		['all', null, 'dub', 'dub', false],
		['all', null, null, 'sub', false]
	] as const)(
		'downloads %s, This episode in %s, the args in %s: in %s, drawn %s',
		(mode, thisAudio, argsAudio, downloaded, drawn) => {
			const given = argsAudio === null ? null : args(argsAudio);
			const audio = downloadedAudio(mode, thisAudio, given);
			expect(audio).toBe(downloaded);
			expect(audioLabel(audio)).toBe(LABEL[downloaded]);
			expect(inOtherAudio(audio, given)).toBe(drawn);
		}
	);

	// The player hands the dialog args in the show's audio and This
	// episode in the audio it plays in, and the panel draws the row the
	// dialog starts.
	it.each([
		// [play, subbed, show's audio, mode, downloaded, drawn]
		['a dub play', false, 'dub', 'this', 'dub', false],
		['a dub play', false, 'dub', 'range', 'dub', false],
		['a dub play', false, 'dub', 'all', 'dub', false],
		['a sub play', false, 'sub', 'this', 'sub', false],
		['a sub play', false, 'sub', 'range', 'sub', false],
		['a sub play', false, 'sub', 'all', 'sub', false],
		['a play subtitled for want of a dub', true, 'dub', 'this', 'sub', true],
		['a play subtitled for want of a dub', true, 'dub', 'range', 'dub', false],
		['a play subtitled for want of a dub', true, 'dub', 'all', 'dub', false],
		['a subtitled play of a sub show', true, 'sub', 'this', 'sub', false],
		['a subtitled play of a sub show', true, 'sub', 'range', 'sub', false],
		['a subtitled play of a sub show', true, 'sub', 'all', 'sub', false]
	] as const)(
		'names %s (subbed %s, the show in %s) downloading %s: in %s, drawn %s',
		(_, subbed, show, mode, downloaded, drawn) => {
			const given = args(show);
			const thisAudio = thisEpisodeAudio(subbed, show);
			const audio = downloadedAudio(mode, thisAudio, given);
			expect([audioLabel(audio), inOtherAudio(audio, given)]).toEqual([LABEL[downloaded], drawn]);
			const started = startedDownload(given, {
				episode: '3',
				dir: '/dl',
				audio,
				thisAudio,
				single: false
			});
			expect([audioLabel(started.mode), started.otherAudio]).toEqual([LABEL[downloaded], drawn]);
		}
	);
});
