/**
 * The loading overlay's Lottie, played under the motion preference.
 *
 * Lottie runs its own frame loop, which no stylesheet reaches, so the
 * animation is loaded without autoplay and this module decides: it
 * plays while motion is on and holds the middle of its loop under
 * reduced motion — still recognisably the loader, not moving. A change
 * to the preference while the overlay is up is followed.
 *
 * lottie-web is imported lazily here, as the overlay always did, so its
 * runtime only loads when an overlay first shows. It is the light build:
 * the full one compiles After Effects expressions with `eval`, which the
 * renderer's content security policy refuses, so the animations carry
 * their motion as keyframes and need no expression engine.
 */
import { reducedMotion, type ReducedMotion } from './reduced-motion.svelte';

/** The part of a Lottie `AnimationItem` this module drives. */
export interface LottiePlayer {
	readonly totalFrames: number;
	play(): void;
	pause(): void;
	goToAndStop(value: number, isFrame: boolean): void;
	destroy(): void;
}

type Preference = Pick<ReducedMotion, 'current' | 'onChange'>;

/** The frame a still loader holds. */
export function stillFrame(totalFrames: number): number {
	return Math.floor(totalFrames / 2);
}

/** Plays or holds `player` by the preference, now and on each change.
 *  Returns the unsubscribe. */
export function followMotionPreference(player: LottiePlayer, preference: Preference): () => void {
	const apply = (reduced: boolean) => {
		if (reduced) player.goToAndStop(stillFrame(player.totalFrames), true);
		else player.play();
	};
	apply(preference.current);
	return preference.onChange(apply);
}

/** Loads `animationData` into `container`, looping, under the motion
 *  preference. `destroy` stops following it and tears the player down. */
export async function playLottie(
	container: Element,
	animationData: unknown,
	preference: Preference = reducedMotion
): Promise<{ destroy(): void }> {
	const lottie = (await import('lottie-web/build/player/lottie_light')).default;
	const player = lottie.loadAnimation({
		container,
		renderer: 'svg',
		loop: true,
		autoplay: false,
		animationData
	}) as unknown as LottiePlayer;
	const unfollow = followMotionPreference(player, preference);
	return {
		destroy() {
			unfollow();
			player.destroy();
		}
	};
}

/** The loader overlay's animation across its showings. */
export interface LoaderAnimation {
	/** The overlay is up with its animation box `container`. */
	show(container: Element): void;
	/** The overlay is gone. */
	hide(): void;
}

/**
 * Holds at most one player, in the box the overlay last showed. The
 * runtime loads lazily, so the overlay can be hidden, or shown again
 * in a new box, while a load is on its way: a player that arrives for
 * a box no longer shown, or once a player is already kept, is torn
 * down. Showing the box whose load is on its way starts no second one.
 * A load that fails leaves the overlay without its animation, which is
 * decoration; the overlay still covers the page and shows its caption.
 */
export function loaderAnimation(
	load: (container: Element) => Promise<{ destroy(): void }>
): LoaderAnimation {
	let wanted: Element | null = null;
	let current: { container: Element; player: { destroy(): void } } | null = null;
	let loading: Element | null = null;

	const drop = () => {
		current?.player.destroy();
		current = null;
	};

	return {
		show(container) {
			wanted = container;
			if (current?.container === container || loading === container) return;
			drop();
			loading = container;
			// A load that fails is caught. What follows clears the pending
			// load and keeps or takes down the player, and rejects only if a
			// player's own teardown throws, which is left an unhandled
			// rejection.
			void load(container)
				.catch(() => null)
				.then((player) => {
					if (loading === container) loading = null;
					if (!player) return;
					if (wanted !== container || current) player.destroy();
					else current = { container, player };
				});
		},
		hide() {
			wanted = null;
			drop();
		}
	};
}
