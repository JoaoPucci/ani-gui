import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildPlayQuery, landedOn, onPlayer, startedAudioOf } from './play-url';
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

	it('is read back as written (property)', () => {
		fc.assert(
			fc.property(fc.constantFrom('sub' as const, 'dub' as const), (audio) => {
				const params = paramsOf(buildPlayQuery(baseSession(), 3, { showAudio: audio }));
				expect(startedAudioOf(params)).toBe(audio);
			})
		);
	});

	it('is not said when what started the play did not know it', () => {
		const q = buildPlayQuery(baseSession(), 3);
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
