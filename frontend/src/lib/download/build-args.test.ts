import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import type { DownloadArgs } from '$lib/api';
import { buildDownloadArgs, startedDownload, withPageChoice, type StartChoice } from './build-args';

// The detail page was conflating Kitsu's
// announced total with the provider's currently-released count when
// composing DownloadArgs. The backend picker now compares `expected`
// against the provider's planned `episodeCount` (b629127), so passing
// the released-so-far number here drops the real candidate by
// planned-count divergence. Extracted to a pure helper so both the
// detail page and the play page share one (correct) path.
function refWithCount(episode_count: number | null): KitsuAnimeRef {
	return {
		id: 'k1',
		canonical_title: 'Some Show',
		titles: { en_jp: 'Some Show JP' },
		abbreviated_titles: [],
		slug: null,
		synopsis: null,
		start_date: '2026-01-15',
		end_date: null,
		episode_count,
		average_rating: null,
		subtype: null,
		status: null,
		age_rating: null,
		popularity_rank: null,
		poster_image: null,
		cover_image: null
	};
}

describe('buildDownloadArgs', () => {
	it("uses Kitsu's announced episode_count, not the provider's released count", () => {
		const args = buildDownloadArgs({
			detail: refWithCount(12),
			episode: 1,
			mode: 'sub',
			quality: 'best',
			kitsuId: 'k1'
		});
		expect(args.episode_count).toBe(12);
	});

	it('omits episode_count when Kitsu has not indexed one', () => {
		const args = buildDownloadArgs({
			detail: refWithCount(null),
			episode: 1,
			mode: 'sub',
			quality: 'best',
			kitsuId: 'k1'
		});
		expect(args.episode_count).toBeUndefined();
	});

	it('downloads the version the show would play, or names none', () => {
		const base = {
			detail: refWithCount(12),
			episode: 1,
			mode: 'sub',
			quality: 'best',
			kitsuId: 'k1'
		} as const;
		expect(buildDownloadArgs({ ...base, version: 'standard' }).version).toBe('standard');
		expect(buildDownloadArgs(base).version).toBeUndefined();
	});

	it("threads the detail's subtype for the picker's format disproof", () => {
		const args = buildDownloadArgs({
			detail: { ...refWithCount(1), subtype: 'movie' },
			episode: 1,
			mode: 'sub',
			quality: 'best',
			kitsuId: 'k1'
		});
		expect(args.subtype).toBe('movie');
	});

	it('threads canonical title, year, alt titles, and kitsu_id', () => {
		const args = buildDownloadArgs({
			detail: refWithCount(12),
			episode: 5,
			mode: 'dub',
			quality: '1080',
			kitsuId: 'k1'
		});
		expect(args.title).toBe('Some Show');
		expect(args.episode).toBe('5');
		expect(args.mode).toBe('dub');
		expect(args.quality).toBe('1080');
		expect(args.year).toBe(2026);
		expect(args.alt_titles).toEqual(['Some Show JP']);
		expect(args.kitsu_id).toBe('k1');
	});
});

describe('withPageChoice', () => {
	const built = () =>
		buildDownloadArgs({
			detail: refWithCount(12),
			episode: 1,
			mode: 'sub',
			quality: 'best',
			kitsuId: 'k1'
		});

	it('keeps the same args when the page reads what they hold', () => {
		const args = built();
		expect(withPageChoice(args, 'sub', 'best', undefined)).toBe(args);
	});

	it("takes the page's audio and quality, and keeps the rest", () => {
		fc.assert(
			fc.property(
				fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				fc.constantFrom('best', '1080', '720', '480'),
				(mode, quality) => {
					const args = built();
					const next = withPageChoice(args, mode, quality, undefined);
					expect(next).toEqual({ ...args, mode, quality });
					expect(next === args).toBe(mode === 'sub' && quality === 'best');
					// The args handed in are never changed.
					expect(args.mode).toBe('sub');
					expect(args.quality).toBe('best');
				}
			)
		);
	});

	it("takes the captions choice for the page's audio, and is the same args only when nothing moved", () => {
		fc.assert(
			fc.property(
				fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				fc.constantFrom(undefined, 'off', 'es-419'),
				fc.constantFrom(undefined, 'off', 'es-419'),
				(mode, built_caption, caption) => {
					const args = { ...built(), caption: built_caption };
					const next = withPageChoice(args, mode, 'best', caption);
					expect(next.caption).toBe(caption);
					expect(next.mode).toBe(mode);
					expect(next === args).toBe(mode === 'sub' && built_caption === caption);
					expect(args.caption).toBe(built_caption);
				}
			)
		);
	});
});

describe('startedDownload', () => {
	const ARGS: DownloadArgs = {
		title: 'Gintama',
		episode: '3',
		mode: 'dub',
		quality: 'best',
		kitsu_id: '7',
		caption: 'en'
	};
	const choice = (over: Partial<StartChoice> = {}): StartChoice => ({
		episode: '3-5',
		dir: '/tmp/dl',
		audio: 'dub',
		thisAudio: null,
		captionIn: (audio) => `${audio}-remembered`,
		single: false,
		...over
	});

	it('starts the episodes and folder picked in the audio of the args, with their captions', () => {
		expect(startedDownload(ARGS, choice())).toEqual({
			...ARGS,
			episode: '3-5',
			download_dir: '/tmp/dl',
			destDir: '/tmp/dl',
			otherAudio: false,
			single: false
		});
	});

	it("names This episode's other audio, with the captions remembered for it", () => {
		const started = startedDownload(ARGS, choice({ episode: '3', audio: 'sub', thisAudio: 'sub' }));
		expect(started).toMatchObject({ mode: 'sub', otherAudio: true, caption: 'sub-remembered' });
	});

	it('keeps the captions of the args when no remembered choice can be read', () => {
		expect(
			startedDownload(ARGS, choice({ audio: 'sub', thisAudio: 'sub', captionIn: undefined }))
				.caption
		).toBe('en');
		expect(startedDownload(ARGS, choice({ audio: 'sub', thisAudio: null })).caption).toBe('en');
	});

	it('carries a show of one video on', () => {
		expect(startedDownload(ARGS, choice({ single: true })).single).toBe(true);
	});

	it('is in the other audio exactly when it differs from the args, and keeps every other field (property)', () => {
		fc.assert(
			fc.property(
				fc.constantFrom('sub', 'dub'),
				fc.constantFrom('sub', 'dub'),
				fc.option(fc.constantFrom<'sub' | 'dub'>('sub', 'dub'), { nil: null }),
				fc.string(),
				fc.boolean(),
				(argsMode, audio, thisAudio, dir, single) => {
					const args = { ...ARGS, mode: argsMode };
					const started = startedDownload(args, choice({ audio, thisAudio, dir, single }));
					const other = audio !== argsMode;
					expect(started.otherAudio).toBe(other);
					expect(started.mode).toBe(audio);
					expect(started.caption).toBe(other && thisAudio ? `${thisAudio}-remembered` : 'en');
					expect([started.download_dir, started.destDir]).toEqual([dir, dir]);
					expect(started.title).toBe(ARGS.title);
					expect(started.kitsu_id).toBe(ARGS.kitsu_id);
				}
			)
		);
	});
});
