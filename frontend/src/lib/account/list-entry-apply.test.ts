// A read's outcome, applied to the show page nobody holds the promise
// of (the page starts the read with `void`): a step that throws while
// applying it settles the editor out of its loading look, logged once.

import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

// The step a case breaks: the wording of a rate limit's notice.
const broken = vi.hoisted(() => ({ wording: null as Error | null }));
vi.mock('$lib/play/describe-error', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/play/describe-error')>();
	return {
		...real,
		describeError: (...args: Parameters<typeof real.describeError>) => {
			if (broken.wording) throw broken.wording;
			return real.describeError(...args);
		}
	};
});

import { applyReadOutcome, type EntryReadSink, type ReadOutcome } from './list-entry-read';
import type { EntryView } from './types';

afterEach(() => {
	broken.wording = null;
	vi.restoreAllMocks();
});

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

function sink() {
	const did: string[] = [];
	const notices: (string | null)[] = [];
	const s: EntryReadSink = {
		answered: () => did.push('answered'),
		failed: (notice) => {
			did.push('failed');
			notices.push(notice);
		}
	};
	return { s, did, notices };
}

const rateLimited: ReadOutcome = {
	kind: 'failed',
	last: {
		rateLimited: true,
		retryAfterSecs: 30,
		envelope: { kind: 'rate_limited', key: 'error.account.rate_limited', retry_after_secs: 30 }
	}
};

describe('applyReadOutcome', () => {
	it('hands an answer to the editor', async () => {
		const { s, did } = sink();
		await applyReadOutcome({ kind: 'ok', entry: null as EntryView | null }, false, s);
		expect(did).toEqual(['answered']);
	});

	it('changes nothing for a superseded read, or a quiet one that failed', async () => {
		const { s, did } = sink();
		await applyReadOutcome({ kind: 'superseded' }, false, s);
		await applyReadOutcome(rateLimited, true, s);
		expect(did).toEqual([]);
	});

	it('lets the editor out of loading, with no notice, when wording the notice throws', async () => {
		const logged = quiet();
		const thrown = new Error('the notice cannot be worded');
		broken.wording = thrown;
		const { s, notices } = sink();
		await expect(applyReadOutcome(rateLimited, false, s)).resolves.toBeUndefined();
		expect(notices).toEqual([null]);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('lets the editor out of loading when handing it the answer throws', async () => {
		quiet();
		const did: string[] = [];
		const s: EntryReadSink = {
			answered: () => {
				throw new Error('the entry cannot be shown');
			},
			failed: () => did.push('failed')
		};
		await applyReadOutcome({ kind: 'ok', entry: null }, false, s);
		expect(did).toEqual(['failed']);
	});

	it('changes nothing more for a quiet read whose answer throws', async () => {
		quiet();
		const did: string[] = [];
		const s: EntryReadSink = {
			answered: () => {
				throw new Error('the entry cannot be shown');
			},
			failed: () => did.push('failed')
		};
		await applyReadOutcome({ kind: 'ok', entry: null }, true, s);
		expect(did).toEqual([]);
	});

	it('never rejects, and a loud read always leaves loading', async () => {
		await fc.assert(
			fc.asyncProperty(fc.boolean(), fc.boolean(), async (quietRead, wordingThrows) => {
				const logged = quiet();
				broken.wording = wordingThrows ? new Error('wording') : null;
				const { s, did } = sink();
				await applyReadOutcome(rateLimited, quietRead, s);
				expect(did).toEqual(quietRead ? [] : ['failed']);
				logged.mockRestore();
			})
		);
	});
});
