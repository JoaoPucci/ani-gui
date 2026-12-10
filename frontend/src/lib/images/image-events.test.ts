import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { imageEventAction } from './image-events';

/** An image element as far as the action reaches: Node's EventTarget. */
const image = () => new EventTarget();
const raise = (img: EventTarget, type: string) => img.dispatchEvent(new Event(type));

function recorder<T>(type: 'load' | 'error') {
	const reports: [T, EventTarget][] = [];
	const action = imageEventAction<T, EventTarget>(type, (value, img) => reports.push([value, img]));
	return { action, reports };
}

describe('imageEventAction', () => {
	it('reports the value it was given, and the element, when the element raises its event', () => {
		const { action, reports } = recorder<string>('error');
		const img = image();
		action(img, 'https://a/poster.jpg');
		raise(img, 'error');
		expect(reports).toEqual([['https://a/poster.jpg', img]]);
	});

	it('reports each time the element raises it', () => {
		const { action, reports } = recorder<string>('load');
		const img = image();
		action(img, 'x');
		raise(img, 'load');
		raise(img, 'load');
		expect(reports.map(([v]) => v)).toEqual(['x', 'x']);
	});

	it('does not report the other event', () => {
		const failed = recorder<string>('error');
		const loaded = recorder<string>('load');
		const img = image();
		failed.action(img, 'x');
		loaded.action(img, 'y');
		raise(img, 'load');
		expect(failed.reports).toEqual([]);
		expect(loaded.reports.map(([v]) => v)).toEqual(['y']);
	});

	it('reports the value of its latest update', () => {
		const { action, reports } = recorder<string>('error');
		const img = image();
		const handle = action(img, 'medium');
		handle.update('large');
		raise(img, 'error');
		expect(reports.map(([v]) => v)).toEqual(['large']);
	});

	it.each([
		['null', null],
		['undefined', undefined],
		['an empty value', '']
	])('reports nothing for %s', (_what, value) => {
		const { action, reports } = recorder<string>('error');
		const img = image();
		const handle = action(img, value);
		raise(img, 'error');
		handle.update('x');
		handle.update(value);
		raise(img, 'error');
		expect(reports).toEqual([]);
	});

	it('reports nothing the element raises once it is taken down', () => {
		const { action, reports } = recorder<string>('error');
		const img = image();
		const handle = action(img, 'x');
		handle.destroy();
		raise(img, 'error');
		handle.update('y');
		raise(img, 'error');
		expect(reports).toEqual([]);
	});

	it('reports what the element was last drawn for, until it is taken down', () => {
		type Step =
			| { kind: 'update'; value: string | null }
			| { kind: 'raise'; type: 'load' | 'error' }
			| { kind: 'destroy' };
		const value = fc.oneof(fc.constant(null), fc.constant(''), fc.string({ minLength: 1 }));
		const step: fc.Arbitrary<Step> = fc.oneof(
			value.map((v) => ({ kind: 'update' as const, value: v })),
			fc
				.constantFrom('load' as const, 'error' as const)
				.map((t) => ({ kind: 'raise' as const, type: t })),
			fc.constant({ kind: 'destroy' as const })
		);
		fc.assert(
			fc.property(value, fc.array(step, { maxLength: 30 }), (first, steps) => {
				const { action, reports } = recorder<string>('error');
				const img = image();
				const handle = action(img, first);
				// The model: the value last given, while the element is up.
				let drawn: string | null = first;
				let up = true;
				const expected: string[] = [];
				for (const s of steps) {
					if (s.kind === 'update') {
						handle.update(s.value);
						drawn = s.value;
					} else if (s.kind === 'raise') {
						raise(img, s.type);
						if (up && s.type === 'error' && drawn) expected.push(drawn);
					} else if (up) {
						handle.destroy();
						up = false;
					}
				}
				expect(reports.map(([v]) => v)).toEqual(expected);
			})
		);
	});
});
