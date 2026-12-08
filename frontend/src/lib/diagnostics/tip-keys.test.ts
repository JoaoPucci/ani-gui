import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { OnboardingDebugTip, OnboardingDebugView } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import { asRunnable, installLabel, readTipKeys, windowLabel } from './tip-keys';

const tip = (over: Partial<OnboardingDebugTip> = {}): OnboardingDebugTip => ({
	id: 'watch-order',
	kind: 'single',
	surface: 'show',
	moment: 'arrive',
	since: '0.19.0',
	until: null,
	opens: '0.19.0',
	ends: '0.21.0',
	flag: null,
	flag_on: false,
	flag_on_since: null,
	on_demand: false,
	offered: true,
	seen: false,
	pending: true,
	places: ['watch-order-strip'],
	how_to: null,
	...over
});

describe('readTipKeys', () => {
	it('keeps the answer, or says the read failed', async () => {
		const view: OnboardingDebugView = { version: '0.19.0', installed_in: null, tips: [tip()] };
		expect(await readTipKeys(async () => view)).toEqual({ kind: 'read', view });
		expect(await readTipKeys(() => Promise.reject(new Error('down')))).toEqual({ kind: 'failed' });
	});

	it('says the read failed when the answer is not a list of tips', async () => {
		// The backend always answers with its fields; a body of null (the
		// e2e suite's catch-all stub) or any other shape lists nothing.
		for (const body of [
			null,
			undefined,
			'tips',
			7,
			[],
			{},
			{ tips: null },
			{ tips: {} },
			// A tip the page reads fields of: each has to be one, with its
			// places.
			{ tips: [null] },
			{ tips: [{ id: 'x' }] },
			{ tips: [tip(), { ...tip(), places: null }] },
			// The list is keyed by each tip's id.
			{ tips: [{ ...tip(), id: undefined }] }
		]) {
			const read = async () => body as unknown as OnboardingDebugView;
			expect(await readTipKeys(read), JSON.stringify(body)).toEqual({ kind: 'failed' });
		}
		// Near-answers as well as anything at all.
		const item = fc.oneof(
			fc.anything(),
			fc.constant(tip()),
			fc.record({ places: fc.oneof(fc.array(fc.string()), fc.anything()) }, { requiredKeys: [] })
		);
		const body = fc.oneof(
			fc.anything(),
			fc.record(
				{ version: fc.anything(), tips: fc.oneof(fc.array(item, { maxLength: 3 }), fc.anything()) },
				{ requiredKeys: [] }
			)
		);
		const isTip = (t: unknown) =>
			typeof t === 'object' &&
			t !== null &&
			typeof (t as { id?: unknown }).id === 'string' &&
			Array.isArray((t as { places?: unknown }).places);
		let read = 0;
		await fc.assert(
			fc.asyncProperty(body, async (body) => {
				const state = await readTipKeys(async () => body as OnboardingDebugView);
				const tips =
					typeof body === 'object' && body !== null ? (body as { tips?: unknown }).tips : undefined;
				if (Array.isArray(tips) && tips.every(isTip)) {
					read += 1;
					expect(state).toEqual({ kind: 'read', view: body });
				} else expect(state).toEqual({ kind: 'failed' });
			}),
			{ numRuns: 300 }
		);
		expect(read, 'the property reached answers it reads').toBeGreaterThan(0);
	});
});

describe('windowLabel', () => {
	it('names the window the backend answered, inside it or not', () => {
		expect(windowLabel(tip())).toBe(
			m.diagnostics_tips_offered({ opens: '0.19.0', ends: '0.21.0' })
		);
		expect(windowLabel(tip({ offered: false }))).toBe(
			m.diagnostics_tips_outside({ opens: '0.19.0', ends: '0.21.0' })
		);
	});
	it('says when a tip runs only on demand, or waits on its flag', () => {
		expect(windowLabel(tip({ on_demand: true, opens: null, ends: null }))).toBe(
			m.diagnostics_tips_on_demand()
		);
		expect(windowLabel(tip({ flag: 'a_feature', flag_on: false, opens: null, ends: null }))).toBe(
			m.diagnostics_tips_flag_off({ flag: 'a_feature' })
		);
		expect(windowLabel(tip({ flag: 'a_feature', flag_on: true, opens: null, ends: null }))).toBe(
			m.diagnostics_tips_not_offered()
		);
	});
});

describe('installLabel', () => {
	it('says how the record began', () => {
		expect(installLabel({ version: '0.19.0', installed_in: null, tips: [] })).toBe(
			m.diagnostics_tips_updated()
		);
		expect(installLabel({ version: '0.19.0', installed_in: '0.19.0', tips: [] })).toBe(
			m.diagnostics_tips_installed_in({ version: '0.19.0' })
		);
	});
});

describe('asRunnable', () => {
	it('is the tip as the host runs it, pending', () => {
		expect(asRunnable(tip({ pending: false, seen: true }))).toEqual({
			id: 'watch-order',
			kind: 'single',
			surface: 'show',
			moment: 'arrive',
			since: '0.19.0',
			places: ['watch-order-strip'],
			how_to: null,
			pending: true
		});
	});
});
