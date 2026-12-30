/**
 * A test counts as ended once its teardown has begun, whatever its
 * status says (policy-guard.ts tornDown). A worker that stops on an
 * unhandled error fails the running test and tears it down while its
 * body goes on, with a status that reads 'failed', as a soft
 * assertion's does; a stalled launch that body is abandoning is then not
 * made again (launch.ts, lib/cold-launch.cjs relaunchRefusal), since
 * nothing would stop the app and what the test set up may be gone.
 *
 * The tests run in order, and the second reads the first's test info
 * once the first has been torn down. Neither launches the app.
 */
import type { TestInfo } from '@playwright/test';
import { expect, test, tornDown } from './policy-guard';

test.describe.configure({ mode: 'serial' });

let earlier: TestInfo | undefined;

test('a test still running has not been torn down', () => {
	earlier = test.info();
	expect(tornDown(earlier)).toBe(false);
});

test('a test whose teardown has run has been torn down', () => {
	expect(earlier, 'the test before this one ran first').toBeDefined();
	expect(earlier !== undefined && tornDown(earlier)).toBe(true);
	expect(tornDown(test.info())).toBe(false);
});
