import { describe, expect, it } from 'vitest';
import { selectFlushed, selectWritten, type WrittenField } from './written-field';

/** Fields that record, in `log`, when they were selected. */
function fields(log: string[]) {
	const field = (name: string): WrittenField => ({ select: () => log.push(`select ${name}`) });
	return { a: field('a'), b: field('b') };
}

describe('selectWritten', () => {
	it('selects the field focus is in, and no other', () => {
		const log: string[] = [];
		const { a, b } = fields(log);
		selectWritten({ fields: [a, b], focused: () => b });
		expect(log).toEqual(['select b']);
	});

	it('selects nothing when focus is elsewhere, or on nothing', () => {
		const log: string[] = [];
		const { a, b } = fields(log);
		selectWritten({ fields: [a, b], focused: () => ({}) });
		selectWritten({ fields: [a, b], focused: () => null });
		expect(log).toEqual([]);
	});

	it('selects nothing for fields not drawn', () => {
		expect(() => selectWritten({ fields: [null, undefined], focused: () => null })).not.toThrow();
	});
});

describe('selectFlushed', () => {
	it('selects once the write is drawn, not before', () => {
		const log: string[] = [];
		const { a } = fields(log);
		selectFlushed(() => log.push('flush'), { fields: [a], focused: () => a });
		expect(log).toEqual(['flush', 'select a']);
	});

	it('draws the write and selects nothing when focus is elsewhere', () => {
		const log: string[] = [];
		const { a } = fields(log);
		selectFlushed(() => log.push('flush'), { fields: [a], focused: () => null });
		expect(log).toEqual(['flush']);
	});
});
