import { afterEach, describe, expect, it, vi } from 'vitest';

import { __resetApiBaseForTests } from '$lib/api';

import { extrasHidden, readExtrasReach } from './extras-reach.svelte';

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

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

	it('asks the backend when given no reader', async () => {
		__resetApiBaseForTests('http://127.0.0.1:1');
		globalThis.fetch = vi.fn(
			async () => new Response(JSON.stringify({ unreachable: true }), { status: 200 })
		) as unknown as typeof fetch;
		await readExtrasReach();
		expect(extrasHidden()).toBe(true);
		await readExtrasReach(async () => ({ unreachable: false }));
	});
});
