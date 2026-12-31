/**
 * A release's package asks no stand-in for AniList, whatever its
 * environment names.
 *
 * The e2e package's backend is a test-run build, which in a test run
 * asks AniList at the loopback origin `ANI_GUI_TEST_ANILIST` names
 * (backend/src/meta/anilist_stand_in.rs);
 * flags/video_sources_home_anilist_order.spec.ts stands AniList in that
 * way. A release's backend is built without the
 * feature, so the code that reads the variable is not in it, which the
 * release-shaped jobs also check by searching the binary for the
 * variable's name. Here the release-shaped package is launched as the
 * e2e specs launch theirs, a test run with AniList stood in, on the
 * cold Home of cold-strip.ts, whose Continue strip the backend warms
 * from AniList: the warm asks AniList itself, which the launch's
 * refusing proxy turns away, and the stand-in is asked nothing.
 *
 * It runs on the release-shaped package `pnpm run dist` makes, in the
 * e2e workflow's release-shaped job, which names it with
 * ANI_GUI_E2E_RELEASE_PACKAGE, as flag-overrides-release.spec.ts does;
 * without that variable it is skipped, and says so.
 */
import { expect, test } from './policy-guard';
import { existsSync } from 'node:fs';
import { aniListStandIn } from './anilist-stand-in';
import { launchColdStrip, routeColdStrip, stripDrawn, warmAnswered } from './cold-strip';
import { outboundAttempts, stopApp } from './launch';

const RELEASE = process.env.ANI_GUI_E2E_RELEASE_PACKAGE;

test.skip(!RELEASE, "runs on the release-shaped package, in the e2e workflow's release-shaped job");

test.beforeAll(() => {
	if (RELEASE && !existsSync(RELEASE)) {
		throw new Error(`prereq missing: ${RELEASE}\nrun: cd electron && pnpm run dist`);
	}
});

test("a release's cold Home asks AniList itself, never the stand-in its environment names", async () => {
	test.setTimeout(120_000);
	const anilist = await aniListStandIn();
	// Released at once: a request the stand-in were asked is answered,
	// so a release that read the variable would draw its strip as the
	// e2e package does and fail only on the record below.
	anilist.release();
	const { app, page } = await launchColdStrip({
		anilist: anilist.origin,
		on: true,
		binary: RELEASE
	});
	try {
		expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({ video_sources: false });
		const warmed = warmAnswered(page);
		await routeColdStrip(page);
		await warmed;
		await stripDrawn(page);
		expect(anilist.asked, 'the stand-in was asked').toEqual([]);
		// AniList was asked at its own host, which the proxy turned away.
		expect(outboundAttempts(app).some((host) => /graphql\.anilist\.co/.test(host))).toBe(true);
	} finally {
		await stopApp(app);
		anilist.close();
	}
});
