import { describe, expect, it, vi } from 'vitest';

import type { Config } from '$lib/api';
import { createLocalePicks } from './locale-picks';
import { createPageChanges } from './page-changes';

const cfg = (locale: string) => ({ locale, mode: 'sub' }) as unknown as Config;

/** A page holding `en`, in an app in `en`, its picks, and each write's
 *  outcome to settle. `stored` is what the last landed write left. */
function page() {
	const changes = createPageChanges();
	let held = cfg('en');
	const putBack = vi.fn();
	const landed = { stored: undefined as string | undefined, left: false };
	const picks = createLocalePicks({
		changes,
		inUse: () => 'en',
		stored: () => landed.stored,
		known: (l) => ['en', 'ru', 'es-419'].includes(l),
		left: () => landed.left,
		putBack
	});
	return {
		changes,
		putBack,
		landed,
		/** The user picks `locale`; answers the pick's write to settle. */
		pick(locale: string) {
			const next = cfg(locale);
			changes.mark(held, next);
			held = next;
			let settle: (ok: boolean) => void = () => {};
			const saving = new Promise<boolean>((resolve) => (settle = resolve));
			const mine = picks.begin();
			const reload = mine.settle(saving);
			reload.catch(() => {});
			return { settle, reload, current: mine.current, sent: () => held };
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
		expect(p.putBack).toHaveBeenCalledExactlyOnceWith('en');
	});

	it('whose write fails after an older pick saved reloads into the one stored', async () => {
		const p = page();
		const ru = p.pick('ru');
		const en = p.pick('en');
		// ru's write, built before en was picked, lands.
		p.landed.stored = 'ru';
		ru.settle(true);
		en.settle(false);
		await expect(ru.reload).rejects.toThrow();
		await expect(en.reload).resolves.toBe('ru');
		expect(p.putBack).toHaveBeenCalledExactlyOnceWith('ru');
	});

	it('whose write fails after an older pick saved, Settings left, reloads nothing', async () => {
		const p = page();
		const ru = p.pick('ru');
		const en = p.pick('en');
		p.landed.left = true;
		p.landed.stored = 'ru';
		ru.settle(true);
		en.settle(false);
		await expect(en.reload).rejects.toThrow();
	});

	it('is put back to the language in use when what is stored is not one the app has', async () => {
		const p = page();
		const ru = p.pick('ru');
		p.landed.stored = 'xx';
		ru.settle(false);
		await expect(ru.reload).rejects.toThrow();
		expect(p.putBack).toHaveBeenCalledExactlyOnceWith('en');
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

	it('saved is still current until another pick is made, landed or not', async () => {
		const p = page();
		const ru = p.pick('ru');
		ru.settle(true);
		await ru.reload;
		expect(ru.current()).toBe(true);
		const es = p.pick('es-419');
		expect(ru.current()).toBe(false);
		expect(es.current()).toBe(true);
	});
});
