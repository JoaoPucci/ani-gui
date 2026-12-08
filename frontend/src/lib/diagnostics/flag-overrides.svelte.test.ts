import { describe, expect, it, vi } from 'vitest';
import type { FlagOverrideRow, FlagOverridesView } from '$lib/api';
import { FlagOverridePanel } from './flag-overrides.svelte';

const row = (saved: boolean | null): FlagOverrideRow => ({
	name: 'hero_airing_first',
	value: false,
	origin: 'defaults',
	base: false,
	base_origin: 'defaults',
	launch: null,
	saved
});
const view = (saved: boolean | null): FlagOverridesView => ({ flags: [row(saved)] });

describe('FlagOverridePanel', () => {
	it('reads the view', async () => {
		const p = new FlagOverridePanel({ read: async () => view(null), send: vi.fn() });
		await p.load();
		expect(p.state).toEqual({ kind: 'read', view: view(null) });
		expect(p.choices).toEqual({ hero_airing_first: 'default' });
	});

	it('shows no panel in a build without overrides', async () => {
		const p = new FlagOverridePanel({
			read: () => Promise.reject({ kind: 'http', status: 404 }),
			send: vi.fn()
		});
		await p.load();
		expect(p.state).toEqual({ kind: 'absent' });
	});

	it('saves each choice and shows the view the save answers', async () => {
		const send = vi.fn(async (_name: string, value: boolean | null) => view(value));
		const p = new FlagOverridePanel({ read: async () => view(null), send });
		await p.load();
		for (const [choice, value] of [
			['on', true],
			['off', false],
			['default', null]
		] as const) {
			const current = p.state.kind === 'read' ? p.state.view.flags[0] : row(null);
			p.choices[current.name] = choice;
			await p.choose(current, choice);
			expect(send).toHaveBeenLastCalledWith('hero_airing_first', value);
			expect(p.state).toEqual({ kind: 'read', view: view(value) });
			expect(p.choices).toEqual({ hero_airing_first: choice });
			expect(p.failed).toBe(false);
			expect(p.busy).toBe(false);
		}
	});

	it('sends nothing for the choice already saved', async () => {
		const send = vi.fn();
		const p = new FlagOverridePanel({ read: async () => view(true), send });
		await p.load();
		await p.choose(row(true), 'on');
		expect(send).not.toHaveBeenCalled();
	});

	it('a refused save keeps the view, says so, and puts the choice back', async () => {
		const p = new FlagOverridePanel({
			read: async () => view(null),
			send: () => Promise.reject(new Error('503'))
		});
		await p.load();
		p.choices.hero_airing_first = 'on';
		await p.choose(row(null), 'on');
		expect(p.state).toEqual({ kind: 'read', view: view(null) });
		expect(p.choices).toEqual({ hero_airing_first: 'default' });
		expect(p.failed).toBe(true);
		expect(p.busy).toBe(false);
	});

	it('takes a save answered with no list of flags as refused', async () => {
		const p = new FlagOverridePanel({
			read: async () => view(null),
			send: async () => null as unknown as FlagOverridesView
		});
		await p.load();
		p.choices.hero_airing_first = 'on';
		await p.choose(row(null), 'on');
		expect(p.state).toEqual({ kind: 'read', view: view(null) });
		expect(p.choices).toEqual({ hero_airing_first: 'default' });
		expect(p.failed).toBe(true);
		expect(p.busy).toBe(false);
	});

	it('shows no panel when the read answers with no list of flags', async () => {
		const p = new FlagOverridePanel({
			read: async () => null as unknown as FlagOverridesView,
			send: vi.fn()
		});
		await p.load();
		expect(p.state).toEqual({ kind: 'absent' });
		expect(p.choices).toEqual({});
	});

	it('holds every choice while a save is out', async () => {
		let release: (v: FlagOverridesView) => void = () => {};
		const send = vi.fn(
			() =>
				new Promise<FlagOverridesView>((r) => {
					release = r;
				})
		);
		const p = new FlagOverridePanel({ read: async () => view(null), send });
		await p.load();
		p.choices.hero_airing_first = 'on';
		const first = p.choose(row(null), 'on');
		expect(p.busy).toBe(true);
		p.choices.hero_airing_first = 'off';
		await p.choose(row(null), 'off');
		expect(send).toHaveBeenCalledTimes(1);
		expect(p.choices).toEqual({ hero_airing_first: 'default' });
		release(view(true));
		await first;
		expect(p.busy).toBe(false);
		expect(p.state).toEqual({ kind: 'read', view: view(true) });
		expect(p.choices).toEqual({ hero_airing_first: 'on' });
	});
});
