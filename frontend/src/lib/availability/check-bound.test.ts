import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECK_BOUND_MS } from './check-bound';

// The backend publishes the minute a walk is given and the wait for
// the launch's flags before it in its wire contract (built from its own
// constants and held to them by `cargo test`), so the bound is held to
// the backend's values, not to a copy of them.
const { PLAY_DEADLINE_MS, FLAGS_SETTLE_LIMIT_MS } = JSON.parse(
	readFileSync(new URL('../../../../backend/wire-contract.json', import.meta.url), 'utf-8')
).constants as { PLAY_DEADLINE_MS: number; FLAGS_SETTLE_LIMIT_MS: number };

describe('CHECK_BOUND_MS', () => {
	it("is ten seconds past the backend's minute, and moves with it", () => {
		expect(CHECK_BOUND_MS).toBe(PLAY_DEADLINE_MS + 10_000);
	});

	it('outlasts the wait for the flags before the minute, the second past it the backend allows, and the trip back', () => {
		const pastTheDeadline = 1_000;
		const tripBack = 1_000;
		expect(CHECK_BOUND_MS).toBeGreaterThan(
			FLAGS_SETTLE_LIMIT_MS + PLAY_DEADLINE_MS + pastTheDeadline + tripBack
		);
	});
});
