/**
 * Playing the episode on screen to its end in the packaged app's
 * player, and reading what the player decided there, with no fixed
 * wait: the page's own `ended` handler either starts the switch to the
 * next episode, which marks the player busy with it at once, or
 * returns, and listeners run in the order they were added, so a
 * listener added after the page's, one turn past it, reads which.
 */
import type { Page } from '@playwright/test';

/** Plays the episode on screen to its end, and resolves once the
 *  page's own `ended` handler has run, and one turn past it, with
 *  whether a switch to another episode was then under way: the player
 *  busy with it (`.player-busy`), or the page already moved. */
export async function playToEnd(page: Page): Promise<boolean> {
	return page.evaluate(async () => {
		const v = document.querySelector<HTMLVideoElement>('.player-video-slot video');
		if (!v) throw new Error('no video in the player slot');
		if (v.readyState < 1) {
			await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
		}
		const at = location.href;
		const handled = new Promise<boolean>((resolve) =>
			v.addEventListener(
				'ended',
				() =>
					setTimeout(
						() =>
							resolve(document.querySelector('.player-busy') !== null || location.href !== at),
						0
					),
				{ once: true }
			)
		);
		v.currentTime = Math.max(0, v.duration - 0.2);
		await v.play();
		return handled;
	});
}
