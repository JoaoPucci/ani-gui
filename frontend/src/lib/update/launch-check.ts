/**
 * The update notifier's one check as the app opens. The layout starts
 * it without holding its promise. Kept out of `+layout.svelte` so the
 * layout stays a thin adapter (AGENTS.md §2).
 */
import type { Config } from '$lib/api';
import type { ReleaseInfo } from './release-parse';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface LaunchCheckDeps {
	/** The settings; a read that fails counts pre-releases in. */
	settings: () => Promise<Config | null>;
	/** Ask for the newest release, counting pre-releases or not. */
	check: (includePrereleases: boolean) => Promise<ReleaseInfo | null>;
	/** Hand the badge what the check found. */
	available: (release: ReleaseInfo | null) => void;
}

/** Run the check; a step that throws is logged, and the badge stays as
 *  it was. Always resolves. */
export function checkOnLaunch(deps: LaunchCheckDeps): Promise<void> {
	return settleOnThrow('update: the launch check could not finish', async () => {
		let c: Config | null = null;
		try {
			c = await deps.settings();
		} catch {
			// Unread settings count pre-releases in, as the setting's default.
		}
		deps.available(await deps.check(c?.update_include_prereleases ?? true));
	});
}
