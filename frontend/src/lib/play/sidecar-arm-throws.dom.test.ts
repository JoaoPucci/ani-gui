// @vitest-environment happy-dom
// The player arms a session's sidecar tracks with a listing nobody
// holds. A step that throws as the listing lands (waiting on the
// captions engine) is logged once, nothing rejects, and the cleanup
// still runs.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptionSync } from './caption-sync-tracks';
import { armSidecarTracks, type SidecarTrack } from './sidecar-tracks';

const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
	vi.restoreAllMocks();
});

const en: SidecarTrack = {
	lang: 'en',
	label: 'English',
	default: true,
	url: 'http://127.0.0.1:31337/s/session-1/sub/0.vtt'
};
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('armSidecarTracks whose wait throws', () => {
	it('logs once, nothing escapes, and the cleanup still runs', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			globalThis.fetch = vi.fn(async () => new Response(JSON.stringify([en]))) as typeof fetch;
			const thrown = new Error('the wait threw');
			const sync = {
				whenReady: () => {
					throw thrown;
				}
			} as unknown as CaptionSync;
			const v = document.createElement('video');
			const cleanup = armSidecarTracks(
				v,
				'http://127.0.0.1:31337',
				'session-1',
				'',
				undefined,
				sync
			);
			await settle();
			await settle();
			expect(() => cleanup()).not.toThrow();
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(escaped).toEqual([]);
		} finally {
			process.off('unhandledRejection', note);
		}
	});
});
