import { describe, expect, it } from 'vitest';
import { selectSettled, writeRange, type RangeField } from './written-field';

// Which field is selected, and when none is, is $lib/written-field's and
// tested there. What is tested here is how each of the dialog's writes
// reaches that selection.

/** A field that records, in `log`, when it was selected. */
function field(name: string, log: string[]): RangeField {
	return { select: () => log.push(`select ${name}`) };
}

describe('writeRange', () => {
	it('writes, draws, then selects in the field the viewer is in', () => {
		const log: string[] = [];
		const from = field('from', log);
		const to = field('to', log);
		writeRange(() => log.push('write'), {
			flush: () => log.push('flush'),
			fields: [from, to],
			focused: () => to
		});
		expect(log).toEqual(['write', 'flush', 'select to']);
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

describe('selectSettled', () => {
	it('selects the field the viewer is in once the write has reached it, not before', async () => {
		const log: string[] = [];
		const other = field('other', log);
		const folder = field('folder', log);
		let settle: () => void = () => {};
		const settled = () =>
			new Promise<void>((r) => {
				settle = () => {
					log.push('settled');
					r();
				};
			});
		const done = selectSettled(settled, { fields: [other, folder], focused: () => folder });
		await Promise.resolve();
		expect(log).toEqual([]);
		settle();
		await done;
		expect(log).toEqual(['settled', 'select folder']);
	});
});
