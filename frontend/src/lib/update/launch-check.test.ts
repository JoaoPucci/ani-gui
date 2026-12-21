// The layout starts the launch's update check without holding its
// promise. A step that throws (building the request, handing the badge
// its answer) is logged once and nothing rejects.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Config } from '$lib/api';
import { checkOnLaunch, type LaunchCheckDeps } from './launch-check';
import type { ReleaseInfo } from './release-parse';

afterEach(() => vi.restoreAllMocks());

const RELEASE = { tag: 'v9.9.9' } as unknown as ReleaseInfo;

function deps(over: Partial<LaunchCheckDeps> = {}) {
	const handed: (ReleaseInfo | null)[] = [];
	const asked: boolean[] = [];
	const d: LaunchCheckDeps = {
		settings: async () => ({ update_include_prereleases: false }) as Config,
		check: async (inc) => {
			asked.push(inc);
			return RELEASE;
		},
		available: (r) => handed.push(r),
		...over
	};
	return { d, handed, asked };
}

describe('checkOnLaunch', () => {
	it('hands the badge what the check found, counting pre-releases as the settings say', async () => {
		const { d, handed, asked } = deps();
		await checkOnLaunch(d);
		expect(asked).toEqual([false]);
		expect(handed).toEqual([RELEASE]);
	});

	it('counts pre-releases in when the settings cannot be read', async () => {
		const { d, asked } = deps({ settings: () => Promise.reject(new Error('down')) });
		await checkOnLaunch(d);
		expect(asked).toEqual([true]);
	});

	it('logs once and resolves when building the request throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the headers threw');
		const { d, handed } = deps({
			check: () => {
				throw thrown;
			}
		});
		await expect(checkOnLaunch(d)).resolves.toBeUndefined();
		expect(handed).toEqual([]);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('never rejects, whichever step throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<'none' | 'settings' | 'check' | 'available'>(
					'none',
					'settings',
					'check',
					'available'
				),
				async (broken) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const boom = () => {
							throw new Error(`${broken} threw`);
						};
						const { d } = deps({
							...(broken === 'settings' ? { settings: boom } : {}),
							...(broken === 'check' ? { check: boom } : {}),
							...(broken === 'available' ? { available: boom } : {})
						});
						await expect(checkOnLaunch(d)).resolves.toBeUndefined();
						expect(logged).toHaveBeenCalledTimes(
							broken === 'check' || broken === 'available' ? 1 : 0
						);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});
