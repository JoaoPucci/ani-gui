import { describe, expect, it, vi } from 'vitest';

import { browseProgram, type BrowseFor, type PickFile } from './browse-program';

const how = (over: Partial<BrowseFor> = {}): BrowseFor => ({
	title: 'Pick the player',
	current: '/usr/bin/mpv',
	windows: false,
	labels: { executables: 'Executables', all: 'All files' },
	...over
});

describe("a program's Browse", () => {
	it('opens the picker at the path set, and answers the path picked', async () => {
		const pick = vi.fn<PickFile>(async () => '/opt/mpv/mpv');
		await expect(browseProgram(pick, how())).resolves.toBe('/opt/mpv/mpv');
		expect(pick).toHaveBeenCalledExactlyOnceWith({
			title: 'Pick the player',
			defaultPath: '/usr/bin/mpv',
			filters: [{ name: 'All files', extensions: ['*'] }]
		});
	});

	it('offers executables first on Windows', async () => {
		const pick = vi.fn<PickFile>(async () => null);
		await browseProgram(pick, how({ windows: true }));
		expect(pick.mock.calls[0][0]?.filters).toEqual([
			{ name: 'Executables', extensions: ['exe'] },
			{ name: 'All files', extensions: ['*'] }
		]);
	});

	it('opens at no path when none is set', async () => {
		const pick = vi.fn<PickFile>(async () => null);
		await browseProgram(pick, how({ current: '' }));
		expect(pick.mock.calls[0][0]?.defaultPath).toBeUndefined();
	});

	it('answers nothing with no picker, or nothing picked', async () => {
		await expect(browseProgram(null, how())).resolves.toBeNull();
		await expect(browseProgram(async () => null, how())).resolves.toBeNull();
		await expect(browseProgram(async () => '', how())).resolves.toBeNull();
	});
});
