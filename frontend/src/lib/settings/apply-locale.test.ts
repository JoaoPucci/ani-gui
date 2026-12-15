import { describe, expect, test, vi } from 'vitest';
import type { Config } from '$lib/api';
import { applyLocale } from './apply-locale';

import { configAnswer } from '$lib/testing/wire-answers';
import type { ApplyLocaleDeps } from './apply-locale';
function cfg(): Config {
	return configAnswer({
		locale: 'en',
		mode: 'sub',
		download_quality: 'best'
	});
}

describe('applyLocale', () => {
	test('persists config BEFORE flipping the runtime locale', async () => {
		const calls: string[] = [];
		let releasePersist: () => void = () => {};
		const persistPromise = new Promise<void>((res) => {
			releasePersist = res;
		});
		const persist = vi.fn<NonNullable<ApplyLocaleDeps['persist']>>(async (next: Config) => {
			calls.push(`persist:start:${next.locale}`);
			await persistPromise;
			calls.push(`persist:end:${next.locale}`);
		});
		const setRuntimeLocale = vi.fn<NonNullable<ApplyLocaleDeps['setRuntimeLocale']>>(
			(l: string) => {
				calls.push(`runtime:${l}`);
			}
		);

		const run = applyLocale('pt-BR', cfg(), { persist, setRuntimeLocale });
		// Runtime call must NOT have fired yet — persist hasn't resolved.
		expect(calls).toEqual(['persist:start:pt-BR']);
		expect(setRuntimeLocale).not.toHaveBeenCalled();

		releasePersist();
		await run;
		// Order: persist starts, persist ends, runtime flip. A
		// flipped order would let a mid-flush close leave
		// localStorage holding the new locale while config still
		// holds the old one, and the preload's "config wins"
		// overwrite would revert the user's pick on next launch.
		expect(calls).toEqual(['persist:start:pt-BR', 'persist:end:pt-BR', 'runtime:pt-BR']);
	});

	test('passes the new locale through to persist alongside the rest of the config', async () => {
		const persist = vi.fn<NonNullable<ApplyLocaleDeps['persist']>>(async () => {});
		const setRuntimeLocale = vi.fn<NonNullable<ApplyLocaleDeps['setRuntimeLocale']>>();
		const base = { ...cfg(), mode: 'dub' as const, download_quality: '720' };
		await applyLocale('ru', base, { persist, setRuntimeLocale });
		expect(persist).toHaveBeenCalledWith({ ...base, locale: 'ru' });
	});

	test('does NOT swallow a persist rejection (runtime flip stays unfired)', async () => {
		const persist = vi
			.fn<NonNullable<ApplyLocaleDeps['persist']>>()
			.mockRejectedValue(new Error('disk full'));
		const setRuntimeLocale = vi.fn<NonNullable<ApplyLocaleDeps['setRuntimeLocale']>>();
		await expect(applyLocale('es-419', cfg(), { persist, setRuntimeLocale })).rejects.toThrow(
			'disk full'
		);
		expect(setRuntimeLocale).not.toHaveBeenCalled();
	});

	test('reloads only once every write held back or still out has landed', async () => {
		const calls: string[] = [];
		let drained = () => {};
		const run = applyLocale('ru', cfg(), {
			persist: async () => void calls.push('persist'),
			drain: () =>
				new Promise<void>((resolve) => {
					calls.push('drain');
					drained = () => {
						calls.push('drained');
						resolve();
					};
				}),
			setRuntimeLocale: () => void calls.push('runtime')
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(calls).toEqual(['persist', 'drain']);
		drained();
		await run;
		expect(calls).toEqual(['persist', 'drain', 'drained', 'runtime']);
	});

	test('reloads into the language the save names, when it names one', async () => {
		const setRuntimeLocale = vi.fn<NonNullable<ApplyLocaleDeps['setRuntimeLocale']>>();
		await applyLocale('en', cfg(), { persist: async () => 'ru', setRuntimeLocale });
		expect(setRuntimeLocale).toHaveBeenCalledExactlyOnceWith('ru');
	});

	test('does not reload when the pick stopped being the latest while the writes drained', async () => {
		const setRuntimeLocale = vi.fn<NonNullable<ApplyLocaleDeps['setRuntimeLocale']>>();
		let latest = true;
		await applyLocale('ru', cfg(), {
			persist: async () => {},
			// A newer pick is made while the writes drain.
			drain: async () => void (latest = false),
			current: () => latest,
			setRuntimeLocale
		});
		expect(setRuntimeLocale).not.toHaveBeenCalled();
	});
});
