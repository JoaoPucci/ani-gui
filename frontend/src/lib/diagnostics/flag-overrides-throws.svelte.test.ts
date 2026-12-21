// A flag override choice the page starts without holding its promise
// settles when putting the radios back throws: the panel says the
// save failed, every choice is let go (busy cleared), the throw is
// logged, and nothing rejects.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlagOverrideRow, FlagOverridesView } from '$lib/api';
import { FlagOverridePanel } from './flag-overrides.svelte';

afterEach(() => vi.restoreAllMocks());

const row = (saved: boolean | null): FlagOverrideRow => ({
	name: 'hero_airing_first',
	value: false,
	origin: 'defaults',
	base: false,
	base_origin: 'defaults',
	launch: null,
	saved
});

/** A row the panel takes for one (it has a name) whose saved choice
 *  throws when read. */
const unreadable = (): FlagOverrideRow =>
	new Proxy(row(null), {
		get(target, key, receiver) {
			if (key === 'saved') throw new Error('the saved choice threw');
			return Reflect.get(target, key, receiver);
		}
	});

describe('a flag override choice whose radios cannot be put back', () => {
	it('says it failed, lets every choice go, and logs the throw', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const answered: FlagOverridesView = { flags: [unreadable()] };
		const p = new FlagOverridePanel({
			read: async () => ({ flags: [row(null)] }),
			send: async () => answered
		});
		await p.load();
		await expect(p.choose(row(null), 'on')).resolves.toBeUndefined();
		expect(p.busy).toBe(false);
		expect(p.failed).toBe(true);
		expect(logged).toHaveBeenCalledTimes(1);
	});
});
