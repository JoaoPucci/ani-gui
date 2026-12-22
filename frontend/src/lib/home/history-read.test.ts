import { describe, expect, it, vi } from 'vitest';
import {
	createHistoryRead,
	createLandingGrace,
	focusOnceDrawn,
	LANDING_GRACE_MS,
	retrySaid,
	type HistoryReadDeps
} from './history-read';

/** A read the test answers by hand. */
function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setup(reads: Promise<string[]>[]) {
	const seen = { landed: [] as string[][], failed: [] as unknown[], broken: [] as unknown[] };
	const busy: boolean[] = [];
	const read = vi.fn(() => reads.shift() ?? Promise.reject(new Error('no read left')));
	const deps: HistoryReadDeps<string[]> = {
		read,
		land: (rows) => seen.landed.push(rows),
		fail: (e) => seen.failed.push(e),
		broken: (e) => seen.broken.push(e),
		busy: (on) => busy.push(on)
	};
	return { run: createHistoryRead(deps), deps, read, seen, busy };
}

describe('createHistoryRead', () => {
	it('lands what the read found, busy while it is out', async () => {
		const t = setup([Promise.resolve(['h1'])]);
		await t.run();
		expect(t.seen.landed).toEqual([['h1']]);
		expect(t.seen.failed).toEqual([]);
		expect(t.busy).toEqual([true, false]);
	});

	it('says a read that failed, and lands nothing', async () => {
		const refused = new Error('error.io.generic');
		const t = setup([Promise.reject(refused)]);
		await t.run();
		expect(t.seen.failed).toEqual([refused]);
		expect(t.seen.landed).toEqual([]);
		expect(t.busy).toEqual([true, false]);
	});

	it('reads again after a failure, and lands what that read found', async () => {
		const t = setup([Promise.reject(new Error('refused')), Promise.resolve(['h1'])]);
		await t.run();
		await t.run();
		expect(t.read).toHaveBeenCalledTimes(2);
		expect(t.seen.landed).toEqual([['h1']]);
	});

	it('starts no second read while one is out', async () => {
		const first = deferred<string[]>();
		const t = setup([first.promise]);
		const one = t.run();
		const two = t.run();
		first.resolve(['h1']);
		await Promise.all([one, two]);
		expect(t.read).toHaveBeenCalledTimes(1);
		expect(t.seen.landed).toEqual([['h1']]);
	});

	it('reads nothing more once a read has landed', async () => {
		const t = setup([Promise.resolve(['h1'])]);
		await t.run();
		await t.run();
		expect(t.read).toHaveBeenCalledTimes(1);
	});

	it('logs a landing that throws once, hands it on, and still ends', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the landing threw');
		const t = setup([Promise.resolve(['h1'])]);
		t.deps.land = () => {
			throw thrown;
		};
		const run = createHistoryRead(t.deps);
		await run();
		expect(t.seen.broken).toEqual([thrown]);
		expect(t.seen.failed).toEqual([]);
		expect(t.busy).toEqual([true, false]);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		logged.mockRestore();
	});

	it('says when a Try again starts and how it ended, and nothing of the first read', async () => {
		const said: string[] = [];
		const t = setup([
			Promise.reject(new Error('refused')),
			Promise.reject(new Error('refused again')),
			Promise.resolve(['h1'])
		]);
		t.deps.retrying = () => said.push('reading');
		t.deps.retried = (outcome) => said.push(outcome);
		const run = createHistoryRead(t.deps);
		await run();
		expect(said).toEqual([]);
		await run({ retry: true });
		expect(said).toEqual(['reading', 'failed']);
		await run({ retry: true });
		expect(said).toEqual(['reading', 'failed', 'reading', 'landed']);
	});

	it('says a Try again whose landing threw, so its start is not left said', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const said: string[] = [];
		const t = setup([Promise.reject(new Error('refused')), Promise.resolve(['h1'])]);
		t.deps.land = () => {
			throw new Error('the landing threw');
		};
		t.deps.retrying = () => said.push('reading');
		t.deps.retried = (outcome) => said.push(outcome);
		const run = createHistoryRead(t.deps);
		await run();
		await run({ retry: true });
		expect(said).toEqual(['reading', 'broken']);
		vi.restoreAllMocks();
	});
});

describe('retrySaid', () => {
	const words = { landed: () => 'loaded', failed: () => 'failed' };
	it('says the landing and the failure, and nothing for a landing that threw', () => {
		expect(retrySaid('landed', words)).toBe('loaded');
		expect(retrySaid('failed', words)).toBe('failed');
		expect(retrySaid('broken', words)).toBe('');
	});
});

describe('focusOnceDrawn', () => {
	it('focuses the element only once the page has drawn', async () => {
		const order: string[] = [];
		const el = { focus: () => order.push('focus') };
		const doc = { getElementById: (id: string) => (id === 'row' ? el : null) };
		await focusOnceDrawn('row', async () => void order.push('drawn'), doc as never);
		expect(order).toEqual(['drawn', 'focus']);
	});

	it('does nothing when the element is not there', async () => {
		const doc = { getElementById: () => null };
		await expect(focusOnceDrawn('row', async () => {}, doc as never)).resolves.toBeUndefined();
	});
});

describe('the landing grace', () => {
	it('refuses a press until a double click is over, then allows it', () => {
		let now = 1000;
		const grace = createLandingGrace(() => now);
		expect(grace.allows()).toBe(true);
		grace.landed();
		expect(grace.allows()).toBe(false);
		now += LANDING_GRACE_MS - 1;
		expect(grace.allows()).toBe(false);
		now += 1;
		expect(grace.allows()).toBe(true);
	});

	it('keeps the page clock by default', () => {
		const grace = createLandingGrace();
		expect(grace.allows()).toBe(true);
		grace.landed();
		expect(grace.allows()).toBe(false);
	});
});

describe('focusOnceDrawn, when the viewer moved on', () => {
	it('leaves focus where the viewer put it during the read', async () => {
		const moved: string[] = [];
		const row = { focus: () => moved.push('row') };
		const pressed = {} as Element;
		const body = {} as HTMLElement;
		const elsewhere = {} as Element;
		const doc = (active: Element | null) => ({
			getElementById: () => row,
			activeElement: active,
			body
		});
		await focusOnceDrawn('row', async () => {}, doc(elsewhere) as never, pressed);
		expect(moved).toEqual([]);
		await focusOnceDrawn('row', async () => {}, doc(pressed) as never, pressed);
		await focusOnceDrawn('row', async () => {}, doc(body) as never, pressed);
		await focusOnceDrawn('row', async () => {}, doc(null) as never, pressed);
		expect(moved).toEqual(['row', 'row', 'row']);
	});
});

describe('retrySaid, for a history that came back empty', () => {
	it('says nothing, since there is no row to find', () => {
		const words = { landed: () => 'loaded', failed: () => 'failed' };
		expect(retrySaid('landed', words, true)).toBe('');
		expect(retrySaid('failed', words, true)).toBe('failed');
	});
});
