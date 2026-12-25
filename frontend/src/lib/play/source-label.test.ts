// The player's source label in a debug build: what it says of the
// backend's answer, and that it names only the session on screen, never
// one the page has moved on from or while another is on its way.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { PlaySource } from '$lib/api';
import { SourceLabel, isPlaySource, sourceLabel } from './source-label.svelte';

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const listed: PlaySource = {
	origin: { site: 'site-a', server: 'HD-1', host: 'host-b.example' },
	audio: 'sub'
};
const byNumber: PlaySource = { origin: { site: 'site-c' }, audio: 'dub' };

describe('sourceLabel', () => {
	it('names the site, the server, the host of another site and the audio', () => {
		expect(sourceLabel(listed, false)).toBe('source: site-a HD-1 · via host-b.example · sub');
		expect(sourceLabel(byNumber, false)).toBe('source: site-c · dub');
		expect(
			sourceLabel({ origin: { site: 'site-b', host: 'host-d.example' }, audio: 'sub' }, false)
		).toBe('source: site-b · via host-d.example · sub');
	});

	it('says when the episode plays subtitled for want of a dub', () => {
		expect(sourceLabel(listed, true)).toBe(
			'source: site-a HD-1 · via host-b.example · sub (no dub)'
		);
		// A dub that plays is the dub, whatever the address says.
		expect(sourceLabel(byNumber, true)).toBe('source: site-c · dub');
	});

	it('says so when the play could not tell where its stream came from', () => {
		expect(sourceLabel({ origin: null, audio: 'sub' }, false)).toBe('source: not recorded · sub');
		expect(sourceLabel({ origin: null, audio: null }, false)).toBe('source: not recorded');
	});

	it('names every part it is given once, in order, and nothing it is not', () => {
		const part = fc.stringMatching(/^[a-z0-9.-]{1,12}$/);
		fc.assert(
			fc.property(
				part,
				fc.option(part, { nil: undefined }),
				fc.option(part, { nil: undefined }),
				fc.constantFrom<PlaySource['audio']>('sub', 'dub', null),
				fc.boolean(),
				(site, server, host, audio, subbed) => {
					const text = sourceLabel({ origin: { site, server, host }, audio }, subbed);
					const expected = [
						[site, server].filter(Boolean).join(' '),
						host ? `via ${host}` : null,
						audio === 'sub' && subbed ? 'sub (no dub)' : audio
					]
						.filter(Boolean)
						.join(' · ');
					expect(text).toBe(`source: ${expected}`);
				}
			)
		);
	});
});

describe('isPlaySource', () => {
	it('takes the answer the route sends and nothing else', () => {
		expect(isPlaySource(listed)).toBe(true);
		expect(isPlaySource(byNumber)).toBe(true);
		expect(isPlaySource({ origin: null, audio: null })).toBe(true);
		expect(isPlaySource(null)).toBe(false);
		expect(isPlaySource({ audio: 'sub' })).toBe(false);
		expect(isPlaySource({ origin: { server: 'HD-1' }, audio: 'sub' })).toBe(false);
		expect(isPlaySource({ origin: { site: 'site-c' }, audio: 'both' })).toBe(false);
	});
});

describe('SourceLabel', () => {
	const now = { busy: false, subbed: false };

	it('says nothing while its session is read, then names it', async () => {
		const answer = deferred<PlaySource>();
		const label = new SourceLabel(() => answer.promise);
		label.follow('s1');
		expect(label.textFor('s1', now)).toBeNull();
		answer.resolve(listed);
		await vi.waitFor(() =>
			expect(label.textFor('s1', now)).toBe('source: site-a HD-1 · via host-b.example · sub')
		);
		expect(label.textFor('s1', { busy: false, subbed: true })).toBe(
			'source: site-a HD-1 · via host-b.example · sub (no dub)'
		);
	});

	it('says nothing while another play is on its way', async () => {
		const label = new SourceLabel(async () => listed);
		label.follow('s1');
		await vi.waitFor(() => expect(label.textFor('s1', now)).not.toBeNull());
		expect(label.textFor('s1', { busy: true, subbed: false })).toBeNull();
	});

	it('asks once per session, and says nothing of a session it does not follow', async () => {
		const read = vi.fn(async () => listed);
		const label = new SourceLabel(read);
		label.follow('s1');
		label.follow('s1');
		await vi.waitFor(() => expect(label.textFor('s1', now)).not.toBeNull());
		expect(read).toHaveBeenCalledTimes(1);
		expect(read).toHaveBeenCalledWith('s1');
		expect(label.textFor('s2', now)).toBeNull();
	});

	it("drops a late answer for a session the page has moved on from, and the last one's text", async () => {
		const first = deferred<PlaySource>();
		const second = deferred<PlaySource>();
		const read = vi.fn((session: string) => (session === 's1' ? first.promise : second.promise));
		const label = new SourceLabel(read);
		label.follow('s1');
		label.follow('s2');
		first.resolve(listed);
		await first.promise;
		await Promise.resolve();
		expect(label.textFor('s1', now)).toBeNull();
		expect(label.textFor('s2', now)).toBeNull();
		second.resolve(byNumber);
		await vi.waitFor(() => expect(label.textFor('s2', now)).toBe('source: site-c · dub'));
		// Back on the first: read again, nothing until it answers.
		const again = deferred<PlaySource>();
		read.mockImplementation(() => again.promise);
		label.follow('s1');
		expect(label.textFor('s1', now)).toBeNull();
		expect(label.textFor('s2', now)).toBeNull();
	});

	it('says nothing when the read fails or answers something else: a release, or a session gone', async () => {
		const failing = new SourceLabel(async () => Promise.reject(new Error('404')));
		failing.follow('s1');
		const odd = new SourceLabel(async () => ({ nope: true }) as unknown as PlaySource);
		odd.follow('s1');
		await new Promise((r) => setTimeout(r, 0));
		expect(failing.textFor('s1', now)).toBeNull();
		expect(odd.textFor('s1', now)).toBeNull();
	});

	it('says nothing once the page leaves its session for none', async () => {
		const read = vi.fn(async () => listed);
		const label = new SourceLabel(read);
		label.follow('s1');
		await vi.waitFor(() => expect(label.textFor('s1', now)).not.toBeNull());
		label.follow('');
		expect(label.textFor('s1', now)).toBeNull();
		expect(label.textFor('', now)).toBeNull();
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('asks nothing for a page with no session', () => {
		const read = vi.fn(async () => listed);
		const label = new SourceLabel(read);
		label.follow('');
		expect(read).not.toHaveBeenCalled();
		expect(label.textFor('', now)).toBeNull();
	});
});
