import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { FlagOverrideRow, FlagOverridesView } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import {
	choiceLabel,
	choiceOf,
	defaultLine,
	FLAG_CHOICES,
	launchLine,
	readFlagOverrides,
	valueOf,
	waitsForRestart,
	type FlagChoice
} from './flag-overrides';
import { originLabel } from './hero-walk';

/** A row the backend answers, as backend/src/api/flag_overrides_test.rs
 *  pins it: on from the flags file, Default off. */
const row = (over: Partial<FlagOverrideRow> = {}): FlagOverrideRow => ({
	name: 'hero_airing_first',
	value: false,
	origin: 'file',
	base: false,
	base_origin: 'file',
	launch: null,
	saved: null,
	...over
});
const view: FlagOverridesView = { flags: [row(), row({ name: 'direct_route_first' })] };

describe('readFlagOverrides', () => {
	it('is the view the backend answers', async () => {
		expect(await readFlagOverrides(async () => view)).toEqual({ kind: 'read', view });
	});

	it('is absent in a build without overrides, which answers 404', async () => {
		const notFound = () => Promise.reject({ kind: 'http', status: 404 });
		expect(await readFlagOverrides(notFound)).toEqual({ kind: 'absent' });
	});

	it('is absent when the backend cannot answer at all', async () => {
		expect(await readFlagOverrides(() => Promise.reject(new Error('down')))).toEqual({
			kind: 'absent'
		});
	});

	it('is absent when the answer is not a list of flags', async () => {
		// A body of null (the e2e suite's catch-all stub) or any other
		// shape the backend never sends lists nothing to choose.
		for (const body of [
			null,
			undefined,
			'flags',
			7,
			[],
			{},
			{ flags: null },
			{ flags: {} },
			// A row the panel reads fields of has to be one.
			{ flags: [null] },
			{ flags: [row(), 'hero_airing_first'] },
			// The rows are keyed by each flag's name.
			{ flags: [{}] },
			{ flags: [{ ...row(), name: 7 }] }
		]) {
			const read = async () => body as unknown as FlagOverridesView;
			expect(await readFlagOverrides(read), JSON.stringify(body)).toEqual({ kind: 'absent' });
		}
		// Near-answers as well as anything at all.
		const item = fc.oneof(fc.anything(), fc.constant(row()), fc.object());
		const body = fc.oneof(
			fc.anything(),
			fc.record(
				{ flags: fc.oneof(fc.array(item, { maxLength: 3 }), fc.anything()) },
				{ requiredKeys: [] }
			)
		);
		const isRow = (r: unknown) =>
			typeof r === 'object' &&
			r !== null &&
			!Array.isArray(r) &&
			typeof (r as { name?: unknown }).name === 'string';
		let read = 0;
		await fc.assert(
			fc.asyncProperty(body, async (body) => {
				const state = await readFlagOverrides(async () => body as FlagOverridesView);
				const flags =
					typeof body === 'object' && body !== null
						? (body as { flags?: unknown }).flags
						: undefined;
				if (Array.isArray(flags) && flags.every(isRow)) {
					read += 1;
					expect(state).toEqual({ kind: 'read', view: body });
				} else expect(state).toEqual({ kind: 'absent' });
			}),
			{ numRuns: 300 }
		);
		expect(read, 'the property reached answers it reads').toBeGreaterThan(0);
	});
});

describe('the choices', () => {
	it('are Off, Default and On, in that order', () => {
		expect(FLAG_CHOICES).toEqual(['off', 'default', 'on']);
		expect(FLAG_CHOICES.map(choiceLabel)).toEqual([
			m.diagnostics_flag_overrides_off(),
			m.diagnostics_flag_overrides_default(),
			m.diagnostics_flag_overrides_on()
		]);
	});

	it('come from the saved override, Default for none', () => {
		expect(choiceOf(row({ saved: false }))).toBe('off');
		expect(choiceOf(row({ saved: null }))).toBe('default');
		expect(choiceOf(row({ saved: true }))).toBe('on');
	});

	it('save off, no override, and on', () => {
		const saved: [FlagChoice, boolean | null][] = [
			['off', false],
			['default', null],
			['on', true]
		];
		for (const [choice, value] of saved) expect(valueOf(choice)).toBe(value);
	});

	it('read back as the choice that saved them', () => {
		for (const c of FLAG_CHOICES) expect(choiceOf(row({ saved: valueOf(c) }))).toBe(c);
	});
});

describe('the lines beside a flag', () => {
	const on = m.diagnostics_hero_walk_flag_on();
	const off = m.diagnostics_hero_walk_flag_off();

	it('say what Default gives and where it comes from, for every origin', () => {
		for (const origin of ['file', 'cache', 'defaults', 'test']) {
			expect(defaultLine(row({ base: true, base_origin: origin }))).toBe(
				m.diagnostics_flag_overrides_default_is({ state: on, origin: originLabel(origin) })
			);
			expect(defaultLine(row({ base: false, base_origin: origin }))).toBe(
				m.diagnostics_flag_overrides_default_is({ state: off, origin: originLabel(origin) })
			);
		}
	});

	it('say what this launch has, an override named as one', () => {
		expect(launchLine(row({ value: true, origin: 'override', launch: true }))).toBe(
			m.diagnostics_flag_overrides_now({
				state: on,
				origin: m.diagnostics_hero_walk_origin_override()
			})
		);
		expect(launchLine(row())).toBe(
			m.diagnostics_flag_overrides_now({
				state: off,
				origin: m.diagnostics_hero_walk_origin_file()
			})
		);
	});

	it('wait for the next start only when the saved choice is not the launch one', () => {
		for (const launch of [false, null, true]) {
			for (const saved of [false, null, true]) {
				expect(waitsForRestart(row({ launch, saved }))).toBe(launch !== saved);
			}
		}
	});
});

describe('originLabel', () => {
	it('names an override', () => {
		expect(originLabel('override')).toBe(m.diagnostics_hero_walk_origin_override());
	});
});
