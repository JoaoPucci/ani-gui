// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdBox } from './jump-box';

let box: HTMLInputElement;
let button: HTMLButtonElement;
let elsewhere: HTMLButtonElement;

beforeEach(() => {
	box = Object.assign(document.createElement('input'), { type: 'number', max: '48' });
	button = document.createElement('button');
	elsewhere = document.createElement('button');
	document.body.append(box, button, elsewhere);
});
afterEach(() => document.body.replaceChildren());

describe('holdBox', () => {
	it('says why the box refuses to a viewer who waits', () => {
		box.value = '70';
		button.focus();
		const says = vi.spyOn(box, 'reportValidity');
		const goes = holdBox(box);
		expect(document.activeElement).toBe(box);
		expect(goes()).toBe(false);
		expect(says).toHaveBeenCalledOnce();
	});

	it('refuses quietly once the viewer is elsewhere', () => {
		box.value = '70';
		const says = vi.spyOn(box, 'reportValidity');
		const goes = holdBox(box);
		elsewhere.focus();
		expect(goes()).toBe(false);
		expect(says).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(elsewhere);
	});

	it('goes by the limits as they are once the look is over', () => {
		box.value = '70';
		const goes = holdBox(box);
		box.max = '100';
		expect(goes()).toBe(true);
	});

	it('lets out a viewer who came by the button, and no other', () => {
		box.value = '5';
		button.focus();
		expect(holdBox(box)()).toBe(true);
		expect(document.activeElement).not.toBe(box);
		box.focus();
		expect(holdBox(box)()).toBe(true);
		expect(document.activeElement).toBe(box);
	});
});
