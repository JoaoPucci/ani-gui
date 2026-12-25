import { describe, expect, it, vi } from 'vitest';

import type { Config } from '$lib/api';
import { createPageChanges } from './page-changes';
import { saveSourcesOff, type SourcesOffSaveDeps } from './sources-off-save';
import { changeInTurn, createWriteChain } from './write-chain';

function config(sources_off: string[], over: Partial<Config> = {}): Config {
	return { mode: 'sub', primary_account: '', sources_off, ...over } as Config;
}

/** A Settings page holding `start`, over a backend storing `stored`. */
function page(start: Config | null, stored: Config = start ?? config([])) {
	let cfg = start;
	let file = stored;
	const calls: string[] = [];
	const chain = createWriteChain();
	const put = vi.fn<(cfg: Config) => Promise<void>>(async (next) => {
		calls.push('put');
		file = next;
	});
	const deps = {
		read: () => cfg,
		write: vi.fn((next: Config) => {
			calls.push('write');
			cfg = next;
		}),
		changes: createPageChanges(),
		save: (change: (stored: Config) => Config, hooks: Parameters<SourcesOffSaveDeps['save']>[1]) =>
			changeInTurn(chain, async () => file, change, put, hooks),
		landed: vi.fn<(sent?: Config) => void>(() => void calls.push('landed'))
	} satisfies SourcesOffSaveDeps;
	return {
		deps,
		put,
		chain,
		calls,
		cfg: () => cfg,
		file: () => file,
		store: (next: Config) => (file = next)
	};
}

describe('the switched-off list a Settings switch saves', () => {
	it('holds the list, saves it, then says it saved', async () => {
		const p = page(config([]));
		await saveSourcesOff(p.deps, ['a']);
		expect(p.calls).toEqual(['write', 'put', 'landed']);
		expect(p.put).toHaveBeenCalledWith(config(['a']));
		// The page is told what landed: the whole settings sent.
		expect(p.deps.landed).toHaveBeenCalledWith(config(['a']));
		expect(p.cfg()?.sources_off).toEqual(['a']);
	});

	it('keeps what another page saved since this page read the settings', async () => {
		// The primary tracker was saved from the account page.
		const p = page(config([]), config([], { primary_account: 'mal' }));
		await saveSourcesOff(p.deps, ['a']);
		expect(p.file()).toEqual(config(['a'], { primary_account: 'mal' }));
	});

	it('a write that fails puts the list back, keeps other edits, and throws', async () => {
		const p = page(config(['b']));
		const refused = new Error('refused');
		p.put.mockImplementationOnce(async () => {
			// Another setting changed while the write was out.
			p.deps.write({ ...p.cfg()!, mode: 'dub' });
			throw refused;
		});
		await expect(saveSourcesOff(p.deps, ['a', 'b'])).rejects.toBe(refused);
		expect(p.cfg()?.sources_off).toEqual(['b']);
		expect(p.cfg()?.mode).toBe('dub');
		expect(p.deps.landed).not.toHaveBeenCalled();
	});

	it('waits for a write still out, then sends the list over the settings as then stored', async () => {
		const p = page(config([]));
		let release = () => {};
		void p.chain(() => new Promise<void>((resolve) => (release = resolve)));
		const saving = saveSourcesOff(p.deps, ['a']);
		await Promise.resolve();
		expect(p.put).not.toHaveBeenCalled();
		// The write still out saved another setting.
		p.store(config([], { mode: 'dub' }));
		release();
		await saving;
		expect(p.put).toHaveBeenCalledWith(config(['a'], { mode: 'dub' }));
	});

	it('a write that fails puts the list back before the next write takes its turn', async () => {
		const p = page(config(['b']));
		p.put.mockRejectedValueOnce(new Error('refused'));
		const saving = saveSourcesOff(p.deps, ['a', 'b']);
		const next = p.chain(async () => p.cfg()?.sources_off);
		await expect(saving).rejects.toThrow('refused');
		await expect(next).resolves.toEqual(['b']);
	});

	it('a write that fails leaves the page the list the backend kept', async () => {
		// The page read its list before another page's save of it.
		const p = page(config(['b']), config(['c']));
		p.put.mockRejectedValueOnce(new Error('refused'));
		await expect(saveSourcesOff(p.deps, ['a', 'b'])).rejects.toThrow('refused');
		expect(p.cfg()?.sources_off).toEqual(['c']);
	});

	it('a write that fails leaves the page an empty list the backend kept, which it leaves out', async () => {
		const kept = config([]);
		delete kept.sources_off;
		const p = page(config(['b']), kept);
		p.put.mockRejectedValueOnce(new Error('refused'));
		await expect(saveSourcesOff(p.deps, ['a', 'b'])).rejects.toThrow('refused');
		expect(p.cfg()?.sources_off).toEqual([]);
	});

	it("a write that fails says so of the page's other changes it carried", async () => {
		const p = page(config([]));
		p.deps.changes.mark(config([]), config([], { mode: 'dub' }));
		p.deps.write(config([], { mode: 'dub' }));
		p.put.mockRejectedValueOnce(new Error('refused'));
		await expect(saveSourcesOff(p.deps, ['a'])).rejects.toThrow('refused');
		// The page closes: the failed change is not sent over a later save.
		p.deps.changes.close();
		expect(p.deps.changes.onto(config([]), p.cfg()!).mode).toBe('sub');
	});

	it('settings not read yet save nothing', async () => {
		const p = page(null);
		await expect(saveSourcesOff(p.deps, ['a'])).rejects.toThrow();
		expect(p.put).not.toHaveBeenCalled();
		expect(p.deps.write).not.toHaveBeenCalled();
	});
});
