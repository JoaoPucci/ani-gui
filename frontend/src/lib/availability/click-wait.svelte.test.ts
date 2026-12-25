// Which control has a click waiting for an answer: the latest click's,
// until its wait ends; an earlier click's ending leaves a later one.

import { describe, expect, it } from 'vitest';
import { ClickWait } from './click-wait.svelte';

describe('ClickWait', () => {
	it('says a control waits from the click until its wait ends', () => {
		const wait = new ClickWait<'play' | 'download'>();
		expect(wait.is('play')).toBe(false);
		const end = wait.begin('play');
		expect(wait.is('play')).toBe(true);
		expect(wait.is('download')).toBe(false);
		end();
		expect(wait.is('play')).toBe(false);
	});

	it('leaves the latest click waiting when an earlier one ends', () => {
		const wait = new ClickWait<'play' | 'download'>();
		const play = wait.begin('play');
		const download = wait.begin('download');
		expect(wait.is('play')).toBe(false);
		expect(wait.is('download')).toBe(true);
		play();
		expect(wait.is('download')).toBe(true);
		download();
		expect(wait.is('download')).toBe(false);
	});
});
