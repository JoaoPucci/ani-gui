import { describe, expect, it, vi } from 'vitest';

import type { Config } from '$lib/api';
import { createLocalePicks } from './locale-picks';
import { createPageChanges } from './page-changes';

const cfg = (locale: string) => ({ locale, mode: 'sub' }) as unknown as Config;

/** A page holding `en`, its picks, and each write's outcome to settle. */
function page() {
	const changes = createPageChanges();
	let held = cfg('en');
	const putBack = vi.fn();
	const picks = createLocalePicks(changes, putBack);
	return {
		changes,
		putBack,
		/** The user picks `locale`; answers the pick's write to settle. */
		pick(locale: string) {
			const next = cfg(locale);
			changes.mark(held, next);
			held = next;
			let settle: (ok: boolean) => void = () => {};
			const saving = new Promise<boolean>((resolve) => (settle = resolve));
			const reload = picks.pick(saving);
			reload.catch(() => {});
			return { settle, reload, sent: () => held };
		}
	};
}

describe('a language pick', () => {
	it('reloads once its write lands', async () => {
		const p = page();
		const ru = p.pick('ru');
		ru.settle(true);
		await expect(ru.reload).resolves.toBeUndefined();
		expect(p.putBack).not.toHaveBeenCalled();
	});

	it('whose write fails is put back, and does not reload', async () => {
		const p = page();
		const ru = p.pick('ru');
		ru.settle(false);
		await expect(ru.reload).rejects.toThrow();
		expect(p.putBack).toHaveBeenCalledOnce();
	});

	it('another write saved reloads, though its own write fails', async () => {
		const p = page();
		const ru = p.pick('ru');
		// A write queued before the pick carried it, and landed.
		p.changes.landed(cfg('ru'), cfg('ru'));
		ru.settle(false);
		await expect(ru.reload).resolves.toBeUndefined();
		expect(p.putBack).not.toHaveBeenCalled();
	});

	it('whose write fails on a page closed meanwhile does not reload', async () => {
		const p = page();
		const ru = p.pick('ru');
		p.changes.failed(p.changes.stamp());
		p.changes.close();
		ru.settle(false);
		await expect(ru.reload).rejects.toThrow();
	});

	it('a newer pick replaced neither reloads nor is put back, landed or not', async () => {
		const p = page();
		const ru = p.pick('ru');
		const en = p.pick('en');
		const again = p.pick('ru');
		ru.settle(false);
		en.settle(true);
		await expect(ru.reload).rejects.toThrow();
		await expect(en.reload).rejects.toThrow();
		expect(p.putBack).not.toHaveBeenCalled();
		again.settle(true);
		await expect(again.reload).resolves.toBeUndefined();
	});
});
