// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchBox } from './jump-box';

let box: HTMLInputElement;
let button: HTMLButtonElement;
let elsewhere: HTMLButtonElement;
let look: AbortController;

const press = (on: Element) => on.dispatchEvent(new Event('pointerdown', { bubbles: true }));
const key = (on: Element, init: KeyboardEventInit = {}) =>
	on.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, ...init }));

beforeEach(() => {
	const form = document.createElement('form');
	box = Object.assign(document.createElement('input'), { type: 'number', max: '48' });
	button = document.createElement('button');
	form.append(box, button);
	elsewhere = document.createElement('button');
	document.body.append(form, elsewhere);
	box.value = '70';
	look = new AbortController();
});
afterEach(() => {
	look.abort();
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

describe('watchBox', () => {
	it.each([
		['who waits', () => {}, true],
		['who presses the button again', () => press(button), true],
		['who still holds the key that sent it', () => key(document.body, { repeat: true }), true],
		['who presses something else', () => press(elsewhere), false],
		['who uses the page’s keys', () => key(document.body), false],
		['who tabs on from the box', () => elsewhere.focus(), false],
		[
			'who scrolled the box away',
			() => vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -200, 80, 30)),
			false
		]
	])('refuses to a viewer %s, saying why or not', (_who, does, says) => {
		const reports = vi.spyOn(box, 'reportValidity');
		const takes = watchBox(box, look.signal);
		does();
		expect(takes()).toBe(false);
		expect(reports).toHaveBeenCalledTimes(says ? 1 : 0);
	});

	it('goes by the limits as they are once the look is done', () => {
		const takes = watchBox(box, look.signal);
		box.max = '100';
		expect(takes()).toBe(true);
	});

	it.each([
		['done', (takes: () => boolean) => takes()],
		['dropped', () => look.abort()]
	])('watches no longer once the look is %s', (_how, ends) => {
		const reports = vi.spyOn(box, 'reportValidity');
		const takes = watchBox(box, look.signal);
		ends(takes);
		reports.mockClear();
		press(elsewhere);
		takes();
		expect(reports).toHaveBeenCalledOnce();
	});
});
