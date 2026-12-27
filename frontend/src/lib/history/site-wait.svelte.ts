/**
 * How long Home's Continue cards wait on the video site. Not read by
 * any page yet.
 */

/** The launch's word on the site: once down, Home waits on it no more. */
export const launchSite = { down: false };

/** Forget the launch's word: a test's launch is its own. */
export function __resetLaunchSiteForTests(): void {
	launchSite.down = false;
}

/** How long a sent check may stay out before the site counts as stalled. */
export const STALL_MS = 5000;

/** Runs `fn` after `ms`; what it returns cancels that. */
export type After = (fn: () => void, ms: number) => () => void;

export interface SiteWaitDeps {
	giveUp: (row: string) => void;
	after?: After;
	launch?: { down: boolean };
}

export class SiteWait {
	constructor(_deps: SiteWaitDeps) {
		void _deps;
	}

	get down(): boolean {
		return false;
	}

	queued(_row: string): void {
		void _row;
	}

	sent(_row: string): void {
		void _row;
	}

	landed(_row: string): void {
		void _row;
	}

	failed(): void {}

	pin(_row: string): void {
		void _row;
	}

	pinned(_row: string): boolean {
		void _row;
		return false;
	}

	forget(_row: string): void {
		void _row;
	}

	end(): void {}
}
