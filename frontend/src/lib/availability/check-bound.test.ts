import { describe, expect, it } from 'vitest';
import { CHECK_BOUND_MS } from './check-bound';

describe('CHECK_BOUND_MS', () => {
	it("is the backend's deadline for a check, a minute, and ten seconds past it", () => {
		// Ten seconds cover the three the backend may wait for the
		// launch's flags before its deadline starts, the second its own
		// test allows past that deadline, and the trip back.
		expect(CHECK_BOUND_MS).toBe(60_000 + 10_000);
	});
});
