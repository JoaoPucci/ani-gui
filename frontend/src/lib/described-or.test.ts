import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { describedOr } from './described-or';
import { m } from '$lib/paraglide/messages';

afterEach(() => vi.restoreAllMocks());

describe('describedOr', () => {
	it("answers with describe's words, and logs nothing, when it does not throw", () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const error = new Error('the failure');
		const describe = vi.fn(() => 'the words');
		expect(describedOr('wording', describe, error)).toBe('the words');
		expect(describe).toHaveBeenCalledWith(error);
		expect(logged).not.toHaveBeenCalled();
	});

	it('answers with the generic sentence when describe throws, logged once', () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('describe threw');
		const words = describedOr(
			'wording',
			() => {
				throw thrown;
			},
			new Error('the failure')
		);
		expect(words).toBe(m.errors_reason_generic());
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
		expect(String(logged.mock.calls[0][0])).toContain('wording');
	});

	it("answers with the caller's plain words when it gives them", () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const words = describedOr(
			'wording',
			() => {
				throw new Error('describe threw');
			},
			null,
			() => 'plain'
		);
		expect(words).toBe('plain');
	});

	it('never throws on account of describe, and logs exactly when it threw (property)', () => {
		fc.assert(
			fc.property(fc.anything(), fc.boolean(), fc.string(), (error, throws, said) => {
				const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
				try {
					const words = describedOr(
						'wording',
						() => {
							if (throws) throw new Error('describe threw');
							return said;
						},
						error,
						() => 'plain'
					);
					expect(words).toBe(throws ? 'plain' : said);
					expect(logged).toHaveBeenCalledTimes(throws ? 1 : 0);
				} finally {
					logged.mockRestore();
				}
			})
		);
	});
});
