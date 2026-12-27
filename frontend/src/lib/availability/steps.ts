/**
 * Where a viewer goes from where they stand in a show, and what is
 * known of the other audio, as the backend answers them
 * (`POST /api/availability/steps` and `/api/availability/other-audio`,
 * `backend/src/offer/steps.rs`).
 *
 * The pages hand over what they hold of a show (the cap they draw
 * with, the extras the check listed, how far a download may go) and
 * where the viewer stands (the last episode watched, whether it was
 * left part-way, the episode playing). The backend answers Continue's
 * episode, the steps either side of the episode playing and the range
 * a download opens on. With the video sources off it answers from the
 * ask alone; on, it also reads what this machine keeps of files that
 * hold several episodes and of plain holes. The pages work none of it
 * out themselves.
 *
 * The types here are held to the backend's by `$lib/wire-contract.test.ts`.
 */

import type { OfferSpan } from './offer';

/** What a page holds of a show, and where its viewer stands in it.
 *  Every field may be left out: an ask that says nothing is a viewer
 *  with no history on a page that plays nothing. */
export interface StepsAsk {
	/** The cap the page draws with; absent or `null` is no bound. */
	cap?: number | null;
	/** The extras the check listed, as it wrote them. */
	extras?: readonly string[];
	/** The last episode the viewer's history names, as the page reads
	 *  the row. */
	last_watched?: number | null;
	/** Whether that episode was left part-way, its position kept. */
	left_part_way?: boolean;
	/** The episode playing, on a page that plays one. */
	playing?: number | null;
	/** How far a download may go, as the page counts it. */
	download_max?: number | null;
	/** The show, so the video sources' mode can read the files it
	 *  knows hold several episodes. */
	kitsu_id?: string | null;
	/** The audio the page plays in: `dub`, or anything else for the
	 *  sub. */
	mode?: string | null;
	/** The last episode the file playing holds, as its play said. */
	covers?: number | null;
	/** The copy of the show the page plays, as its play names it
	 *  ($lib/versions/version-choice): absent for none named. */
	version?: string | null;
}

/** A body of `POST /api/availability/steps`. */
export interface StepsAsks {
	asks: StepsAsk[];
}

/** One step from the episode playing: where it goes, named even
 *  where it is closed (zero before episode 1), and whether it may be
 *  taken. */
export interface Step {
	episode: number;
	open: boolean;
}

/** The steps either side of the episode playing. */
export interface StepsAround {
	previous: Step;
	next: Step;
}

/** The episode Continue plays. */
export interface StepsResume {
	episode: number;
}

/** Where the viewer goes from where they stand. */
export interface Steps {
	resume: StepsResume;
	/** Present when the ask named an episode playing. */
	around?: StepsAround;
	/** The range a download opens on. */
	download: OfferSpan;
	/** Where in Continue's file to start, in seconds, when not where
	 *  the viewer left it: a place kept inside a file that holds
	 *  several episodes opens that file where the episode begins. */
	resume_at?: number;
	/** How long, in seconds, the answer holds before a page asks it
	 *  again: present when it read something that lapses, as a step on
	 *  closed at a plain hole does. Absent holds while the page asks the
	 *  same. */
	recheck_in?: number;
	/** Whether the step on is closed because the episode it goes to is
	 *  a plain hole: every switched-on source still notes it has nothing
	 *  there. Written only when it is, with the video sources on. */
	next_held?: boolean;
}

/** The answer of `POST /api/availability/steps`: one per ask, in the
 *  asks' order. */
export interface StepsAnswers {
	steps: Steps[];
}

/** A body of `POST /api/availability/other-audio`: the show, the
 *  audio it plays in, and the episode asked about, when one is. */
export interface OtherAudioAsk {
	kitsu_id: string;
	mode: string;
	episode?: number | null;
}

/** What is known of the other audio: whether the show has it, and
 *  whether the episode asked about does. `null` is "not known". */
export interface OtherAudio {
	show: boolean | null;
	episode: boolean | null;
}
