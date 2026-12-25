import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { heldTooltip, stillHeldNotice } from './held-copy';

describe('held-copy', () => {
	it('keeps the released words with the video sources off', () => {
		expect(heldTooltip(false)).toBe(m.detail_ep_recheck_idle());
		expect(stillHeldNotice(false, 7)).toBe(m.detail_ep_recheck_still_gated());
	});

	it('says the episode cannot be played right now with them on, naming it', () => {
		expect(heldTooltip(true)).toBe(m.detail_ep_held_tooltip());
		expect(stillHeldNotice(true, 7)).toBe(m.detail_ep_held_still({ episode: '7' }));
		expect(stillHeldNotice(true, 7)).toContain('7');
	});

	it('names a video of several by its range, the episode alone otherwise', () => {
		expect(stillHeldNotice(true, 7, 8)).toBe(m.detail_ep_held_still_range({ range: '7–8' }));
		expect(stillHeldNotice(true, 7, null)).toBe(m.detail_ep_held_still({ episode: '7' }));
		expect(stillHeldNotice(false, 7, 8)).toBe(m.detail_ep_recheck_still_gated());
	});
});
