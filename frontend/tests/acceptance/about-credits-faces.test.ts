// Acceptance: the About page credits the typefaces the app ships, beside
// the loading animation, under the assets heading: each by its own name,
// linked to its project, with its licence, a line on what it draws and
// who made it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';
import fs from 'node:fs';
import path from 'node:path';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';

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

import AboutPage from '../../src/routes/about/+page.svelte';
import { __resetApiBaseForTests, type OnboardingView } from '../../src/lib/api';
import { __resetOnboardingForTests } from '../../src/lib/onboarding/tips.svelte';
import { m } from '../../src/lib/paraglide/messages';

/** The English About messages the page renders in here (the source
 *  the catalogue is compiled from). */
const EN = JSON.parse(
	fs.readFileSync(path.resolve(__dirname, '../../messages/en/about.json'), 'utf8')
) as Record<string, string>;

/** The faces the app ships, as the page is to credit them. */
const FACES = [
	{
		name: 'Fraunces',
		note: 'font_fraunces',
		url: 'https://github.com/undercasetype/Fraunces',
		author: 'Undercase Type'
	},
	{
		name: 'Inter',
		note: 'font_inter',
		url: 'https://github.com/rsms/inter',
		author: 'Rasmus Andersson'
	},
	{
		name: 'IBM Plex Mono',
		note: 'font_plex_mono',
		url: 'https://github.com/IBM/plex',
		author: 'IBM'
	},
	{
		name: 'Literata',
		note: 'font_literata',
		url: 'https://github.com/googlefonts/literata',
		author: 'TypeTogether'
	}
];

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetOnboardingForTests();
	server.use(
		http.get(`${API_BASE}/api/onboarding`, () =>
			HttpResponse.json<OnboardingView>({ version: '0.19.0', tips: [] })
		)
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

async function settle() {
	for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));
}

/** The assets section: the one headed by the assets title. */
function assets(): HTMLElement {
	const heading = [...target.querySelectorAll('h2')].find((h) =>
		h.textContent?.includes(m.about_section_assets_title())
	);
	expect(heading, 'the assets section').toBeTruthy();
	return heading!.closest('section')!;
}

describe('the About page credits the typefaces', () => {
	it('heads the assets with a line that names fonts among them', async () => {
		app = mount(AboutPage, { target });
		await settle();
		expect(assets().querySelector('h2')?.textContent).toContain(EN.section_assets_hint);
		expect(EN.section_assets_hint).toBe('Animations, illustrations and fonts');
	});

	it('credits each face by name, linked, with its licence, what it draws and who made it', async () => {
		app = mount(AboutPage, { target });
		await settle();
		const items = [...assets().querySelectorAll('li')];
		for (const face of FACES) {
			const item = items.find((li) => li.querySelector('a')?.textContent?.trim() === face.name);
			expect(item, `a credit for ${face.name}`).toBeTruthy();
			expect(item!.querySelector('a')?.getAttribute('href')).toBe(face.url);
			expect(item!.textContent).toContain('OFL-1.1');
			const note = EN[`asset_note_${face.note}`];
			expect(note, `asset_note_${face.note}`).toBeTruthy();
			expect(item!.textContent).toContain(note);
			expect(item!.textContent).toContain(`— ${face.author}`);
		}
		// The loading animation keeps its credit beside them.
		expect(assets().textContent).toContain(m.about_asset_name_lottie_loading());
	});
});
