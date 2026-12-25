/**
 * Opening Home's picker for a guessed Continue card — from its pill, or
 * its failed resume's "Pick the right show".
 *
 * A viewer who left Home while the card was checked is told nothing,
 * and nothing opens: it is about a card they left behind.
 *
 * A remove or Clear history holds its dialog while it is out, with
 * nothing over it ($lib/history/confirm-run.ts), and a resume its
 * loading overlay, so nothing opens then; nor for a card no longer on
 * the page. Otherwise the failure overlay, if any, goes. A card whose line could
 * not be read ($lib/history/card-lines.svelte.ts) says it could not be
 * checked, as a failed check does. Otherwise the card is checked
 * again ($lib/history/card-relink.ts): the picker opens only on a card
 * still guessed, and only if no remove, clear or resume is out once the
 * check and the episode it names are in; a check answered while one is
 * out says nothing. A card no longer on the page —
 * removed or cleared before the opening began or while it waited, which
 * leaves nothing busy once it lands — opens nothing and says nothing. A
 * check that could not be read, or has not answered in time, says so,
 * and leaves the pill to try again; a card settled since the cards were
 * read, or matched again since its check began, opens nothing.
 *
 * Home is an adapter: it hands in the busy flags, whether the card is
 * still on the page, the overlay, the check, the notice and the picker.
 */

import { settleOnThrow } from '$lib/settle-on-throw';
import { within } from '$lib/within';
import { CLICK_WAIT_MS } from './resume-waits';

/** What the check answered: still guessed, no longer, or unknown. */
export type CardCheck = boolean | 'unread';

export interface OpenCardLinkDeps {
	/** Whether a remove, a Clear history or a resume is out. */
	busy: () => boolean;
	/** Whether the card is still on the page. */
	present: () => boolean;
	/** Take down the failure overlay. */
	dismissFailure: () => void;
	stillGuessed: (row: string, matchId: string) => Promise<CardCheck>;
	/** Say the card could not be checked. */
	checkFailed: () => void;
	/** Open the picker, naming `episode`. */
	start: (episode: number | null) => void;
	/** Whether the viewer is still on the Home the opening was asked on
	 *  ($lib/navigation/claims). Omitted, they always are. */
	stillHere?: () => boolean;
}

/** What came of the opening; `settled` covers a card matched again
 *  since its check began too, `gone` a card no longer on the page, and
 *  `overtaken` a viewer who left, or a remove, clear or resume that
 *  owns the page. */
export type CardLinkOpening = 'held' | 'gone' | 'unread' | 'settled' | 'overtaken' | 'opened';

export async function openCardLink(
	row: string | null,
	matchId: string,
	/** The episode the picker names, as it reads when called: the one
	 *  the card offers, from its pill — once the question still out
	 *  about the card answers, if one is; the one a failed play asked
	 *  for, from that play's overlay. Null names none: where the card's
	 *  Continue goes could not be asked. */
	episodeNow: () => number | null | Promise<number | null>,
	deps: OpenCardLinkDeps
): Promise<CardLinkOpening> {
	// Home holds no promise of the opening: a step that throws is logged
	// and says the card could not be checked, unless saying so is what
	// threw or was already tried.
	let told = false;
	const stillHere = deps.stillHere ?? (() => true);
	const telling: OpenCardLinkDeps = {
		...deps,
		checkFailed: () => {
			told = true;
			deps.checkFailed();
		}
	};
	let opening: CardLinkOpening = 'unread';
	await settleOnThrow(
		"home: a card's picker could not be opened",
		async () => {
			opening = await openingOf(row, matchId, episodeNow, telling, stillHere);
		},
		() => {
			opening = 'unread';
			if (!told && stillHere()) deps.checkFailed();
		}
	);
	return opening;
}

/** The card's check. One that has not answered {@link CLICK_WAIT_MS}
 *  later could not be read, and its answer after that opens nothing. */
function checked(
	deps: { stillGuessed: (row: string, matchId: string) => Promise<CardCheck> },
	row: string,
	matchId: string
): Promise<CardCheck> {
	return within(CLICK_WAIT_MS, deps.stillGuessed(row, matchId), 'unread');
}

async function openingOf(
	row: string | null,
	matchId: string,
	episodeNow: () => number | null | Promise<number | null>,
	deps: OpenCardLinkDeps,
	stillHere: () => boolean
): Promise<CardLinkOpening> {
	// Left while the card's lines were still being asked.
	if (!stillHere()) return 'overtaken';
	if (deps.busy()) return 'held';
	if (!deps.present()) return 'gone';
	deps.dismissFailure();
	// The card's line could not be read: it is not known which line the
	// pill stands for, and the card's own row may not be it.
	if (row === null) {
		deps.checkFailed();
		return 'unread';
	}
	const guessed = await checked(deps, row, matchId);
	if (!stillHere()) return 'overtaken';
	// A remove or Clear history may have begun and landed meanwhile.
	if (!deps.present()) return 'gone';
	// A remove, clear or resume still running owns the page, and nothing
	// is said: a removed card is about to leave.
	if (deps.busy()) return 'overtaken';
	if (guessed === 'unread') {
		deps.checkFailed();
		return 'unread';
	}
	if (!guessed) return 'settled';
	// Read once the check is in: a page that landed meanwhile moved the
	// card, and the picker names the episode it offers now.
	const episode = await episodeNow();
	if (!stillHere() || deps.busy()) return 'overtaken';
	if (!deps.present()) return 'gone';
	deps.start(episode);
	return 'opened';
}

/** A guessed card's failed resume: its row, guess and episode, for the
 *  overlay's "Pick the right show". */
export interface FailedGuess {
	row: string;
	matchId: string;
	title: string;
	episode: number;
}

export interface FailedResumeDeps {
	/** The history line `row`, as Home read it. */
	line: (row: string) => { id: string; title: string } | undefined;
	stillGuessed: (row: string, matchId: string) => Promise<CardCheck>;
	/** Whether the click the failure is about is still the viewer's. */
	isCurrent: () => boolean;
}

/** The pick a failed resume offers: for a guess still standing, and
 *  for one whose check could not be read, or has not answered in time
 *  (the resume's loading overlay is up until then), since the pick
 *  checks again; none for a play no guess opened, one whose card line
 *  could not be read (`unread`: the row it played may not be the line),
 *  or a card settled since the cards were read or matched again since
 *  the check began. `null` when the viewer moved on meanwhile, so nothing is
 *  shown at all. */
export async function failedResumeGuess(
	args: { guess?: boolean; row?: string; matchId: string; episode: number; unread?: boolean },
	deps: FailedResumeDeps
): Promise<FailedGuess | undefined | null> {
	const line = args.guess && !args.unread ? deps.line(args.row ?? '') : undefined;
	const standing = line ? await checked(deps, line.id, args.matchId) : false;
	if (!deps.isCurrent()) return null;
	return line && standing
		? { row: line.id, matchId: args.matchId, title: line.title, episode: args.episode }
		: undefined;
}
