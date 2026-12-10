// Acceptance: what the player's start veil and the franchise poster
// fan do with an image that loads or fails.
//
//   - The start veil draws the episode's still behind its loader, and
//     fades it in once it has loaded. A still that fails gives the
//     backdrop to the show's poster, drawn as a poster; a poster that
//     fails too leaves the plain field.
//   - The fan draws a poster that fails as a blank frame, not as an
//     empty card.
//
// Each component is mounted and its effects run (`flushSync`) before
// an image answers: a browser raises an image's load or error as a
// task, after the effects `mount` leaves to a microtask, and both
// components listen from an action ($lib/images/image-events).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

import { API_BASE } from './setup';
import { __resetApiBaseForTests } from '../../src/lib/api';
import StartVeil from '../../src/lib/play/StartVeil.svelte';
import PosterFan from '../../src/lib/watch-order/PosterFan.svelte';
import type { StackCard } from '../../src/lib/watch-order/stack-fan';
import type { WatchEntry } from '../../src/lib/watch-order/types';

const STILL = 'http://127.0.0.1:9/api/image?url=still.jpg';
const POSTER = 'http://127.0.0.1:9/api/image?url=poster.jpg';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

function raise(img: HTMLImageElement, type: 'load' | 'error') {
	img.dispatchEvent(new Event(type));
	flushSync();
}

describe('the start veil backdrop', () => {
	function veil(still: string | null, poster: string | null) {
		app = mount(StartVeil, {
			target,
			props: {
				look: 'still',
				mode: 'start',
				still,
				poster,
				episode: 3,
				episodeTitle: null,
				showTitle: null,
				resumeAt: null,
				fullscreen: false
			}
		});
		flushSync();
	}
	const backdrop = () => target.querySelector<HTMLImageElement>('.start-veil .backdrop img');

	it('fades the still in once it has loaded', () => {
		veil(STILL, POSTER);
		const img = backdrop()!;
		expect(img.getAttribute('src')).toBe(STILL);
		expect(img.classList.contains('loaded')).toBe(false);
		raise(img, 'load');
		expect(backdrop()!.classList.contains('loaded')).toBe(true);
	});

	it('gives the backdrop to the poster when the still fails, drawn as a poster', () => {
		veil(STILL, POSTER);
		raise(backdrop()!, 'error');
		const img = backdrop()!;
		expect(img.getAttribute('src')).toBe(POSTER);
		expect(img.classList.contains('poster')).toBe(true);
		expect(img.classList.contains('loaded')).toBe(false);
		raise(img, 'load');
		expect(backdrop()!.classList.contains('loaded')).toBe(true);
	});

	it('leaves the plain field when the poster fails too', () => {
		veil(STILL, POSTER);
		raise(backdrop()!, 'error');
		raise(backdrop()!, 'error');
		expect(backdrop()).toBeNull();
		expect(target.querySelector('.start-veil .backdrop')?.classList.contains('field')).toBe(true);
	});
});

describe('the franchise poster fan', () => {
	function entry(id: string): WatchEntry {
		return {
			id,
			title: `Show ${id}`,
			subtype: 'TV',
			start: null,
			episodes: 12,
			status: 'finished',
			poster: `https://media.kitsu.app/anime/poster_images/${id}/medium.jpg`,
			cover: null
		};
	}
	const cards: StackCard[] = ['1', '2', '3'].map((id) => ({ kind: 'poster', entry: entry(id) }));
	const fanCards = () => [...target.querySelectorAll<HTMLElement>('.fan-card')];

	it('draws a poster that fails as a blank frame, and keeps the others', () => {
		app = mount(PosterFan, { target, props: { cards, total: null } });
		flushSync();
		expect(fanCards().map((c) => c.querySelector('img') !== null)).toEqual([true, true, true]);

		raise(fanCards()[1].querySelector('img')!, 'error');

		expect(fanCards().map((c) => c.querySelector('img') !== null)).toEqual([true, false, true]);
		expect(fanCards().map((c) => c.classList.contains('blank'))).toEqual([false, true, false]);
	});
});
