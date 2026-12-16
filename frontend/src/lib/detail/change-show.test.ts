import { describe, expect, it, vi } from 'vitest';
import { openChangeShow, type ChangeShowDeps } from './change-show';

function deps(
	over: Partial<ChangeShowDeps> = {}
): ChangeShowDeps & { open: ReturnType<typeof vi.fn> } {
	return {
		playKnown: () => true,
		refreshing: () => false,
		rowSettled: async () => true,
		open: vi.fn(),
		...over
	} as ChangeShowDeps & { open: ReturnType<typeof vi.fn> };
}

describe('openChangeShow', () => {
	it('opens at once when the page has what Play reads and no row is read again', async () => {
		const d = deps();
		const settled = vi.fn(async () => true);
		d.rowSettled = settled;
		await openChangeShow(d);
		expect(d.open).toHaveBeenCalledTimes(1);
		expect(settled).not.toHaveBeenCalled();
	});

	it('opens nothing before the page has what Play reads', async () => {
		const d = deps({ playKnown: () => false });
		await openChangeShow(d);
		expect(d.open).not.toHaveBeenCalled();
	});

	it('waits for the row Play goes on from, and opens only once it is read', async () => {
		let settle!: (holds: boolean) => void;
		const order: string[] = [];
		const d = deps({
			refreshing: () => true,
			rowSettled: () =>
				new Promise<boolean>((r) => {
					order.push('wait');
					settle = r;
				})
		});
		d.open.mockImplementation(() => order.push('open'));
		const pressed = openChangeShow(d);
		await Promise.resolve();
		expect(d.open).not.toHaveBeenCalled();
		settle(true);
		await pressed;
		// The episode is read as the page has it after the row's read.
		expect(order).toEqual(['wait', 'open']);
	});

	it('opens nothing when the press no longer holds the page after the wait', async () => {
		const d = deps({ refreshing: () => true, rowSettled: async () => false });
		await openChangeShow(d);
		expect(d.open).not.toHaveBeenCalled();
	});

	it('opens nothing when what Play reads is asked for again during the wait', async () => {
		let known = true;
		const d = deps({
			playKnown: () => known,
			refreshing: () => true,
			rowSettled: async () => {
				known = false;
				return true;
			}
		});
		await openChangeShow(d);
		expect(d.open).not.toHaveBeenCalled();
	});
});
