// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
});
