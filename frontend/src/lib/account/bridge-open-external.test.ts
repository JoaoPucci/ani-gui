// openExternal opens a link in the OS browser through the preload. Its
// callers start it from a click and hold no promise of it, so an IPC
// call that fails is logged and answers false.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openExternal } from './bridge';

type Win = { aniGui?: { openExternal?: (url: string) => Promise<boolean> } };
const setWindow = (w: Win | undefined) =>
	((globalThis as { window?: unknown }).window = w as unknown);

afterEach(() => {
	setWindow(undefined);
	vi.restoreAllMocks();
});

describe('openExternal', () => {
	it('answers what the preload answers', async () => {
		const open = vi.fn(async () => true);
		setWindow({ aniGui: { openExternal: open } });
		await expect(openExternal('https://example.invalid/privacy')).resolves.toBe(true);
		expect(open).toHaveBeenCalledWith('https://example.invalid/privacy');
	});

	it('answers false with no preload to ask', async () => {
		setWindow({ aniGui: {} });
		await expect(openExternal('https://example.invalid/')).resolves.toBe(false);
	});

	it('answers false, logged once, when the call fails', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the IPC call failed');
		setWindow({
			aniGui: {
				openExternal: async () => {
					throw thrown;
				}
			}
		});
		await expect(openExternal('https://example.invalid/')).resolves.toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});
});
