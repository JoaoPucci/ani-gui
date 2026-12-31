import { describe, expect, it } from 'vitest';
import { writeRange, type RangeField } from './written-field';

/** A field that records, in `log`, when it was selected. */
function field(name: string, log: string[]): RangeField {
	return { select: () => log.push(`select ${name}`) };
}

/** Writes through `writeRange` with every step recorded in order. */
function run(focusedOn: 'from' | 'to' | 'elsewhere' | 'nothing') {
	const log: string[] = [];
	const from = field('from', log);
	const to = field('to', log);
	const elsewhere = {};
	const focused = { from, to, elsewhere, nothing: null }[focusedOn];
	writeRange(() => log.push('write'), {
		flush: () => log.push('flush'),
		fields: [from, to],
		focused: () => focused
	});
	return log;
}

describe('writeRange', () => {
	it('selects From when the viewer is in it, once the range is its value', () => {
		expect(run('from')).toEqual(['write', 'flush', 'select from']);
	});

	it('selects To when the viewer is in it, and leaves From alone', () => {
		expect(run('to')).toEqual(['write', 'flush', 'select to']);
	});

	it('selects nothing when focus is on something else', () => {
		expect(run('elsewhere')).toEqual(['write', 'flush']);
	});

	it('selects nothing when focus is on nothing', () => {
		expect(run('nothing')).toEqual(['write', 'flush']);
	});

	it('writes and selects nothing for fields not drawn', () => {
		const log: string[] = [];
		writeRange(() => log.push('write'), {
			flush: () => log.push('flush'),
			fields: [null, undefined],
			focused: () => null
		});
		expect(log).toEqual(['write', 'flush']);
	});

	it('selects nothing when the write throws, and lets the throw through', () => {
		const log: string[] = [];
		const from = field('from', log);
		expect(() =>
			writeRange(
				() => {
					throw new Error('no write');
				},
				{ flush: () => log.push('flush'), fields: [from], focused: () => from }
			)
		).toThrow('no write');
		expect(log).toEqual([]);
	});
});
