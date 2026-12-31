// The mapping from a parsed backend report to the locale's sentence,
// asserted through the same compiled messages the dock renders.
import { describe, expect, it } from 'vitest';

import { m } from '$lib/paraglide/messages';
import { progressTitle, reportText, terminalReportText } from './report-copy';
import { parseProgressStatus, type DownloadItem } from './store.svelte';

function item(over: Partial<DownloadItem>): DownloadItem {
	return {
		id: 'dl-1',
		title: 'Frieren',
		episode: '7',
		mode: 'sub',
		quality: '1080',
		destDir: '/dl',
		status: 'active',
		progress: null,
		error: null,
		startedAt: 0,
		abort: null,
		unseen: false,
		rangeTotal: null,
		currentEp: null,
		progressStatus: null,
		speed: null,
		...over
	};
}

describe('reportText', () => {
	it('interpolates the verbatim path into the claim sentences', () => {
		const path = '/dl/My Show Episode 1.mp4';
		expect(reportText({ key: 'abandoned_claim', path })).toBe(
			m.download_status_abandoned_claim({ path })
		);
		expect(reportText({ key: 'claim_pending', path })).toBe(
			m.download_status_claim_pending({ path })
		);
	});

	it('speaks each pathless report', () => {
		expect(reportText({ key: 'already_here', path: null })).toBe(m.download_status_already_here());
		expect(reportText({ key: 'repackage_retry', path: null })).toBe(
			m.download_status_repackage_retry()
		);
		expect(reportText({ key: 'retry_ffmpeg', path: null })).toBe(m.download_status_retry_ffmpeg());
		expect(reportText({ key: 'still_looking', path: null })).toBe(
			m.download_status_still_looking()
		);
	});
});

describe('the included report', () => {
	it('names the episode and the episode whose file holds it', () => {
		expect(reportText({ key: 'included', path: '2 1' })).toBe(
			m.download_status_included({ episode: '2', first: '1' })
		);
	});

	it('is what a finished range that ended on it still says', () => {
		const ended = item({ status: 'done', progressStatus: { key: 'included', path: '2 1' } });
		expect(terminalReportText(ended)).toBe(
			m.download_status_included({ episode: '2', first: '1' })
		);
	});

	it('shows a report it cannot read as the backend sent it', () => {
		expect(reportText({ key: 'included', path: '2' })).toBe('2');
		expect(reportText({ key: 'included', path: null })).toBe('');
	});
});

describe('the missing report', () => {
	it('names the episode, and the file before it that may hold it', () => {
		const s = parseProgressStatus('status.download.missing 2 1');
		expect(s && reportText(s)).toBe(m.download_status_missing_from({ episode: '2', first: '1' }));
	});

	it('is what a finished range that ended on it still says', () => {
		const ended = item({
			status: 'done',
			progressStatus: parseProgressStatus('status.download.missing 2 1')
		});
		expect(terminalReportText(ended)).toBe(
			m.download_status_missing_from({ episode: '2', first: '1' })
		);
	});

	it('shows a report it cannot read as the backend sent it', () => {
		expect(reportText({ key: 'missing', path: '2' })).toBe('2');
		expect(reportText({ key: 'missing', path: null })).toBe('');
	});
});

/** The sentence listing `episodes` a range skipped, said of `count`
 *  of them. */
function skippedAs(episodes: string, count: number): string {
	return m.download_status_skipped({ count, episodes });
}

/** The sentence listing the episodes a range skipped. */
function skipped(episodes: string[]): string {
	return skippedAs(episodes.join(', '), episodes.length);
}

describe('the unavailable report', () => {
	it('names the episode a range skipped', () => {
		const s = parseProgressStatus('status.download.unavailable 5');
		expect(s && reportText(s)).toBe(m.download_status_unavailable({ episode: '5' }));
		expect(reportText({ key: 'unavailable', path: '5 1' })).toBe('5 1');
	});

	it('lists every episode a finished or failed range skipped', () => {
		for (const status of ['done', 'error'] as const) {
			expect(terminalReportText(item({ status, skipped: ['5', '7'] }))).toBe(skipped(['5', '7']));
		}
		// Beside what the range ended by saying.
		const both = item({
			status: 'done',
			skipped: ['5'],
			progressStatus: parseProgressStatus('status.download.included 2 1')
		});
		expect(terminalReportText(both)).toBe(
			`${m.download_status_included({ episode: '2', first: '1' })} ${skipped(['5'])}`
		);
		expect(terminalReportText(item({ status: 'active', skipped: ['5'] }))).toBeNull();
		expect(terminalReportText(item({ status: 'done', skipped: [] }))).toBeNull();
	});

	it('names one skipped episode in the singular, and several in the plural', () => {
		expect(terminalReportText(item({ status: 'done', skipped: ['5'] }))).toBe(skipped(['5']));
		// The one-episode sentence is not the several-episode one.
		expect(skipped(['5'])).not.toBe(skippedAs('5', 2));
	});
});

describe('progressTitle', () => {
	it('prefers the translated report over the raw line', () => {
		const it_ = item({
			progress: 'status.download.retry_ffmpeg',
			progressStatus: { key: 'retry_ffmpeg', path: null }
		});
		expect(progressTitle(it_)).toBe(m.download_status_retry_ffmpeg());
	});

	it('never shows a line it cannot translate', () => {
		// A tool's own output is English whatever the locale, and the
		// dock shows only the app's words.
		// A report name this build does not know is no better.
		const raw = [
			'[download] 42%',
			'WARNING: Your yt-dlp version (2025.09.26) is older than 90 days!',
			'ERROR: [generic] Unable to download webpage: HTTP Error 403: Forbidden',
			'status.download.brand_new_report'
		];
		for (const line of raw) {
			expect(
				progressTitle(item({ progress: line, progressStatus: parseProgressStatus(line) }))
			).toBe('');
		}
		expect(progressTitle(item({}))).toBe('');
	});
});

describe('terminalReportText', () => {
	it('renders the reports that explain an ended download', () => {
		const path = '/dl/My Show Episode 1.mp4';
		expect(terminalReportText(item({ progressStatus: { key: 'abandoned_claim', path } }))).toBe(
			m.download_status_abandoned_claim({ path })
		);
		expect(terminalReportText(item({ progressStatus: { key: 'already_here', path: null } }))).toBe(
			m.download_status_already_here()
		);
	});

	it('keeps the transient retries off terminal rows', () => {
		expect(
			terminalReportText(item({ progressStatus: { key: 'repackage_retry', path: null } }))
		).toBeNull();
		expect(terminalReportText(item({}))).toBeNull();
	});
});
