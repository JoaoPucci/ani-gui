import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { coversUnsaved, keepWrite, type WriteField } from './write-fields';

const FIELDS: WriteField[] = ['status', 'progress'];
const status = fc.constantFrom('current', 'paused', 'completed', 'dropped');
const episode = fc.integer({ min: 0, max: 60 });
const sent = fc.record({ status, progress: episode }, { requiredKeys: [] });
const declared = fc.subarray(FIELDS, { minLength: 1 });

describe('coversUnsaved, by property', () => {
	it('covers a progress-only save exactly when the newer episode is not lower', () => {
		fc.assert(
			fc.property(episode, episode, (before, after) => {
				const covered = coversUnsaved(
					{ sent: { progress: before }, declared: ['progress'] },
					{ progress: after }
				);
				expect(covered).toBe(after >= before);
			})
		);
	});

	it('never covers what keepWrite would still have sent of the older save', () => {
		fc.assert(
			fc.property(sent, declared, sent, (older, fields, newer) => {
				if (!coversUnsaved({ sent: older, declared: fields }, newer)) return;
				const left = fields.filter((f) => newer[f] === undefined);
				expect(keepWrite(older, fields, left)).toBeNull();
			})
		);
	});

	it('never covers an episode with a lower one', () => {
		fc.assert(
			fc.property(sent, declared, sent, (older, fields, newer) => {
				if (!coversUnsaved({ sent: older, declared: fields }, newer)) return;
				if (typeof older.progress !== 'number') return;
				expect(typeof newer.progress).toBe('number');
				expect(newer.progress as number).toBeGreaterThanOrEqual(older.progress);
			})
		);
	});

	it('still covers when the newer save goes further: a later episode, or a status beside it', () => {
		fc.assert(
			fc.property(sent, declared, sent, status, fc.nat(10), (older, fields, newer, s, more) => {
				if (!coversUnsaved({ sent: older, declared: fields }, newer)) return;
				const further = {
					status: newer.status ?? s,
					progress: typeof newer.progress === 'number' ? newer.progress + more : newer.progress
				};
				expect(coversUnsaved({ sent: older, declared: fields }, further)).toBe(true);
			})
		);
	});
});
