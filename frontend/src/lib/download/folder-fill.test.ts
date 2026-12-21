import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { folderFill } from './folder-fill';

describe('folderFill', () => {
	it('opens on the folder handed, whatever the dialog held before', () => {
		const fill = folderFill();
		expect(fill(true, '/dl', '')).toBe('/dl');
		expect(fill(false, '/dl', '/mine')).toBe('/mine');
		expect(fill(true, '/dl', '/mine')).toBe('/dl');
	});

	it('follows a folder handed late', () => {
		const fill = folderFill();
		expect(fill(true, '', '')).toBe('');
		expect(fill(true, '/dl', '')).toBe('/dl');
	});

	it('keeps the folder the viewer typed, an emptied one too', () => {
		for (const typed of ['/mine', '']) {
			const fill = folderFill();
			fill(true, '/dl', '');
			expect(fill(true, '/late', typed)).toBe(typed);
			expect(fill(true, '/later', typed)).toBe(typed);
		}
	});

	it("holds the last folder handed until the viewer's own, which stays until the dialog closes", () => {
		const folder = fc.constantFrom('', '/a', '/b');
		const step = fc.oneof(
			fc.record({ kind: fc.constant('hand' as const), folder }),
			// Never one the page hands, so it is the viewer's own.
			fc.record({ kind: fc.constant('type' as const), folder: fc.constantFrom('/x', '/y') }),
			fc.record({ kind: fc.constant('reopen' as const), folder })
		);
		fc.assert(
			fc.property(folder, fc.array(step, { maxLength: 15 }), (first, steps) => {
				const fill = folderFill();
				let held = fill(true, first, '');
				let handed = first;
				let own: string | null = null;
				for (const s of steps) {
					if (s.kind === 'type') own = held = s.folder;
					else {
						handed = s.folder;
						if (s.kind === 'reopen') {
							held = fill(false, handed, held);
							own = null;
						}
						held = fill(true, handed, held);
					}
					expect(held).toBe(own ?? handed);
				}
			})
		);
	});
});
