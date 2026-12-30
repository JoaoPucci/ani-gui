/**
 * A cold Home's AniList requests, in the order the packaged app sends
 * them, with the video sources switched on and off.
 *
 * As soon as Home has the history, it hands the backend the Kitsu ids
 * of the Continue strip's rows (`/api/continue/warm`), and the backend
 * asks AniList for the whole strip's episode stills and banners at
 * once, a page per kind (backend/src/commands/strip_warm.rs). With the
 * switch on, it also asks which AniList media record each show's
 * MyAnimeList id — the read every card's check makes, for the whole
 * strip in one page — and that read takes AniList's spare turns: it
 * goes only once nothing else waits for the gate
 * (backend/src/meta/anilist_gate.rs). So the artwork the viewer is
 * looking at is sent first, and the grouping read after it. With the
 * switch off nothing reads the grouping, and the warm does not ask it.
 *
 * AniList is the spec's own stand-in (anilist-stand-in.ts), which
 * records every request with the read its query names and holds every
 * answer until the spec releases them, and the strip is cold-strip.ts's:
 * three shows whose mappings the cache keeps and Kitsu has no cover
 * for, so the warm asks AniList each one's stills and banner.
 *
 * - On: the grouping read is sent while the stills and banners are
 *   still unanswered, and only after every one of them was sent.
 * - Off: the stills and banners are sent, and no grouping read by the
 *   time the warm has answered and the strip is drawn. That bound is
 *   this spec's alone: a grouping read handed on later could still
 *   come, and nothing on screen marks the moment it would have. That
 *   the warm asks none with the switch off is held in the backend's
 *   own tests (strip_warm_grouping_test.rs).
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import { existsSync } from 'node:fs';
import { aniListStandIn, type AniListAsked } from '../anilist-stand-in';
import { MALS, launchColdStrip, routeColdStrip, stripDrawn, warmAnswered } from '../cold-strip';
import { packagedBinary, stopApp } from '../launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The requests of `read` about the strip's shows, in the order sent. */
const ofStrip = (asked: AniListAsked[], read: AniListAsked['read']) =>
	asked.filter((a) => a.read === read && a.ids.some((id) => MALS.includes(id)));

/** Every strip show some request of `read` asked about. */
const covered = (asked: AniListAsked[], read: AniListAsked['read']) =>
	[...new Set(ofStrip(asked, read).flatMap((a) => a.ids))]
		.filter((id) => MALS.includes(id))
		.sort((a, b) => a - b);

/** The window opened with the switch in the state the launch named. */
async function onState(page: Page, on: boolean) {
	expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({ video_sources: on });
}

test("with the switch on, a cold Home's grouping read goes to AniList only after the strip's stills and banners", async () => {
	test.setTimeout(120_000);
	const anilist = await aniListStandIn();
	const { app, page } = await launchColdStrip({ anilist: anilist.origin, on: true });
	try {
		await onState(page, true);
		const warmed = warmAnswered(page);
		await routeColdStrip(page);
		await expect
			.poll(() => anilist.asked.some((a) => a.read === 'grouping'), {
				message: 'the strip grouping read reached AniList',
				timeout: 60_000
			})
			.toBe(true);
		// The moment the grouping read came: what had been sent, and
		// what was still unanswered.
		const at = anilist.asked.map((a) => ({ ...a }));
		const first = at.findIndex((a) => a.read === 'grouping');
		const artwork = at.filter(
			(a) => (a.read === 'stills' || a.read === 'banner') && a.ids.some((id) => MALS.includes(id))
		);
		expect(covered(at, 'stills'), 'every show stills were asked first').toEqual(MALS);
		expect(covered(at, 'banner'), 'every show banner was asked first').toEqual(MALS);
		expect(
			artwork.every((a) => at.indexOf(a) < first),
			'no still or banner came after the grouping read'
		).toBe(true);
		expect(
			artwork.filter((a) => a.answered),
			'the artwork was still unanswered'
		).toEqual([]);
		// The whole strip in one page.
		expect([...at[first].ids].sort((a, b) => a - b)).toEqual(MALS);

		anilist.release();
		await warmed;
		await stripDrawn(page);
		// Nothing about the strip's artwork was asked after it either.
		const late = anilist.asked
			.slice(first + 1)
			.filter(
				(a) => (a.read === 'stills' || a.read === 'banner') && a.ids.some((id) => MALS.includes(id))
			);
		expect(late).toEqual([]);
	} finally {
		await stopApp(app);
		anilist.close();
	}
});

test("with the switch off, a cold Home asks AniList for the strip's stills and banners and no grouping read", async () => {
	test.setTimeout(120_000);
	const anilist = await aniListStandIn();
	const { app, page } = await launchColdStrip({ anilist: anilist.origin, on: false });
	try {
		await onState(page, false);
		const warmed = warmAnswered(page);
		await routeColdStrip(page);
		await expect
			.poll(() => [covered(anilist.asked, 'stills'), covered(anilist.asked, 'banner')], {
				message: 'the strip stills and banners reached AniList',
				timeout: 60_000
			})
			.toEqual([MALS, MALS]);
		anilist.release();
		await warmed;
		await stripDrawn(page);
		expect(anilist.asked.filter((a) => a.read === 'grouping')).toEqual([]);
	} finally {
		await stopApp(app);
		anilist.close();
	}
});
