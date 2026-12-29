/**
 * With the video sources switched on, a dub play starts on the dubbed
 * audio and a sub play on the Japanese, whichever rendition the stream
 * marks the default, through the real hls.js in the packaged app: the
 * switch-on half of audio-start.spec.ts, whose plays are the released
 * path's replays.
 *
 * megaplay's stand-in serves the episode in the audio asked with the
 * dual-audio master audio-start.spec.ts plays: Japanese `DEFAULT=YES`,
 * English beside it, as megaplay.buzz was recorded serving a dub. The
 * session is built by the sources' plan rather than the released
 * resolver, and the master the player reads is the stream proxy's. hls.js
 * fetches the playlist of the audio rendition it plays, and only that
 * one, so the media host's log says which it started on.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from '../policy-guard';
import { existsSync } from 'node:fs';
import { packagedBinary, stopApp } from '../launch';
import {
	SHOW,
	episodePagesAsked,
	launchOnSources,
	pictureUp,
	playFromContinueOnSources,
	routeSourcesPlay
} from '../sources-play';
import { videoSites } from '../video-sites';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Plays episode 6 in `mode` from megaplay's dual-audio stream and
 *  returns the audio playlists the player asked for once its picture
 *  is up. */
async function audioPlaylistsAskedIn(mode: 'sub' | 'dub'): Promise<string[]> {
	const sites = await videoSites({
		megaplay: [{ mal: SHOW.mal, episode: 6, mode, stream: 'dual-audio' }]
	});
	const { app, page, profile } = await launchOnSources(sites);
	try {
		const play = await routeSourcesPlay(page, profile, { settings: { mode } });
		await playFromContinueOnSources(page, play);
		await pictureUp(page);
		const audio = () =>
			sites
				.askedOf('media')
				.map((a) => a.url.split('/').pop() ?? '')
				.filter((name) => name.startsWith('audio-'));
		// The episode was asked of megaplay in the audio played.
		expect(episodePagesAsked(sites, 'megaplay')).toContain(`${SHOW.mal}/6/${mode}`);
		await expect.poll(() => audio().length, { timeout: 10_000 }).toBeGreaterThan(0);
		return [...new Set(audio())];
	} finally {
		await stopApp(app);
		sites.close();
	}
}

test('with the switch on, a dub play starts on the English audio a Japanese-default master also carries', async () => {
	test.setTimeout(120_000);
	expect(await audioPlaylistsAskedIn('dub')).toEqual(['audio-en.m3u8']);
});

test('with the switch on, a sub play starts on the Japanese audio', async () => {
	test.setTimeout(120_000);
	expect(await audioPlaylistsAskedIn('sub')).toEqual(['audio-ja.m3u8']);
});
