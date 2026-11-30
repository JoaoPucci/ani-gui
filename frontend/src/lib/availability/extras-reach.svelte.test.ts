import { describe, expect, it } from 'vitest';

import { extrasHidden, readExtrasReach } from './extras-reach.svelte';

describe('extras reach', () => {
	it('follows the backend answer, and keeps it through a failed read', async () => {
		await readExtrasReach(async () => ({ unreachable: true }));
		expect(extrasHidden()).toBe(true);
		await readExtrasReach(async () => {
			throw new Error('down');
		});
		expect(extrasHidden()).toBe(true);
		await readExtrasReach(async () => ({ unreachable: false }));
		expect(extrasHidden()).toBe(false);
	});
});
