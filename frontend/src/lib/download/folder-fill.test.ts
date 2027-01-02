import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { folderFill, folderFollower } from './folder-fill';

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

describe('folderFollower', () => {
	it('says a folder handed after the dialog opened lands late', () => {
		const follow = folderFollower();
		expect(follow(true, '', '')).toEqual({ folder: '', late: false });
		expect(follow(true, '/dl', '')).toEqual({ folder: '/dl', late: true });
	});

	it('says a folder written as the dialog opens does not', () => {
		const follow = folderFollower();
		expect(follow(true, '/dl', '')).toEqual({ folder: '/dl', late: false });
		expect(follow(false, '/dl', '/dl')).toEqual({ folder: '/dl', late: false });
		expect(follow(true, '/other', '/dl')).toEqual({ folder: '/other', late: false });
	});

	it('says nothing lands for the same folder handed again, or over one the viewer typed', () => {
		const follow = folderFollower();
		follow(true, '/dl', '');
		expect(follow(true, '/dl', '/dl')).toEqual({ folder: '/dl', late: false });
		expect(follow(true, '/late', '/mine')).toEqual({ folder: '/mine', late: false });
	});

	it('gives what folderFill gives, late exactly when an open dialog changes folder', () => {
		const call = fc.record({
			open: fc.boolean(),
			handed: fc.constantFrom('', '/a', '/b'),
			held: fc.constantFrom('', '/a', '/b', '/x')
		});
		fc.assert(
			fc.property(fc.array(call, { maxLength: 15 }), (calls) => {
				const fill = folderFill();
				const follow = folderFollower();
				let wasOpen = false;
				for (const c of calls) {
					const folder = fill(c.open, c.handed, c.held);
					expect(follow(c.open, c.handed, c.held)).toEqual({
						folder,
						late: c.open && wasOpen && folder !== c.held
					});
					wasOpen = c.open;
				}
			})
		);
	});
});
