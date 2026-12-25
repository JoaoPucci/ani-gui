// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import { JumpLook } from './jump-look';
import { pressJump, type JumpPress } from './jump-press';
import type { PagerList } from './listed-reach';

const KITSU = 20;
const flushed = async () => {
	for (let i = 0; i < 80; i++) await Promise.resolve();
};

let box: HTMLInputElement;
let form: HTMLFormElement;
beforeEach(() => {
	form = document.createElement('form');
	box = Object.assign(document.createElement('input'), { type: 'number', max: '48' });
	form.append(box);
	document.body.append(form);
});
afterEach(() => {
	form.remove();
	vi.restoreAllMocks();
});

/** A page whose list holds `listed`, its first twenty read, with the
 *  box's limit at the last episode known. */
function page(listed: number) {
	const rows = (p: number) =>
		Array.from({ length: listed }, (_, i) => i + 1)
			.slice((p - 1) * KITSU, p * KITSU)
			.map((n) => ({ number: n, relative_number: null }));
	const read = new Map([[1, rows(1)]]);
	const list = (): PagerList => ({ read, cap: 48, out: null, pageSize: 12, kitsuPageSize: KITSU });
	const out: { page: number; land: () => void }[] = [];
	const look = new JumpLook(
		list,
		(p) =>
			new Promise<void>((resolve) =>
				out.push({
					page: p,
					land: () => {
						read.set(p, rows(p));
						box.max = String(listed);
						resolve();
					}
				})
			)
	);
	const turned: number[] = [];
	const looking: boolean[] = [];
	const jump = (text: string, over: Partial<JumpPress> = {}) => {
		box.value = text;
		return pressJump({
			box,
			text,
			lastSeen: 48,
			look,
			setLooking: (on) => looking.push(on),
			drawn: async () => {},
			turnTo: (n) => turned.push(n),
			...over
		});
	};
	return { out, look, turned, looking, jump };
}

describe('pressJump', () => {
	it('turns at once to an episode the page knows of', () => {
		const { out, turned, looking, jump } = page(100);
		void jump('30');
		expect(turned).toEqual([30]);
		expect(looking).toEqual([]);
		expect(out).toEqual([]);
	});

	it('looks for one past those first, the button held meanwhile', async () => {
		const { out, turned, looking, jump } = page(100);
		const over = jump('70');
		await flushed();
		expect(looking).toEqual([true]);
		expect(turned).toEqual([]);
		out[0].land();
		await over;
		expect(looking).toEqual([true, false]);
		expect(turned).toEqual([70]);
	});

	it.each(['', '70.5', '0', '99999'])('turns nowhere for %j', async (text) => {
		const { out, turned, jump } = page(100);
		await jump(text);
		expect(out).toEqual([]);
		expect(turned).toEqual([]);
	});

	it('does nothing more for a look another number typed dropped', async () => {
		const { out, look, turned, looking, jump } = page(100);
		void jump('70');
		await flushed();
		look.end();
		void jump('30');
		out[0].land();
		await flushed();
		expect(turned).toEqual([30]);
		expect(looking).toEqual([true]);
	});

	describe('a look that never answers', () => {
		beforeEach(() => void vi.useFakeTimers());
		afterEach(() => void vi.useRealTimers());

		it('goes by what is known past the bound, and asks for no more', async () => {
			const { out, look, turned, looking, jump } = page(100);
			const reports = vi.spyOn(box, 'reportValidity');
			void jump('70');
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1);
			expect(looking).toEqual([true]);
			await vi.advanceTimersByTimeAsync(1);
			expect(looking).toEqual([true, false]);
			expect(look.signal.aborted).toBe(true);
			expect(reports).toHaveBeenCalledOnce();
			// The read lands after all: the jump is over.
			out[0].land();
			await vi.advanceTimersByTimeAsync(0);
			expect(turned).toEqual([]);
			expect(out).toHaveLength(1);
		});

		it('leaves the look that took over alone', async () => {
			const { out, turned, looking, jump } = page(100);
			const reports = vi.spyOn(box, 'reportValidity');
			void jump('70');
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1000);
			void jump('90');
			await vi.advanceTimersByTimeAsync(2000);
			expect(looking).toEqual([true, true]);
			expect(reports).not.toHaveBeenCalled();
			for (const read of out) read.land();
			await vi.advanceTimersByTimeAsync(0);
			expect(looking).toEqual([true, true, false]);
			expect(turned).toEqual([90]);
		});
	});

	describe('a step that throws', () => {
		const boom = new Error('broken');
		let logged: ReturnType<typeof vi.spyOn>;
		beforeEach(() => {
			logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		});

		it('goes by what is known where the look throws, once a dropped one was before it', async () => {
			const { turned, looking, jump } = page(100);
			const look = new JumpLook(() => {
				throw boom;
			}, vi.fn());
			look.end();
			const reports = vi.spyOn(box, 'reportValidity');
			await expect(jump('70', { look })).resolves.toBeUndefined();
			expect(looking).toEqual([true, false]);
			expect(reports).toHaveBeenCalledOnce();
			expect(turned).toEqual([]);
			expect(logged).toHaveBeenCalledOnce();
			expect(logged.mock.calls[0]).toContain(boom);
		});

		it('lets the button go where the page cannot draw what was read', async () => {
			const { out, turned, looking, jump } = page(100);
			const over = jump('70', { drawn: () => Promise.reject(boom) });
			await flushed();
			out[0].land();
			await expect(over).resolves.toBeUndefined();
			expect(looking).toEqual([true, false]);
			expect(turned).toEqual([]);
			expect(logged).toHaveBeenCalledOnce();
		});

		it('leaves nothing to reject where the page cannot turn', async () => {
			const { jump } = page(100);
			const turnTo = () => {
				throw boom;
			};
			await expect(jump('30', { turnTo })).resolves.toBeUndefined();
			expect(logged).toHaveBeenCalledOnce();
		});
	});
});
