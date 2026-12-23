import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	buildPlayQuery,
	choiceAskedOf,
	dubCheckOf,
	landedOn,
	onPlayer,
	servedCopyOf,
	startedAudioOf,
	subbedOf,
	unverifiedOf
} from './play-url';
import { coversOf, splitOf } from './play-url-covers';
import type { CreateSessionResponse } from '$lib/api';

const baseSession = (over: Partial<CreateSessionResponse> = {}): CreateSessionResponse => ({
	session_id: 's-123',
	media_url: 'http://localhost:9999/s/s-123/master.m3u8',
	media_kind: 'hls',
	cache_hit: false,
	subtitles: [],
	...over
});

describe('buildPlayQuery', () => {
	it('includes session, episode, and kind', () => {
		const q = buildPlayQuery(baseSession({ session_id: 'abc', media_kind: 'mp4' }), 7);
		expect(q).toContain('session=abc');
		expect(q).toContain('episode=7');
		expect(q).toContain('kind=mp4');
	});

	it('url-encodes the session id (it can contain reserved chars)', () => {
		const q = buildPlayQuery(baseSession({ session_id: 'a/b c' }), 1);
		expect(q).toContain('session=a%2Fb%20c');
	});

	it('appends cache_hit=1 only when cache_hit is true', () => {
		expect(buildPlayQuery(baseSession({ cache_hit: true }), 1)).toContain('cache_hit=1');
		expect(buildPlayQuery(baseSession({ cache_hit: false }), 1)).not.toContain('cache_hit');
		// Older backend builds may omit the field entirely; treat absence
		// the same as false.
		const noField = baseSession();
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		delete (noField as any).cache_hit;
		expect(buildPlayQuery(noField, 1)).not.toContain('cache_hit');
	});

	it('combines all flags when cache_hit applies', () => {
		const q = buildPlayQuery(
			baseSession({
				session_id: 'sx',
				media_kind: 'hls',
				cache_hit: true
			}),
			12
		);
		// Order isn't part of the contract; URLSearchParams round-trip
		// proves every key landed regardless of join order.
		const params = new URLSearchParams(q.replace(/^\?/, ''));
		expect(params.get('session')).toBe('sx');
		expect(params.get('episode')).toBe('12');
		expect(params.get('kind')).toBe('hls');
		expect(params.get('cache_hit')).toBe('1');
	});

	it('starts with `?` so callers can append directly to the route base', () => {
		const q = buildPlayQuery(baseSession(), 1);
		expect(q.startsWith('?')).toBe(true);
	});

	it('carries no quality or mode: nothing reads them back', () => {
		// The play page read them to stamp the session a returning page
		// could take back; the page now loads every visit fresh, so the
		// URL names the session and nothing about how it was resolved.
		// @ts-expect-error the builder takes no quality or mode
		const q = buildPlayQuery(baseSession({ session_id: 's' }), 3, 'worst', 'dub');
		const p = new URLSearchParams(q.replace(/^\?/, ''));
		expect(p.get('q')).toBeNull();
		expect(p.get('md')).toBeNull();
	});

	it('omits q/md when not provided', () => {
		const q = buildPlayQuery(baseSession(), 1);
		expect(q).not.toContain('q=');
		expect(q).not.toContain('md=');
	});
});

describe('the copy served', () => {
	const params = (q: string) => new URLSearchParams(q.replace(/^\?/, ''));

	it('carries the copy the session says served, and none for the numbered copy', () => {
		const q = buildPlayQuery(baseSession({ version: 'uncensored' }), 1);
		expect(params(q).get('copy')).toBe('uncensored');
		expect(servedCopyOf(params(q))).toBe('uncensored');
		const plain = buildPlayQuery(baseSession(), 1);
		expect(plain).not.toContain('copy');
		expect(servedCopyOf(params(plain))).toBeNull();
		expect(servedCopyOf(params('copy='))).toBeNull();
	});

	it('carries the copy chosen when the play was asked, none as empty, and nothing when not given', () => {
		const chosen = buildPlayQuery(baseSession({ version: 'uncensored' }), 1, 'uncensored');
		expect(params(chosen).get('chose')).toBe('uncensored');
		expect(choiceAskedOf(params(chosen))).toBe('uncensored');
		const none = buildPlayQuery(baseSession(), 1, null);
		expect(params(none).get('chose')).toBe('');
		expect(choiceAskedOf(params(none))).toBeNull();
		const unsaid = buildPlayQuery(baseSession(), 1);
		expect(unsaid).not.toContain('chose');
		expect(choiceAskedOf(params(unsaid))).toBeUndefined();
	});
});

describe('the dub self-check', () => {
	it('carries a play the check may check to the player, and no other', () => {
		const checked = buildPlayQuery(baseSession({ dub_check: true }), 3);
		expect(dubCheckOf(new URLSearchParams(checked.slice(1)))).toBe(true);
		const plain = buildPlayQuery(baseSession(), 3);
		expect(plain).not.toContain('dubcheck');
		expect(dubCheckOf(new URLSearchParams(plain.slice(1)))).toBe(false);
		expect(dubCheckOf(new URLSearchParams('dubcheck=0'))).toBe(false);
	});
});

describe('the subtitles in place of the dub', () => {
	it("carries a play asked with subtitles in place of the show's audio to the player, and no other", () => {
		const subbed = buildPlayQuery(baseSession(), 3, undefined, { subbed: true });
		expect(subbed).toContain('audio=sub');
		expect(subbedOf(new URLSearchParams(subbed.slice(1)))).toBe(true);
		const plain = buildPlayQuery(baseSession(), 3);
		expect(plain).not.toContain('audio=');
		expect(subbedOf(new URLSearchParams(plain.slice(1)))).toBe(false);
		expect(subbedOf(new URLSearchParams('audio=dub'))).toBe(false);
	});

	it('is read back as written, whatever else the play carries', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.option(fc.string(), { nil: undefined }),
				(subbed, dubCheck, chosen) => {
					const q = buildPlayQuery(baseSession({ dub_check: dubCheck }), 4, chosen, { subbed });
					const params = new URLSearchParams(q.slice(1));
					expect(subbedOf(params)).toBe(subbed);
					expect(dubCheckOf(params)).toBe(dubCheck);
				}
			)
		);
	});
});

describe('an episode the session could not verify', () => {
	const paramsOf = (q: string) => new URLSearchParams(q.replace(/^\?/, ''));

	it('is carried to the player, and no other', () => {
		const unverified = buildPlayQuery(baseSession({ episode_unverified: true }), 13);
		expect(unverified).toContain('unverified=1');
		expect(unverifiedOf(paramsOf(unverified))).toBe(true);
		for (const session of [baseSession(), baseSession({ episode_unverified: false })]) {
			const q = buildPlayQuery(session, 13);
			expect(q).not.toContain('unverified');
			expect(unverifiedOf(paramsOf(q))).toBe(false);
		}
		expect(unverifiedOf(new URLSearchParams('unverified=0'))).toBe(false);
	});

	it('is read back as written, whatever else the play carries (property)', () => {
		fc.assert(
			fc.property(
				fc.option(fc.boolean(), { nil: undefined }),
				fc.boolean(),
				fc.boolean(),
				(unverified, dubCheck, subbed) => {
					const params = paramsOf(
						buildPlayQuery(
							baseSession({ episode_unverified: unverified, dub_check: dubCheck }),
							13,
							undefined,
							{ subbed }
						)
					);
					expect(unverifiedOf(params)).toBe(unverified === true);
					expect(dubCheckOf(params)).toBe(dubCheck);
					expect(subbedOf(params)).toBe(subbed);
				}
			)
		);
	});
});

describe('covers', () => {
	const params = (q: string) => new URLSearchParams(q.replace(/^\?/, ''));

	it('carries how far the played file goes when it holds more than the episode', () => {
		const q = buildPlayQuery(baseSession({ covers_to: 2 }), 1);
		expect(params(q).get('covers')).toBe('2');
		expect(coversOf(params(q), 1)).toBe(2);
	});

	it('carries that the played file holds the episode alone when its play said so', () => {
		const q = buildPlayQuery(baseSession({ covers_to: 1 }), 1);
		expect(params(q).get('covers')).toBe('1');
		expect(coversOf(params(q), 1)).toBe(1);
	});

	it('carries nothing when the play said nothing, as the switched-off answer does', () => {
		for (const session of [baseSession(), baseSession({ covers_to: 0 })]) {
			const q = buildPlayQuery(session, 1);
			expect(q).not.toContain('covers');
			expect(coversOf(params(q), 1)).toBeNull();
		}
	});

	it('reads nothing that is not the episode or a later whole one', () => {
		for (const raw of ['', 'x', '1.5', '-3', '0']) {
			expect(coversOf(params(`covers=${raw}`), 2)).toBeNull();
		}
		expect(coversOf(params('covers=1'), 2)).toBeNull();
		expect(coversOf(params('covers=3'), 1.5)).toBeNull();
	});
});

describe('split', () => {
	const params = (q: string) => new URLSearchParams(q.replace(/^\?/, ''));

	it('carries where the later episode begins in a file that holds it', () => {
		const q = buildPlayQuery(baseSession({ covers_to: 2, covers_split: 1500 }), 1);
		expect(params(q).get('split')).toBe('1500');
		expect(splitOf(params(q), 1)).toBe(1500);
	});

	it('carries nothing for a file of the episode alone, or a play that says nothing', () => {
		for (const session of [
			baseSession({ covers_to: 1, covers_split: 1500 }),
			baseSession({ covers_to: 2 }),
			baseSession()
		]) {
			const q = buildPlayQuery(session, 1);
			expect(q).not.toContain('split');
			expect(splitOf(params(q), 1)).toBeNull();
		}
	});

	it('reads nothing that is not a point in a file that holds more', () => {
		for (const raw of ['', 'x', '-3', '1.5e9x']) {
			expect(splitOf(params(`covers=2&split=${raw}`), 1)).toBeNull();
		}
		expect(splitOf(params('split=1500'), 1)).toBeNull();
		expect(splitOf(params('covers=1&split=1500'), 1)).toBeNull();
		expect(splitOf(params('covers=2&split=1500.5'), 1)).toBe(1500.5);
	});
});

describe('landedOn', () => {
	const at = (href: string) => new URL(href, 'http://127.0.0.1:31337');

	it('is the player of the show, on the session', () => {
		expect(landedOn(at('/play/42?session=s-1&episode=3&kind=hls'), '/play/42', 's-1')).toBe(true);
	});

	it('is not the player of another session of the show', () => {
		expect(landedOn(at('/play/42?session=s-2&episode=3'), '/play/42', 's-1')).toBe(false);
	});

	it("is not another show's player on the same session", () => {
		expect(landedOn(at('/play/7?session=s-1'), '/play/42', 's-1')).toBe(false);
	});

	it('is not a page that is no player', () => {
		expect(landedOn(at('/anime/42?session=s-1'), '/play/42', 's-1')).toBe(false);
		expect(landedOn(at('/'), '/play/42', 's-1')).toBe(false);
	});

	it('is where a navigation to the player built from the session lands, and nowhere else', () => {
		const id = fc.stringMatching(/^[0-9]{1,6}$/);
		const sessionId = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);
		fc.assert(
			fc.property(
				id,
				id,
				sessionId,
				sessionId,
				fc.integer({ min: 1, max: 2000 }),
				(a, b, s, t, ep) => {
					const href = `/play/${a}` + buildPlayQuery(baseSession({ session_id: s }), ep);
					expect(landedOn(at(href), `/play/${b}`, t)).toBe(a === b && s === t);
				}
			)
		);
	});
});

describe('onPlayer', () => {
	const at = (href: string) => new URL(href, 'http://127.0.0.1:31337');

	it('is the player of the show, on the session, with no error page', () => {
		expect(onPlayer({ url: at('/play/42?session=s-1'), error: null }, '/play/42', 's-1')).toBe(
			true
		);
	});

	it("is not SvelteKit's error page at the player's URL", () => {
		expect(
			onPlayer(
				{ url: at('/play/42?session=s-1'), error: { message: 'Internal Error' } },
				'/play/42',
				's-1'
			)
		).toBe(false);
	});

	it('is not another page, error or not', () => {
		expect(onPlayer({ url: at('/elsewhere'), error: null }, '/play/42', 's-1')).toBe(false);
	});

	it('is landedOn, while no error page shows', () => {
		const href = fc.constantFrom(
			'/play/42?session=s-1',
			'/play/42?session=s-2',
			'/play/7?session=s-1',
			'/'
		);
		const error = fc.option(fc.constant({ message: 'Internal Error' }), { nil: null });
		fc.assert(
			fc.property(href, error, (h, e) => {
				const url = at(h);
				expect(onPlayer({ url, error: e }, '/play/42', 's-1')).toBe(
					e === null && landedOn(url, '/play/42', 's-1')
				);
			})
		);
	});
});

describe('the show audio a play was started in', () => {
	const paramsOf = (q: string) => new URLSearchParams(q.replace(/^\?/, ''));

	it('is read back as written, beside the subtitles taken for an episode with no dub (property)', () => {
		fc.assert(
			fc.property(
				fc.constantFrom('sub' as const, 'dub' as const),
				fc.boolean(),
				(audio, subbed) => {
					const params = paramsOf(
						buildPlayQuery(baseSession(), 3, undefined, { subbed, showAudio: audio })
					);
					expect(startedAudioOf(params)).toBe(audio);
					expect(subbedOf(params)).toBe(subbed);
				}
			)
		);
	});

	it('is not said when what started the play did not know it', () => {
		const q = buildPlayQuery(baseSession(), 3, undefined, { subbed: true });
		expect(q).not.toContain('show_audio');
		expect(startedAudioOf(paramsOf(q))).toBeUndefined();
	});

	it('reads nothing but Sub or Dub as an audio (property)', () => {
		fc.assert(
			fc.property(
				fc.string().filter((v) => v !== 'sub' && v !== 'dub'),
				(v) => {
					expect(startedAudioOf(new URLSearchParams({ show_audio: v }))).toBeUndefined();
				}
			)
		);
	});
});
