import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import { artLabel, originLabel, outcomeLabel, readHeroWalk, statusLabel } from './hero-walk';
import {
	HERO_ARTS,
	HERO_SKIPPED_BECAUSE,
	HERO_TAKEN_BECAUSE,
	type HeroArt,
	type HeroVerdict,
	type HeroWalkStep,
	type HeroWalkView
} from '$lib/api';
import { m } from '$lib/paraglide/messages';

const view: HeroWalkView = {
	flag: { name: 'hero_airing_first', on: true, origin: 'file' },
	walk: { airing_first: true, count: 3, entries: 0, steps: [] }
};

describe('readHeroWalk', () => {
	it('is the walk the backend answers', async () => {
		expect(await readHeroWalk(async () => view)).toEqual({ kind: 'read', view });
	});

	it('is failed when the backend cannot answer', async () => {
		const read = vi.fn(async (): Promise<HeroWalkView> => {
			throw new Error('down');
		});
		expect(await readHeroWalk(read)).toEqual({ kind: 'failed' });
	});

	it('is failed when the answer names no flag', async () => {
		// A body of null (the e2e suite's catch-all stub) or any other
		// shape the backend never sends has no walk to show.
		const flag = view.flag;
		for (const body of [
			null,
			undefined,
			'walk',
			7,
			[],
			{},
			{ flag: null, walk: null },
			// The walk the page reads: none yet, or its steps, each with
			// its verdict.
			{ flag },
			{ flag, walk: 'none' },
			{ flag, walk: {} },
			{ flag, walk: { steps: [null] } },
			{ flag, walk: { steps: [{ rank: 1 }] } },
			// The steps are keyed by each one's rank.
			{ flag, walk: { steps: [{ verdict: { kind: 'skipped', because: 'repeat' } }] } }
		]) {
			const read = async () => body as unknown as HeroWalkView;
			expect(await readHeroWalk(read), JSON.stringify(body)).toEqual({ kind: 'failed' });
		}
		expect(await readHeroWalk(async () => ({ flag, walk: null }))).toEqual({
			kind: 'read',
			view: { flag, walk: null }
		});
		// Near-answers as well as anything at all.
		const step = fc.oneof(
			fc.anything(),
			fc.record(
				{ rank: fc.nat(), verdict: fc.oneof(fc.object(), fc.anything()) },
				{ requiredKeys: [] }
			)
		);
		const walk = fc.oneof(
			fc.anything(),
			fc.constant(null),
			fc.record(
				{ steps: fc.oneof(fc.array(step, { maxLength: 3 }), fc.anything()) },
				{ requiredKeys: [] }
			)
		);
		const readableStep = fc.record({
			rank: fc.nat(),
			verdict: fc.constant({ kind: 'skipped', because: 'repeat' })
		});
		const body = fc.oneof(
			fc.anything(),
			fc.record({ flag: fc.oneof(fc.constant(flag), fc.anything()), walk }, { requiredKeys: [] }),
			// A readable walk with steps: the arms above reach one rarely.
			fc.record({
				flag: fc.constant(flag),
				walk: fc.record({ steps: fc.array(readableStep, { minLength: 1, maxLength: 3 }) })
			})
		);
		const isObject = (v: unknown): v is Record<string, unknown> =>
			typeof v === 'object' && v !== null && !Array.isArray(v);
		const readable = (b: unknown) => {
			if (!isObject(b) || !isObject(b.flag)) return false;
			if (b.walk === null) return true;
			if (!isObject(b.walk) || !Array.isArray(b.walk.steps)) return false;
			return b.walk.steps.every(
				(s) => isObject(s) && typeof s.rank === 'number' && isObject(s.verdict)
			);
		};
		let read = 0;
		let withSteps = 0;
		await fc.assert(
			fc.asyncProperty(body, async (body) => {
				const state = await readHeroWalk(async () => body as HeroWalkView);
				if (readable(body)) {
					read += 1;
					if ((body as HeroWalkView).walk !== null) withSteps += 1;
					expect(state).toEqual({ kind: 'read', view: body });
				} else expect(state).toEqual({ kind: 'failed' });
			}),
			{ numRuns: 300 }
		);
		expect(read, 'the property reached answers it reads').toBeGreaterThan(0);
		expect(withSteps, 'the property reached walks it reads').toBeGreaterThan(0);
	});
});

describe('the walk labels', () => {
	it('names every kind of art apart', () => {
		const labels = HERO_ARTS.map(artLabel);
		expect(new Set(labels).size).toBe(HERO_ARTS.length);
		expect(artLabel('banner')).toBe(m.diagnostics_hero_walk_art_banner());
		expect(artLabel('none')).toBe(m.diagnostics_hero_walk_art_none());
	});

	it('says, for a show taken, which slot it took and why, counting slots from one', () => {
		const reasons = HERO_TAKEN_BECAUSE.map((because) =>
			outcomeLabel({ kind: 'taken', slot: 0, because })
		);
		expect(new Set(reasons).size).toBe(HERO_TAKEN_BECAUSE.length);
		expect(outcomeLabel({ kind: 'taken', slot: 1, because: 'airing_art' })).toBe(
			m.diagnostics_hero_walk_taken({
				slot: 2,
				reason: m.diagnostics_hero_walk_taken_airing_art()
			})
		);
	});

	it('says, for a show skipped, why', () => {
		const reasons = HERO_SKIPPED_BECAUSE.map((because) =>
			outcomeLabel({ kind: 'skipped', because })
		);
		expect(new Set(reasons).size).toBe(HERO_SKIPPED_BECAUSE.length);
		expect(outcomeLabel({ kind: 'skipped', because: 'not_airing' })).toBe(
			m.diagnostics_hero_walk_skipped({ reason: m.diagnostics_hero_walk_skipped_not_airing() })
		);
	});

	it('names art and a reason it does not know as the backend named them', () => {
		// Values outside the contract: shown as sent, as an unknown
		// origin or status is, rather than thrown on from the template.
		expect(artLabel('poster' as HeroArt)).toBe('poster');
		expect(
			outcomeLabel({ kind: 'taken', slot: 0, because: 'luck' } as unknown as HeroVerdict)
		).toBe(m.diagnostics_hero_walk_taken({ slot: 1, reason: 'luck' }));
		expect(outcomeLabel({ kind: 'skipped', because: 'too_long' } as unknown as HeroVerdict)).toBe(
			m.diagnostics_hero_walk_skipped({ reason: 'too_long' })
		);
		fc.assert(
			fc.property(fc.string(), fc.constantFrom('taken', 'skipped'), (word, kind) => {
				expect(typeof artLabel(word as HeroArt)).toBe('string');
				const verdict = { kind, slot: 0, because: word } as unknown as HeroVerdict;
				expect(typeof outcomeLabel(verdict)).toBe('string');
			})
		);
	});

	it('names where the flags came from, and an origin it does not know as it is', () => {
		const known = ['file', 'cache', 'defaults', 'test', 'pending'].map(originLabel);
		expect(new Set(known).size).toBe(5);
		expect(originLabel('defaults')).toBe(m.diagnostics_hero_walk_origin_defaults());
		expect(originLabel('something-new')).toBe('something-new');
	});

	it('says airing for an airing show, and names the status Kitsu gave otherwise', () => {
		const step = (status: string | null, airing: boolean) =>
			({ status, airing }) as Pick<HeroWalkStep, 'status' | 'airing'>;
		expect(statusLabel(step('current', true))).toBe(m.diagnostics_hero_walk_status_airing());
		expect(statusLabel(step('finished', false))).toBe(m.diagnostics_hero_walk_status_finished());
		expect(statusLabel(step('upcoming', false))).toBe(m.diagnostics_hero_walk_status_upcoming());
		expect(statusLabel(step('unreleased', false))).toBe(
			m.diagnostics_hero_walk_status_unreleased()
		);
		expect(statusLabel(step('tba', false))).toBe(m.diagnostics_hero_walk_status_tba());
		// A status Kitsu adds later is shown as Kitsu names it.
		expect(statusLabel(step('hiatus', false))).toBe('hiatus');
		expect(statusLabel(step(null, false))).toBe(m.diagnostics_hero_walk_status_unknown());
	});
});
