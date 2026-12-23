/**
 * A guessed Continue card's pill pressed on Home: once the card's lines
 * and where its Continue goes are read, the picker opens naming that
 * episode, or none when it could not be asked, as the show page's
 * Change does ($lib/availability/steps-click). Split from Home's
 * component so the order is tested on its own; the page hands in what
 * it reads and what it opens through.
 */

import { actOnAnswer, answerForClick } from '$lib/availability/steps-click';

/** What a pill's press reads and acts through. */
export interface PillPressDeps {
	/** Claims the press now: a navigation away started while the card is
	 *  read opens nothing ($lib/navigation/claims). Whether it still
	 *  holds. */
	claim: () => () => boolean;
	/** The card's line a press on the pill drawn for `drawn` acts on; an
	 *  answer that names another acts on none. */
	lineOf: (entryId: string, drawn: string) => string | null;
	/** Opens the picker for the card ($lib/history/open-card-link): `card`
	 *  the history row it is for, `episode` the one it names, read as it
	 *  opens. */
	open: (
		line: string | null,
		matchId: string,
		episode: () => Promise<number | null>,
		card: string,
		here: () => boolean
	) => unknown;
	/** The episode the card's Continue answer names now, if in. */
	resumeNow: (entryId: string) => number | undefined;
	/** The same once the question still out about the card answers. */
	resumeWhen: (entryId: string) => Promise<number | undefined>;
	/** Reads the card's lines and, once its show's check lands, where its
	 *  Continue goes ($lib/history/pill-read). */
	read: (entryId: string) => Promise<number | undefined>;
	/** The pill's busy look while it waits; ends it. */
	waiting: (entryId: string) => () => void;
}

/** The pill of card `entryId` (its match `matchId`, drawn for the line
 *  `drawn`) pressed. The episode named is read once the card's check is
 *  in: a page that landed meanwhile moved the card, and the picker names
 *  the episode it offers now, once the question asked about it then
 *  answers, else the one read before the check. A card whose question
 *  could not be answered is not asked about again: the picker names
 *  what the card's answer names now, if anything. */
export function pressPill(
	entryId: string,
	matchId: string,
	drawn: string,
	deps: PillPressDeps
): void {
	const here = deps.claim();
	const opens = (episode: number | null) => {
		void deps.open(
			deps.lineOf(entryId, drawn),
			matchId,
			async () =>
				episode === null
					? (deps.resumeNow(entryId) ?? null)
					: ((await deps.resumeWhen(entryId)) ?? episode),
			entryId,
			here
		);
	};
	void actOnAnswer(
		answerForClick(
			undefined,
			() => deps.read(entryId),
			here,
			() => deps.waiting(entryId)
		),
		opens,
		() => opens(null)
	);
}
