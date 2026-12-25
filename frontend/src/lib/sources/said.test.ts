import { describe, expect, it } from 'vitest';

import { m } from '$lib/paraglide/messages';
import { saidText } from './said';

describe('what the list says aloud', () => {
	it('says nothing before anything was said', () => {
		expect(saidText(null)).toBe('');
	});

	it('says what one check found, and why the locked switch stays', () => {
		expect(saidText({ kind: 'reachable', name: 'A', n: 1 })).toBe(
			m.settings_sources_check_said_reachable({ name: 'A' })
		);
		expect(saidText({ kind: 'unreachable', name: 'A', n: 1 })).toBe(
			m.settings_sources_check_said_unreachable({ name: 'A' })
		);
		expect(saidText({ kind: 'unchecked', name: 'A', n: 1 })).toBe(
			m.settings_sources_check_said_unchecked({ name: 'A' })
		);
		expect(saidText({ kind: 'locked', n: 1 })).toBe(m.settings_sources_locked());
	});

	it('says what each source on said, in their order', () => {
		const told = saidText({
			kind: 'all',
			told: [
				{ kind: 'reachable', name: 'A' },
				{ kind: 'unchecked', name: 'B' }
			],
			n: 1
		});
		expect(told).toBe(
			`${m.settings_sources_check_said_reachable({ name: 'A' })} ${m.settings_sources_check_said_unchecked({ name: 'B' })}`
		);
	});

	it('the same words said twice differ, so a screen reader says them again', () => {
		const once = saidText({ kind: 'locked', n: 1 });
		const twice = saidText({ kind: 'locked', n: 2 });
		expect(twice).not.toBe(once);
		expect(twice.trim().replace('​', '')).toBe(once);
	});
});
