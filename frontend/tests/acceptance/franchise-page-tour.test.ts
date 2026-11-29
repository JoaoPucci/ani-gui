// Acceptance: the franchise page's tour, the short sequence 0.19.0
// offers after an update. The first time a franchise page settles on
// screen, its heading, then the order note, then the first row are lit
// in turn, with Next and Back, "Step n of 3", and Done on the last;
// Done, Skip or Escape end it as seen, and it does not come back. A
// first-ever install never sees it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setRouteId } from './page-state.svelte';
import { answerResponse, type ScenarioInputs } from './watch-order-answers';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

import FranchisePage from '../../src/routes/anime/[id]/franchise/+page.svelte';
import OnboardHost from '../../src/lib/onboarding/OnboardHost.svelte';
import { __resetOnboardingForTests } from '../../src/lib/onboarding/tips.svelte';
import { isModalOpen } from '../../src/lib/components/modal-layer';
import {
	__resetApiBaseForTests,
	type Franchise,
	type FranchiseEntry,
	type OnboardingView
} from '../../src/lib/api';

const KITSU_ID = '42';

const entry = (
	id: string,
	title: string,
	subtype: string,
	start: string,
	episodes = 12
): FranchiseEntry => ({
	id,
	title,
	subtype,
	start,
	episodes,
	status: 'finished',
	poster: null,
	cover: null
});

// Link order: Origins → Saga → Second Arc → Final Arc. Origins came
// out after Second Arc, so release order puts it third.
const ORIGINS = entry('5', 'Saga: Origins (OVA)', 'OVA', '2013-04-01', 2);
const SAGA = entry('10', 'Saga', 'TV', '2010-01-01');
const SECOND = entry('42', 'Saga: Second Arc', 'TV', '2012-01-01');
const FINAL = entry('50', 'Saga: Final Arc', 'TV', '2014-01-01');
const REMAKE = entry('70', 'Saga (2020)', 'TV', '2020-01-01', 24);
const FILM = entry('60', 'Saga: The Movie', 'movie', '2015-01-01', 1);
const SIDE = entry('80', 'Saga: Beach Episode', 'special', '2012-08-01', 1);
const RECAP = entry('90', 'Saga: Recap', 'special', '2013-01-01', 1);

const FRANCHISE: Franchise = {
	anchor: KITSU_ID,
	// The walk names it after its first series by start.
	name: 'Saga',
	name_from: '10',
	entries: [ORIGINS, SAGA, SECOND, FINAL],
	links: [
		['10', '42'],
		['42', '50'],
		['5', '10']
	],
	versions: [REMAKE],
	films: [FILM],
	sides: [SIDE],
	recaps: [RECAP],
	parents: {},
	complete: true
};

/** Every place the IntersectionObserver is asked about is on screen. */
class OnScreenIO {
	constructor(private readonly cb: IntersectionObserverCallback) {}
	observe(el: Element) {
		const entry = {
			target: el,
			boundingClientRect: { top: 200, bottom: 400, width: 800, height: 200 }
		} as unknown as IntersectionObserverEntry;
		queueMicrotask(() => this.cb([entry], this as unknown as IntersectionObserver));
	}
	unobserve() {}
	disconnect() {}
}
class MeasuredRO {
	constructor(private readonly cb: ResizeObserverCallback) {}
	observe() {
		queueMicrotask(() => this.cb([], this as unknown as ResizeObserver));
	}
	unobserve() {}
	disconnect() {}
}

let target: HTMLElement;
let apps: ReturnType<typeof mount>[] = [];
let seen: string[];
let pending = true;
const PLACE_TOPS: Record<string, number> = {
	'franchise-masthead': 100,
	'franchise-order': 220,
	'franchise-row': 340
};

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetOnboardingForTests();
	setParams({ id: KITSU_ID });
	setRouteId('/anime/[id]/franchise');
	vi.stubGlobal('IntersectionObserver', OnScreenIO);
	vi.stubGlobal('ResizeObserver', MeasuredRO);
	// Each place stands at its own height, so the lit frame moves as the
	// steps do (happy-dom lays nothing out).
	const real = Element.prototype.getBoundingClientRect;
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
		const at = PLACE_TOPS[this.getAttribute('data-onboard') ?? ''];
		return at === undefined ? real.call(this) : new DOMRect(40, at, 600, 80);
	});
	seen = [];
	pending = true;
	server.use(
		http.get(`${API_BASE}/api/onboarding`, () =>
			HttpResponse.json<OnboardingView>({
				version: '0.19.0',
				tips: [
					{
						id: 'franchise-page',
						kind: 'sequence',
						surface: 'franchise',
						moment: 'arrive',
						since: '0.19.0',
						places: ['franchise-masthead', 'franchise-order', 'franchise-row'],
						how_to: null,
						pending
					}
				]
			})
		),
		http.post(`${API_BASE}/api/onboarding/seen`, async ({ request }) => {
			seen.push(((await request.json()) as { id: string }).id);
			return new HttpResponse(null, { status: 204 });
		}),
		http.post(`${API_BASE}/api/watch-order/${KITSU_ID}/franchise`, () => {
			const inputs: ScenarioInputs = {
				route: 'franchise',
				id: KITSU_ID,
				order: 'linked',
				franchise: FRANCHISE,
				resumes: {}
			};
			return answerResponse('franchise-page', inputs);
		})
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const a of apps) unmount(a);
	apps = [];
	target.remove();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	setRouteId(null);
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}`);
}

const balloon = () => document.querySelector<HTMLElement>('[data-testid="onboarding-balloon"]');
const action = (label: string) =>
	[...(balloon()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label) ??
	null;

async function shown() {
	await until(() => balloon()?.style.visibility === 'visible', 'the balloon');
}

const lit = () =>
	document.querySelector('[data-testid="onboarding-scrim"] .frame')?.getAttribute('style') ?? null;
/** The lit frame's top, from its translate. */
const litY = () => {
	const at = /translate:\s*[-\d.]+px\s+([-\d.]+)px/.exec(lit() ?? '');
	return at ? Number(at[1]) : null;
};

describe('the franchise page’s tour', () => {
	it('lights the heading, the order note and the first row in turn, and Done ends it seen', async () => {
		apps.push(mount(FranchisePage, { target }));
		apps.push(mount(OnboardHost, { target }));
		await shown();
		const marked = target.querySelectorAll('[data-onboard="franchise-row"]');
		expect(marked).toHaveLength(1);
		// The first row the main story shows, in linked order.
		expect(marked[0]).toBe(target.querySelector('.main-story li'));
		expect(marked[0].textContent).toContain(ORIGINS.title);
		expect(balloon()!.textContent).toContain(m.onboarding_new());
		expect(balloon()!.textContent).toContain('0.19.0');
		expect(balloon()!.textContent).toContain(m.onboarding_franchise_page_1_title());
		expect(balloon()!.textContent).toContain(m.onboarding_step_aria({ n: '1', total: '3' }));
		await until(() => litY() !== null, 'the heading lit');
		const atHeading = litY()!;
		action(m.onboarding_next())!.click();
		await until(
			() => balloon()?.textContent?.includes(m.onboarding_franchise_page_2_title()) ?? false,
			'step 2'
		);
		// The places stand top to bottom, so each step lights lower.
		await until(() => (litY() ?? 0) > atHeading, 'the order note lit');
		const atNote = litY()!;
		action(m.onboarding_next())!.click();
		await until(
			() => balloon()?.textContent?.includes(m.onboarding_franchise_page_3_title()) ?? false,
			'step 3'
		);
		await until(() => (litY() ?? 0) > atNote, 'the first row lit');
		expect(litY()! - atNote).toBe(PLACE_TOPS['franchise-row'] - PLACE_TOPS['franchise-order']);
		expect(atNote - atHeading).toBe(
			PLACE_TOPS['franchise-order'] - PLACE_TOPS['franchise-masthead']
		);
		action(m.onboarding_done())!.click();
		await until(() => balloon() === null, 'closed');
		await until(() => seen.length === 1, 'the close sent');
		expect(seen).toEqual(['franchise-page']);
		await new Promise((r) => setTimeout(r, 900));
		expect(balloon()).toBeNull();
	});

	it('Skip ends it seen from the first step', async () => {
		apps.push(mount(FranchisePage, { target }));
		apps.push(mount(OnboardHost, { target }));
		await shown();
		action(m.onboarding_skip())!.click();
		await until(() => seen.length === 1, 'the close sent');
		expect(seen).toEqual(['franchise-page']);
	});

	it('Escape ends it seen', async () => {
		apps.push(mount(FranchisePage, { target }));
		apps.push(mount(OnboardHost, { target }));
		await shown();
		document.activeElement!.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		await until(() => seen.length === 1, 'the close sent');
		expect(seen).toEqual(['franchise-page']);
		expect(balloon()).toBeNull();
	});

	it('a first-ever install never sees it', async () => {
		pending = false;
		apps.push(mount(FranchisePage, { target }));
		apps.push(mount(OnboardHost, { target }));
		await until(() => target.querySelector('[data-onboard="franchise-row"]') !== null, 'the rows');
		await new Promise((r) => setTimeout(r, 900));
		expect(balloon()).toBeNull();
		expect(isModalOpen()).toBe(false);
		expect(lit()).toBeNull();
	});
});
