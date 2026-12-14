import { describe, expect, it, vi } from 'vitest';

import type { Config } from '$lib/api';
import { saveSourcesOff, type SourcesOffSaveDeps } from './sources-off-save';
import { createWriteChain } from './write-chain';

function config(sources_off: string[]): Config {
	return { mode: 'sub', sources_off } as Config;
}

function page(start: Config | null) {
	let cfg = start;
	const calls: string[] = [];
	const deps = {
		cancelPending: vi.fn(() => void calls.push('cancel')),
		read: () => cfg,
		write: vi.fn((next: Config) => {
			calls.push('write');
			cfg = next;
		}),
		put: vi.fn<(cfg: Config) => Promise<void>>(async () => void calls.push('put')),
		landed: vi.fn<(sent?: Config) => void>(() => void calls.push('landed')),
		inTurn: createWriteChain()
	} satisfies SourcesOffSaveDeps;
	return { deps, calls, cfg: () => cfg };
}

describe('the switched-off list a Settings switch saves', () => {
	it('drops the waiting write, holds the list at once, saves it, then says it saved', async () => {
		const p = page(config([]));
		await saveSourcesOff(p.deps, ['a']);
		expect(p.calls).toEqual(['cancel', 'write', 'put', 'landed']);
		expect(p.deps.put).toHaveBeenCalledWith(config(['a']));
		// The page is told what landed: the whole settings sent.
		expect(p.deps.landed).toHaveBeenCalledWith(config(['a']));
		expect(p.cfg()?.sources_off).toEqual(['a']);
	});

	it('a write that fails puts the stored list back, keeps other edits, and throws', async () => {
		const p = page(config(['b']));
		const refused = new Error('refused');
		p.deps.put.mockImplementationOnce(async (cfg: Config) => {
			// Another setting changed while the write was out.
			p.deps.write({ ...cfg, mode: 'dub' });
			throw refused;
		});
		await expect(saveSourcesOff(p.deps, ['a', 'b'])).rejects.toBe(refused);
		expect(p.cfg()?.sources_off).toEqual(['b']);
		expect(p.cfg()?.mode).toBe('dub');
		expect(p.deps.landed).not.toHaveBeenCalled();
	});

	it('waits for a write still out, then holds and sends the list over the settings as they then stand', async () => {
		const p = page(config([]));
		let release = () => {};
		void p.deps.inTurn(() => new Promise<void>((resolve) => (release = resolve)));
		const saving = saveSourcesOff(p.deps, ['a']);
		await Promise.resolve();
		expect(p.deps.put).not.toHaveBeenCalled();
		// The write still out changed another setting.
		p.deps.write({ ...p.cfg()!, mode: 'dub' });
		release();
		await saving;
		expect(p.deps.put).toHaveBeenCalledWith({ ...config(['a']), mode: 'dub' });
	});

	it('a write that fails puts the list back before the next write takes its turn', async () => {
		const p = page(config(['b']));
		p.deps.put.mockRejectedValueOnce(new Error('refused'));
		const saving = saveSourcesOff(p.deps, ['a', 'b']);
		const next = p.deps.inTurn(async () => p.cfg()?.sources_off);
		await expect(saving).rejects.toThrow('refused');
		await expect(next).resolves.toEqual(['b']);
	});

	it('settings not read yet save nothing', async () => {
		const p = page(null);
		await expect(saveSourcesOff(p.deps, ['a'])).rejects.toThrow();
		expect(p.deps.put).not.toHaveBeenCalled();
		expect(p.deps.write).not.toHaveBeenCalled();
	});
});
