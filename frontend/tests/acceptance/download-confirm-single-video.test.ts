// Acceptance: the download dialog of a show of one video offers no
// choice of episodes. It has no Episodes group, its top line is
// "Download" with no episode after it, its hint says it downloads the
// video, and Start download downloads the video, on the show page and
// on the player alike. A show of episodes keeps its group.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, type ComponentProps } from 'svelte';

const started = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('../../src/lib/download/start', () => ({
	startDownload: (args: unknown) => {
		started.calls.push(args);
		return 'dl-1';
	}
}));

import { API_BASE } from './setup';
import DownloadConfirm from '../../src/lib/components/DownloadConfirm.svelte';
import { __resetApiBaseForTests, type DownloadArgs } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

let target: HTMLElement;
let dialog: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	started.calls.length = 0;
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (dialog) unmount(dialog);
	dialog = null;
	target.remove();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const args: DownloadArgs = {
	title: 'A Film',
	episode: '1',
	mode: 'sub',
	quality: 'best',
	episode_count: 1,
	kitsu_id: '91'
};

const button = (words: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
		(b.textContent ?? '').includes(words)
	) ?? null;

async function openDialog(
	single: boolean,
	showThisEpisode: boolean,
	noneHere: string | null = null
) {
	dialog = mount(DownloadConfirm, {
		target,
		props: {
			open: true,
			args,
			single,
			defaultDir: '/dl',
			availableEpisodes: 1,
			showThisEpisode,
			noneHere,
			onClose: () => {}
		} as ComponentProps<typeof DownloadConfirm>
	});
	await until(() => button(m.download_button_confirm()) !== null, 'the dialog');
}

describe('the download dialog of a show of one video', () => {
	for (const [page, showThisEpisode] of [
		['the show page', false],
		['the player', true]
	] as const) {
		it(`offers no choice of episodes on ${page}, and downloads the video`, async () => {
			await openDialog(true, showThisEpisode);
			expect(target.querySelector('.dl-mode')).toBeNull();
			expect(
				Array.from(target.querySelectorAll('.dl-label')).map((label) => label.textContent)
			).not.toContain(m.download_label_episodes());
			expect(button(m.download_mode_this_episode())).toBeNull();
			expect(button(m.download_mode_range())).toBeNull();
			expect(button(m.download_mode_all())).toBeNull();
			expect(target.querySelector('.dl-eyebrow-value')).toBeNull();
			expect(target.querySelector('.dl-eyebrow-key')?.textContent).toBe(m.download_eyebrow_key());
			expect(target.querySelector('.dl-hint')?.textContent?.trim()).toBe(m.download_hint_single());

			button(m.download_button_confirm())!.click();
			await until(() => started.calls.length > 0, 'the download to start');
			expect(started.calls[0]).toMatchObject({ episode: '1', single: true });
		});
	}

	it('on the show page, says so and starts nothing when no source has the video', async () => {
		await openDialog(true, false, 'NONE HERE');
		expect(target.querySelector('.dl-hint')?.textContent?.trim()).toBe('NONE HERE');
		const confirm = button(m.download_button_confirm())!;
		expect(confirm.disabled).toBe(true);
		confirm.click();
		await new Promise((r) => setTimeout(r, 50));
		expect(started.calls).toEqual([]);
	});

	it('on the player, downloads the video playing, whatever the listing says of the rest', async () => {
		// The player's word for an audio whose listing has none is about
		// "all episodes", the choice a film's dialog does not offer.
		await openDialog(true, true, m.download_disabled_all_tooltip());
		expect(target.querySelector('.dl-hint')?.textContent?.trim()).toBe(m.download_hint_single());
		button(m.download_button_confirm())!.click();
		await until(() => started.calls.length > 0, 'the download to start');
		expect(started.calls[0]).toMatchObject({ episode: '1', single: true });
	});

	it('keeps the choice of episodes for a show of episodes', async () => {
		await openDialog(false, false);
		expect(target.querySelector('.dl-mode')).not.toBeNull();
		expect(button(m.download_mode_all())).not.toBeNull();
		expect(target.querySelector('.dl-hint')?.textContent?.trim()).not.toBe(
			m.download_hint_single()
		);
	});
});
