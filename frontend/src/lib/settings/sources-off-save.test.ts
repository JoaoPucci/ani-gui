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
		landed: vi.fn(() => void calls.push('landed')),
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

	it('settings not read yet save nothing', async () => {
		const p = page(null);
		await expect(saveSourcesOff(p.deps, ['a'])).rejects.toThrow();
		expect(p.deps.put).not.toHaveBeenCalled();
		expect(p.deps.write).not.toHaveBeenCalled();
	});
});
